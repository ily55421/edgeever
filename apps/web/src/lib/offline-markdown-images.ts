import { EditorState, Prec, StateEffect, StateField, type Transaction, type TransactionSpec } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { EditorView, keymap } from "@uiw/react-codemirror";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { findImportReferences } from "@edgeever/shared/note-import";
import { splitMarkdownFrontMatter } from "@edgeever/shared";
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
        pastes = pastes.filter(job => job.operation !== effect.value);
      }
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
  commit: (replacements: Map<string, string>) => { changed: boolean; imported: boolean }) => {
  const current = () => view.isAlive() && options.isCurrent() && !view.state.readOnly;
  if (!current()) return;
  // The native request stays in the initiating paste/action's activation turn.
  let download: ReturnType<PasteImageOptions["download"]>;
  try { download = options.download([...new Set(images().map(image => image.source))]); }
  catch (error) { download = Promise.reject(error); }
  options.onState("uploading");
  void (async () => {
    let release: (() => void) | undefined;
    let failed = false;
    let imported = false;
    let committed = false;
    const replacements = new Map<string, string>();
    const commitChanges = async () => {
      // A failed save or a throwing change listener must never paste twice.
      committed = true;
      const result = commit(replacements);
      imported = result.imported;
      if (result.changed && current()) await options.persist?.();
    };
    try {
      const downloads = await download;
      if (!current() || !pending()) return;
      release = await options.begin?.();
      if (!current() || !pending()) return;
      const requested = new Set(images().map(job => job.source));
      for (const image of downloads) {
        if (!current() || !pending()) return;
        if (!images().some(job => job.source === image.url) || replacements.has(image.url)) continue;
        requested.delete(image.url);
        if ("error" in image) { failed = true; continue; }
        try {
          const bytes = new Uint8Array(image.bytes.byteLength);
          bytes.set(image.bytes);
          const resource = await options.upload(new File([bytes.buffer], image.filename, { type: image.mimeType }));
          if (!current() || !pending()) return;
          replacements.set(image.url, escapeDestination(resource.url));
        } catch { failed = true; }
      }
      if (!current() || !pending()) return;
      if (images().some(job => requested.has(job.source))) failed = true;
      // Dispatch updates the parent's source ref before its synchronous flush.
      await commitChanges();
    } catch {
      failed = true;
      // The clipboard contents still belong at a surviving target even when
      // downloading or opening the import pause fails. Manual imports are a no-op.
      if (!committed && current() && pending()) {
        try { await commitChanges(); } catch { failed = true; }
      }
    }
    finally {
      // Metadata cleanup is governed only by the captured view's lifetime, so
      // temporary readOnly/current changes cannot prevent a later retry.
      if (view.isAlive()) view.dispatch({ effects: removeOperation.of(operation) });
      release?.();
      if (current()) {
        if (imported) options.onImported();
        options.onState(failed ? "error" : "idle");
      }
    }
  })();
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
  const images = () => {
    const paste = target();
    return paste ? prospectiveImages(paste.from, paste.to).filter(image => originalImages.some(original =>
      original.from === image.from && original.to === image.to && original.source === image.source && original.sourceText === image.sourceText)) : [];
  };
  importImages(view, options, operation, () => Boolean(target()), images, replacements => {
    const paste = target();
    if (!paste) return { changed: false, imported: false };
    const changes = imageChanges(text, images(), replacements);
    const localized = EditorState.create({ doc: text }).update({ changes }).state.doc.toString();
    const selection = view.state.selection.main;
    const moveCursor = selection.from === paste.from && selection.to === paste.to;
    view.dispatch({ changes: { from: paste.from, to: paste.to, insert: localized }, userEvent: "input.paste",
      annotations: isolateHistory.of("full"),
      ...(moveCursor ? { selection: { anchor: paste.from + localized.length }, scrollIntoView: true } : {}),
    });
    return { changed: true, imported: changes.length > 0 };
  });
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
  importImages(view, options, operation, () => pending().length > 0, pending, replacements => {
    const changes = imageChanges(view.state.doc.toString(), pending(), replacements);
    if (!changes.length) return { changed: false, imported: false };
    view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input.replace" });
    return { changed: true, imported: true };
  });
  return true;
};
