import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";

type DownloadedImage = { url: string; error: string }
  | { url: string; bytes: Uint8Array; mimeType: string; filename: string };

type PasteImageOptions = {
  download: (urls: string[]) => Promise<DownloadedImage[]>;
  upload: (file: File) => Promise<{ url: string }>;
  isCurrent: () => boolean;
  begin?: () => Promise<() => void>;
  persist?: () => Promise<unknown>;
  onState: (state: "uploading" | "idle" | "error") => void;
  onImported: () => void;
};

/** Insert the parsed slice immediately, then replace only surviving pasted images. */
export const pasteOfflineImages = (editor: Editor, event: ClipboardEvent, slice: Slice, options: PasteImageOptions) => {
  if (!editor.isEditable || editor.state.selection.$from.parent.type.spec.code) return false;
  const sources = new Set<string>();
  slice.content.descendants(node => {
    if (node.type.name === "image" && typeof node.attrs.src === "string" && /^https:\/\//i.test(node.attrs.src)) sources.add(node.attrs.src);
  });
  if (!sources.size) return false;

  // Start the native request while the paste's user activation is still active.
  const downloaded = options.download([...sources]);
  event.preventDefault();
  const insertion = editor.state.tr.replaceSelection(slice).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste");
  const jobs = new Map<number, { position: number; source: string }>();
  insertion.mapping.maps.forEach(map => map.forEach((_oldStart, _oldEnd, start, end) => {
    insertion.doc.nodesBetween(start, end, (node, position) => {
      if (node.type.name === "image" && sources.has(node.attrs.src)) jobs.set(position, { position, source: node.attrs.src });
    });
  }));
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
  editor.view.dispatch(insertion);
  options.onState("uploading");

  void (async () => {
    let release: (() => void) | undefined;
    let failed = false;
    let imported = false;
    const current = () => !editor.isDestroyed && editor.isEditable && options.isCurrent();
    try {
      const images = await downloaded;
      if (!current() || !jobs.size) return;
      release = await options.begin?.();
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
          const transaction = closeHistory(editor.state.tr);
          for (const job of pending()) {
            const node = transaction.doc.nodeAt(job.position);
            if (node?.type.name === "image" && node.attrs.src === job.source) {
              transaction.setNodeMarkup(job.position, undefined, { ...node.attrs, src: resource.url });
            }
          }
          if (transaction.docChanged) {
            editor.view.dispatch(transaction);
            imported = true;
          }
        } catch { failed = true; }
      }
      if (imported && current()) await options.persist?.();
    } catch { failed = true; }
    finally {
      editor.off("transaction", track);
      release?.();
      if (imported) options.onImported();
      if (current()) options.onState(failed ? "error" : "idle");
    }
  })();
  return true;
};
