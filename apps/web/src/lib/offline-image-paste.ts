import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";

type DownloadedImage = { url: string; error: string }
  | { url: string; bytes: Uint8Array; mimeType: string; filename: string };

export type PasteImageOptions = {
  download: (urls: string[]) => Promise<DownloadedImage[]>;
  upload: (file: File) => Promise<{ url: string }>;
  isCurrent: () => boolean;
  begin?: () => Promise<() => void>;
  persist?: () => Promise<void>;
  onState: (state: "uploading" | "idle" | "error") => void;
  onImported: () => void;
};

type ImageJob = { position: number; source: string };
const isRemoteImage = (source: unknown): source is string => typeof source === "string" && /^https:\/\//i.test(source);

/** Insert the parsed slice immediately, then replace only surviving pasted images. */
export const pasteOfflineImages = (editor: Editor, event: ClipboardEvent, slice: Slice, options: PasteImageOptions, parsedMarkdown = false) => {
  if (!editor.isEditable || editor.state.selection.$from.parent.type.spec.code) return false;
  const sources = new Set<string>();
  slice.content.descendants(node => {
    if (node.type.name === "image" && isRemoteImage(node.attrs.src)) sources.add(node.attrs.src);
  });
  if (!sources.size) return false;

  const insertion = editor.state.tr.replaceSelection(slice).scrollIntoView().setMeta("paste", true);
  if (!parsedMarkdown) insertion.setMeta("uiEvent", "paste");
  const jobs = new Map<number, ImageJob>();
  insertion.mapping.maps.forEach(map => map.forEach((_oldStart, _oldEnd, start, end) => {
    insertion.doc.nodesBetween(start, end, (node, position) => {
      if (node.type.name === "image" && sources.has(node.attrs.src)) jobs.set(position, { position, source: node.attrs.src });
    });
  }));
  if (!jobs.size) return false;
  event.preventDefault();
  importOfflineImages(editor, jobs, options, insertion);
  return true;
};

/** Explicitly localize existing images, with one independently undoable replacement. */
export const localizeOfflineImages = (editor: Editor, options: PasteImageOptions) => {
  if (!editor.isEditable) return false;
  const jobs = new Map<number, ImageJob>();
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === "image" && isRemoteImage(node.attrs.src)) jobs.set(position, { position, source: node.attrs.src });
  });
  if (!jobs.size) return false;
  importOfflineImages(editor, jobs, options);
  return true;
};

const importOfflineImages = (editor: Editor, jobs: Map<number, ImageJob>, options: PasteImageOptions, insertion?: Transaction) => {
  const track = ({ transaction }: { transaction: Transaction }) => {
    if (transaction === insertion || !transaction.docChanged) return;
    for (const [id, job] of jobs) {
      const mapped = transaction.mapping.mapResult(job.position, 1);
      const node = transaction.doc.nodeAt(mapped.pos);
      if (mapped.deleted || node?.type.name !== "image" || node.attrs.src !== job.source) jobs.delete(id);
      else job.position = mapped.pos;
    }
  };
  editor.on("transaction", track);
  if (insertion) editor.view.dispatch(insertion);
  options.onState("uploading");
  // Still in the activation turn, after the insertion and its tracking are live.
  let downloaded: Promise<DownloadedImage[]>;
  try { downloaded = options.download([...new Set([...jobs.values()].map(job => job.source))]); }
  catch (error) { downloaded = Promise.reject(error); }

  void (async () => {
    let release: (() => void) | undefined;
    let failed = false;
    let imported = false;
    const current = () => !editor.isDestroyed && editor.isEditable && options.isCurrent();
    try {
      const images = await downloaded;
      if (!current() || !jobs.size) return;
      release = await options.begin?.();
      const replacements = new Map<string, string>();
      for (const image of images) {
        if (!current()) return;
        const pending = () => [...jobs.values()].filter(job => job.source === image.url);
        if (!pending().length) continue;
        if ("error" in image) { failed = true; continue; }
        try {
          const bytes = new Uint8Array(image.bytes.byteLength);
          bytes.set(image.bytes);
          const resource = await options.upload(new File([bytes.buffer], image.filename, { type: image.mimeType }));
          if (!current()) return;
          replacements.set(image.url, resource.url);
        } catch { failed = true; }
      }
      if (!current()) return;
      const transaction = insertion ? editor.state.tr.setMeta("addToHistory", false) : closeHistory(editor.state.tr);
      for (const job of jobs.values()) {
        const url = replacements.get(job.source);
        const node = transaction.doc.nodeAt(job.position);
        if (url && node?.type.name === "image" && node.attrs.src === job.source) {
          transaction.setNodeMarkup(job.position, undefined, { ...node.attrs, src: url });
        }
      }
      if (transaction.docChanged) {
        editor.view.dispatch(transaction);
        if (!insertion) editor.view.dispatch(closeHistory(editor.state.tr));
        imported = true;
      }
      if (imported && current()) await options.persist?.();
    } catch { failed = true; }
    finally {
      editor.off("transaction", track);
      release?.();
      if (imported && current()) options.onImported();
      if (current()) options.onState(failed ? "error" : "idle");
    }
  })();
};
