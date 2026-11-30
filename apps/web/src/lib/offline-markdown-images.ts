import { EditorState, Prec, StateEffect, StateField, type Transaction, type TransactionSpec } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { EditorView, keymap } from "@uiw/react-codemirror";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { findImportReferences } from "@edgeever/shared/note-import";
import { splitMarkdownFrontMatter } from "@edgeever/shared";
import { createPasteImageTask } from "./offline-image-paste";
import type { PasteImageOptions } from "./offline-image-paste";

type Image = {
  from: number;
  to: number;
  source: string;
  sourceText: string;
  destinationFrom: number;
  destinationTo: number;
  reference?: { labelEnd: number; title: string };
};
type PendingImage = Image & { operation: object };
type PendingPaste = { operation: object; from: number; to: number };
type Tracking = { images: PendingImage[]; pastes: PendingPaste[] };
type SourceView = {
  state: EditorState;
  dispatch: { (transaction: Transaction): void; (spec: TransactionSpec): void };
  isAlive: () => boolean;
};

const normalizeLabel = (label: string) => label.trim().replace(/[\t\n\r ]+/g, " ").toLowerCase();

/** Concrete destinations come from the shared CommonMark/GFM import parser. */
export const findOfflineMarkdownImages = (source: string): Image[] => {
  const references = findImportReferences(source).filter(ref => ref.targetOnly && !ref.wiki);
  if (!references.length) return [];
  const body = splitMarkdownFrontMatter(source)?.body ?? source;
  const bodyStart = source.length - body.length;
  const tree = markdownLanguage.parser.parse(source);
  const definitions = new Map<string, { reference: typeof references[number]; title: string }>();
  tree.iterate({ enter(node) {
    if (node.name !== "LinkReference" || node.from < bodyStart) return;
    const label = node.node.getChild("LinkLabel");
    const url = node.node.getChild("URL");
    if (!label || !url) return;
    const reference = references.find(ref => ref.start >= url.from && ref.end <= url.to);
    const key = normalizeLabel(source.slice(label.from + 1, label.to - 1));
    const title = node.node.getChild("LinkTitle");
    if (reference && !definitions.has(key)) definitions.set(key, {
      reference, title: title ? source.slice(url.to, title.to) : "",
    });
  } });
  const images: Image[] = [];
  tree.iterate({ enter(node) {
    if (node.name !== "Image" || node.from < bodyStart) return;
    const inline = references.find(ref => ref.image && ref.start >= node.from && ref.end <= node.to);
    const marks = node.node.getChildren("LinkMark");
    const labelEnd = marks.find(mark => source.slice(mark.from, mark.to) === "]")?.to;
    const label = node.node.getChild("LinkLabel");
    const key = labelEnd === undefined ? "" : normalizeLabel(label && label.to - label.from > 2
      ? source.slice(label.from + 1, label.to - 1) : source.slice(node.from + 2, labelEnd - 1));
    const definition = inline ? undefined : definitions.get(key);
    const reference = inline ?? definition?.reference;
    if (!reference || !/^https:\/\//i.test(reference.href)) return false;
    images.push({ from: node.from, to: node.to, source: reference.href,
      sourceText: source.slice(reference.start, reference.end),
      destinationFrom: reference.start, destinationTo: reference.end,
      // Expand only the reference image, keeping shared ordinary links and the
      // original reference definition untouched.
      ...(!inline && definition && labelEnd !== undefined
        ? { reference: { labelEnd, title: definition.title } } : {}),
    });
    return false;
  } });
  return images;
};

const addImages = StateEffect.define<PendingImage[]>();
const addPaste = StateEffect.define<PendingPaste>();
const removeOperation = StateEffect.define<object>();
const removePaste = StateEffect.define<object>();
const cancelImports = StateEffect.define<null>();

/** Cancel waiting work, then let the normal history key/event continue. */
export const cancelOfflineMarkdownImagePaste = (view: Pick<SourceView, "dispatch">): false => {
  view.dispatch({ effects: cancelImports.of(null) });
  return false;
};

export const offlineMarkdownImageTracking = StateField.define<Tracking>({
  create: () => ({ images: [], pastes: [] }),
  update(value, transaction) {
    let images = value.images;
    // Undo is a cancellation signal even when the clipboard insertion is still
    // waiting for its attachments. No custom undo/redo implementation is needed.
    let pastes = transaction.isUserEvent("undo") || transaction.isUserEvent("redo") ? [] : value.pastes;
    if (transaction.docChanged) {
      const currentImages = images.length ? findOfflineMarkdownImages(transaction.newDoc.toString()) : [];
      images = images.flatMap(job => {
        let removed = false;
        transaction.changes.iterChangedRanges((from, to) => {
          if (from < to && from <= job.from && to >= job.to) removed = true;
        });
        if (removed) return [];
        const from = transaction.changes.mapPos(job.from, 1);
        const to = transaction.changes.mapPos(job.to, -1);
        const image = currentImages.find(image => image.from === from && image.to === to
          && image.source === job.source && image.sourceText === job.sourceText);
        return image ? [{ ...image, operation: job.operation }] : [];
      });
      pastes = pastes.flatMap(paste => {
        let touched = false;
        transaction.changes.iterChangedRanges((from, to) => {
          if (paste.from === paste.to) {
            if (from < to && from <= paste.from && to >= paste.to) touched = true;
          } else if (from < paste.to && to > paste.from) touched = true;
        });
        if (touched) return [];
        // Follow ordinary typing at an empty insertion point, as file paste
        // does, while keeping the typed text outside the eventual replacement.
        const from = transaction.changes.mapPos(paste.from, 1);
        const to = transaction.changes.mapPos(paste.to, paste.from === paste.to ? 1 : -1);
        return [{ ...paste, from, to }];
      });
    }
    for (const effect of transaction.effects) {
      if (effect.is(cancelImports)) { images = []; pastes = []; }
      if (effect.is(addImages)) images = images.concat(effect.value);
      if (effect.is(addPaste)) pastes = pastes.concat(effect.value);
      if (effect.is(removeOperation)) {
        images = images.filter(job => job.operation !== effect.value);
        pastes = pastes.filter(paste => paste.operation !== effect.value);
      }
      if (effect.is(removePaste)) pastes = pastes.filter(paste => paste.operation !== effect.value);

    }
    return { images, pastes };
  },
  provide: () => [
    Prec.highest(keymap.of(["Mod-z", "Mod-Shift-z", "Mod-y"].map(key => ({ key, run: cancelOfflineMarkdownImagePaste })))),
    Prec.highest(EditorView.domEventHandlers({ beforeinput(event, view) {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") cancelOfflineMarkdownImagePaste(view);
      return false;
    } })),
  ],
});

const escapeDestination = (url: string) => url.replace(/[\s<>()[\]\\]/g,
  char => encodeURIComponent(char) === char ? `%${char.charCodeAt(0).toString(16).toUpperCase()}` : encodeURIComponent(char));

const imageChanges = (source: string, images: Image[], replacements: Map<string, string>) => images.flatMap(job => {
  const url = replacements.get(job.source);
  if (!url) return [];
  return job.reference ? [{ from: job.from, to: job.to,
    insert: `${source.slice(job.from, job.reference.labelEnd)}(${url}${job.reference.title})` }]
    : [{ from: job.destinationFrom, to: job.destinationTo, insert: url }];
}).sort((a, b) => a.from - b.from);

const importImages = (view: SourceView, options: PasteImageOptions, operation: object,
  pending: () => boolean, images: () => Image[],
  commit: (replacements: Map<string, string>, alreadyCommitted: boolean) => { changed: boolean; imported: boolean },
  fallbackOnFailure = false) => {
  const current = () => view.isAlive() && options.isCurrent() && !view.state.readOnly;
  const downloads = new Map<string, Extract<Awaited<ReturnType<PasteImageOptions["download"]>>[number], { bytes: Uint8Array }>>();
  const uploaded = new Map<string, string>();
  let committed = false;
  let persistPending = false;
  let persisted = false;
  let importedNotified = false;
  const attempt = async (signal: AbortSignal, report: Parameters<Parameters<typeof createPasteImageTask>[1]>[1]) => {
    if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
    let release: (() => void) | undefined;
    let failed = false;
    let errorCode: string | undefined;
    let imported = false;
    let downloadResolved = false;
    const currentImages = () => images();
    const canContinue = () => current() && (pending() || (committed && persistPending && !persisted));
    const persistCommitted = async () => {
      if (!persistPending || persisted || !current()) return;
      report({ phase: "persisting", completed: 0, total: 1 });
      try {
        await options.persist?.();
        persisted = true;
        report({ phase: "persisting", completed: 1, total: 1 });
      } catch (error) {
        failed = true;
        errorCode ??= (error as { code?: string })?.code ?? "image_persist_failed";
      }
    };
    const insertOriginalPaste = async () => {
      if (!fallbackOnFailure || committed || !pending() || !current()) return;
      try {
        const result = commit(new Map(uploaded), false);
        imported = result.imported;
        if (result.changed) { committed = true; persistPending = true; persisted = false; }
        await persistCommitted();
      } catch (error) {
        failed = true;
        errorCode ??= (error as { code?: string })?.code ?? "image_import_failed";
      }
    };
    try {
      const sources = [...new Set(currentImages().map(image => image.source))];
      const missing = sources.filter(source => !downloads.has(source));
      if (missing.length) {
        report({ phase: "downloading", completed: 0, total: missing.length });
        let results: Awaited<ReturnType<PasteImageOptions["download"]>>;
        try {
          // Keep the native request in the initiating paste/action's activation turn.
          const request = options.download(missing, { signal, onProgress: progress => report(progress) });
          results = await request;
          downloadResolved = true;
        } catch (error) {
          if (signal.aborted) {
            await insertOriginalPaste();
            return { failed: false, imported, errorCode: "image_import_cancelled" };
          }
          failed = true;
          errorCode = (error as { code?: string })?.code ?? "image_download_failed";
          results = [];
        }
        await Promise.resolve();
        if (signal.aborted) {
          await insertOriginalPaste();
          return { failed: false, imported, errorCode: "image_import_cancelled" };
        }
        if (!current()) return { failed: false, errorCode: "image_import_cancelled" };
        for (const image of results) {
          if ("error" in image) { failed = true; errorCode ??= image.error; }
          else downloads.set(image.url, image);
        }
        for (const source of missing) {
          if (!downloads.has(source)) { failed = true; errorCode ??= "image_download_failed"; }
        }
        report({ phase: "downloading", completed: missing.length, total: missing.length, ...(failed && errorCode ? { errorCode } : {}) });
      }
      if (!canContinue() || signal.aborted) {
        if (signal.aborted) await insertOriginalPaste();
        return { failed: false, errorCode: "image_import_cancelled" };
      }
      const sourcesNow = [...new Set(currentImages().map(image => image.source))];
      const uploadSources = [...downloads.keys()].filter(source => sourcesNow.includes(source) && !uploaded.has(source));
      const needsPause = uploadSources.length > 0 || downloadResolved && sourcesNow.length > 0
        || committed && persistPending && !persisted;
      if (needsPause) {
        try { release = await options.begin?.(); }
        catch (error) {
          failed = true;
          errorCode ??= (error as { code?: string })?.code ?? "image_import_prepare_failed";
          await insertOriginalPaste();
          return { failed, imported, errorCode };
        }
      }
      if (!canContinue() || signal.aborted) {
        if (signal.aborted) await insertOriginalPaste();
        return { failed: false, errorCode: "image_import_cancelled" };
      }
      report({ phase: "uploading", completed: 0, total: uploadSources.length, ...(failed && errorCode ? { errorCode } : {}) });
      for (let index = 0; index < uploadSources.length; index++) {
        const source = uploadSources[index];
        if (!canContinue() || signal.aborted) {
          if (signal.aborted) await insertOriginalPaste();
          return { failed: false, imported, errorCode: "image_import_cancelled" };
        }
        const image = downloads.get(source)!;
        try {
          const bytes = new Uint8Array(image.bytes.byteLength);
          bytes.set(image.bytes);
          const resource = await options.upload(new File([bytes.buffer], image.filename, { type: image.mimeType }), { signal });
          if (signal.aborted) {
            uploaded.set(source, escapeDestination(resource.url));
            await insertOriginalPaste();
            return { failed: false, imported, errorCode: "image_import_cancelled" };
          }
          if (!current()) return { failed: false, errorCode: "image_import_cancelled" };
          uploaded.set(source, escapeDestination(resource.url));
        } catch (error) {
          if (signal.aborted) {
            await insertOriginalPaste();
            return { failed: false, imported, errorCode: "image_import_cancelled" };
          }
          failed = true;
          errorCode ??= (error as { code?: string })?.code ?? "image_upload_failed";
        }
        report({ phase: "uploading", completed: index + 1, total: uploadSources.length, ...(failed && errorCode ? { errorCode } : {}) });
      }
      if (!canContinue() || signal.aborted) {
        if (signal.aborted) await insertOriginalPaste();
        return { failed: false, imported, errorCode: "image_import_cancelled" };
      }
      if (fallbackOnFailure && !committed || uploaded.size) {
        const result = commit(new Map(uploaded), committed);
        imported ||= result.imported;
        if (result.changed) { committed = true; persistPending = true; persisted = false; }
      }
      await persistCommitted();
      if (currentImages().some(image => !uploaded.has(image.source))) {
        failed = true;
        errorCode ??= "image_download_failed";
      }
      return { failed, imported, ...(errorCode ? { errorCode } : {}) };
    } catch (error) {
      if (signal.aborted) {
        await insertOriginalPaste();
        return { failed: false, imported, errorCode: "image_import_cancelled" };
      }
      failed = true;
      errorCode ??= (error as { code?: string })?.code ?? "image_import_failed";
      await insertOriginalPaste();
      return { failed, imported, errorCode };
    } finally { release?.(); }
  };
  createPasteImageTask(options, attempt, (result, terminal) => {
    if (terminal && view.isAlive()) view.dispatch({ effects: removeOperation.of(operation) });
    if (result.imported && current() && !importedNotified) {
      importedNotified = true;
      options.onImported();
    }
  }, current);
};

/** Localize clipboard text before one ordinary, independently undoable paste. */
export const pasteOfflineMarkdownImages = (view: SourceView, text: string, options: PasteImageOptions): boolean => {
  if (!view.isAlive() || !options.isCurrent() || view.state.readOnly || view.state.selection.ranges.length > 1) return false;
  const operation = {};
  text = view.state.toText(text).toString();
  const selection = view.state.selection.main;
  const prospectiveImages = (from: number, to: number) => {
    const source = view.state.doc.toString();
    return findOfflineMarkdownImages(source.slice(0, from) + text + source.slice(to))
      .filter(image => image.from >= from && image.to <= from + text.length)
      .map(image => ({ ...image, from: image.from - from, to: image.to - from,
        destinationFrom: image.destinationFrom - from, destinationTo: image.destinationTo - from,
        ...(image.reference ? { reference: { ...image.reference, labelEnd: image.reference.labelEnd - from } } : {}),
      }));
  };
  const originalImages = prospectiveImages(selection.from, selection.to);
  if (!originalImages.length) return false;
  view.dispatch({ effects: addPaste.of({ operation, from: selection.from, to: selection.to }) });
  const target = () => view.state.field(offlineMarkdownImageTracking).pastes.find(paste => paste.operation === operation);
  const pendingImages = () => view.state.field(offlineMarkdownImageTracking).images.filter(image => image.operation === operation);
  const images = () => {
    const paste = target();
    return paste ? prospectiveImages(paste.from, paste.to).filter(image => originalImages.some(original =>
      original.from === image.from && original.to === image.to && original.source === image.source && original.sourceText === image.sourceText)) : pendingImages();
  };
  importImages(view, options, operation, () => Boolean(target()) || pendingImages().length > 0, images, (replacements, alreadyCommitted) => {
    if (alreadyCommitted) {
      const changes = imageChanges(view.state.doc.toString(), pendingImages(), replacements);
      if (!changes.length) return { changed: false, imported: false };
      view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input.replace" });
      return { changed: true, imported: true };
    }
    const paste = target();
    if (!paste) return { changed: false, imported: false };
    const pasteImages = images();
    const changes = imageChanges(text, pasteImages, replacements);
    const localized = EditorState.create({ doc: text }).update({ changes }).state.doc.toString();
    const selection = view.state.selection.main;
    const moveCursor = selection.from === paste.from && selection.to === paste.to;
    view.dispatch({ changes: { from: paste.from, to: paste.to, insert: localized }, userEvent: "input.paste",
      effects: removePaste.of(operation), annotations: isolateHistory.of("full"),
      ...(moveCursor ? { selection: { anchor: paste.from + localized.length }, scrollIntoView: true } : {}),
    });
    const failedSources = new Set(pasteImages.filter(image => !replacements.has(image.source)).map(image => image.source));
    if (failedSources.size) {
      const source = view.state.doc.toString();
      const end = paste.from + localized.length;
      const failedImages = findOfflineMarkdownImages(source).filter(image => image.from >= paste.from && image.to <= end && failedSources.has(image.source));
      if (failedImages.length) view.dispatch({ effects: addImages.of(failedImages.map(image => ({ ...image, operation }))) });
    }
    return { changed: true, imported: changes.length > 0 };
  }, true);
  return true;
};

/** Explicit localization tracks surviving original images and is one history edit. */
export const localizeOfflineMarkdownImages = (view: SourceView, options: PasteImageOptions): boolean => {
  if (!view.isAlive() || !options.isCurrent() || view.state.readOnly) return false;
  const existing = view.state.field(offlineMarkdownImageTracking).images;
  const images = findOfflineMarkdownImages(view.state.doc.toString())
    .filter(image => !existing.some(job => job.from === image.from && job.to === image.to));
  if (!images.length) return false;
  const operation = {};
  view.dispatch({ effects: addImages.of(images.map(image => ({ ...image, operation }))) });
  const pending = () => view.state.field(offlineMarkdownImageTracking).images.filter(job => job.operation === operation);
  importImages(view, options, operation, () => pending().length > 0, pending, (replacements) => {
    const changes = imageChanges(view.state.doc.toString(), pending(), replacements);
    if (!changes.length) return { changed: false, imported: false };
    view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input.replace" });
    return { changed: true, imported: true };
  });
  return true;
};
