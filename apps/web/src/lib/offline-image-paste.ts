import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";

type DownloadedImage = { url: string; error: string }
  | { url: string; bytes: Uint8Array; mimeType: string; filename: string };

export type PasteImageProgress = {
  phase: "downloading" | "uploading" | "persisting";
  completed: number;
  total: number;
  canCancel: boolean;
  canRetry: boolean;
  errorCode?: string;
};

export type PasteImageTaskHandle = {
  readonly canCancel: boolean;
  readonly canRetry: boolean;
  cancel: () => void;
  retry: () => void;
  dispose: () => void;
};

type PasteImageContext = {
  signal: AbortSignal;
  onProgress: (progress: { phase: "downloading"; completed: number; total: number; errorCode?: string }) => void;
};

export type PasteImageOptions = {
  download: (urls: string[], context?: PasteImageContext) => Promise<DownloadedImage[]>;
  upload: (file: File, context?: { signal: AbortSignal }) => Promise<{ url: string }>;
  isCurrent: () => boolean;
  begin?: () => Promise<() => void>;
  persist?: () => Promise<void>;
  onState: (state: "uploading" | "idle" | "error") => void;
  onProgress?: (progress: PasteImageProgress) => void;
  onTask?: (task: PasteImageTaskHandle | null) => void;
  onImported: () => void;
};

type PasteImageAttemptResult = { failed: boolean; imported?: boolean; errorCode?: string };
type PasteImageAttempt = (signal: AbortSignal, report: (progress: Omit<PasteImageProgress, "canCancel" | "canRetry">) => void) => Promise<PasteImageAttemptResult>;

/** Keep download IDs and progress listeners in the renderer; only plain data crosses IPC. */
let pasteImageRequestSequence = 0;
const newPasteImageRequestId = () => {
  try { return globalThis.crypto.randomUUID(); }
  catch { return `paste-image-${Date.now()}-${++pasteImageRequestSequence}`; }
};

export const downloadDesktopPasteImages = (
  desktop: Pick<NonNullable<Window["edgeeverDesktop"]>, "downloadPasteImages" | "cancelPasteImages" | "onPasteImageProgress">,
  urls: string[],
  context: Partial<Pick<PasteImageContext, "signal" | "onProgress">> = {},
): Promise<DownloadedImage[]> => {
  const requestId = newPasteImageRequestId();
  const signal = context.signal;
  if (signal?.aborted) return Promise.reject(signal.reason ?? Object.assign(new Error("Image import cancelled"), { code: "image_import_cancelled" }));
  if (!desktop.downloadPasteImages) return Promise.reject(Object.assign(new Error("Image import unavailable"), { code: "image_import_unavailable" }));
  const removeProgress = desktop.onPasteImageProgress?.((id, progress) => {
    if (id === requestId) {
      try { context.onProgress?.(progress); } catch {}
    }
  });
  let abortListener: (() => void) | undefined;
  let abortPromise: Promise<never> | undefined;
  if (signal) {
    abortPromise = new Promise((_, reject) => {
      abortListener = () => {
        desktop.cancelPasteImages?.(requestId);
        reject(signal.reason ?? Object.assign(new Error("Image import cancelled"), { code: "image_import_cancelled" }));
      };
      signal.addEventListener("abort", abortListener, { once: true });
    });
  }
  let request: Promise<DownloadedImage[]>;
  try {
    request = desktop.downloadPasteImages(requestId, urls);
  } catch (error) {
    request = Promise.reject(error);
  }
  return Promise.race([request, ...(abortPromise ? [abortPromise] : [])]).finally(() => {
    if (abortListener) signal?.removeEventListener("abort", abortListener);
    removeProgress?.();
  });
};

export const createPasteImageTask = (options: PasteImageOptions, attempt: PasteImageAttempt,
  onFinish: (result: PasteImageAttemptResult, terminal: boolean) => void, isActive: () => boolean = () => true) => {
  let controller: AbortController | undefined;
  let running = false;
  let retryable = false;
  let cancelled = false;
  let disposed = false;
  let latest: Omit<PasteImageProgress, "canCancel" | "canRetry"> = { phase: "downloading", completed: 0, total: 0 };
  const notify = () => {
    if (disposed || !isActive()) return;
    try { options.onProgress?.({ ...latest, canCancel: running && !controller?.signal.aborted, canRetry: retryable }); } catch {}
  };
  const report = (progress: Omit<PasteImageProgress, "canCancel" | "canRetry">) => { latest = progress; notify(); };
  const handle: PasteImageTaskHandle = {
    get canCancel() { return running && !controller?.signal.aborted; },
    get canRetry() { return retryable && !running && !cancelled && !disposed; },
    cancel() {
      if (disposed || cancelled) return;
      cancelled = true;
      retryable = false;
      latest = { ...latest, errorCode: "image_import_cancelled" };
      if (controller && !controller.signal.aborted) controller.abort(Object.assign(new Error("Image import cancelled"), { code: "image_import_cancelled" }));
      if (!running) {
        notify();
        try { if (!disposed && isActive()) options.onState("idle"); } catch {}
        onFinish({ failed: false, errorCode: "image_import_cancelled" }, true);
      } else notify();
      if (!running && !disposed) { try { options.onTask?.(null); } catch {} }
    },
    retry() {
      if (!handle.canRetry) return;
      cancelled = false;
      latest = { ...latest };
      delete latest.errorCode;
      void run();
    },
    dispose() {
      if (disposed) return;
      if (!cancelled) {
        cancelled = true;
        retryable = false;
        latest = { ...latest, errorCode: "image_import_cancelled" };
        if (controller && !controller.signal.aborted) controller.abort(Object.assign(new Error("Image import cancelled"), { code: "image_import_cancelled" }));
        if (!running) onFinish({ failed: false, errorCode: "image_import_cancelled" }, true);
        notify();
      }
      disposed = true;
      try { options.onTask?.(null); } catch {}
    },
  };
  const run = async () => {
    if (running || disposed || cancelled) return;
    running = true;
    retryable = false;
    latest = { ...latest };
    delete latest.errorCode;
    controller = new AbortController();
    try { if (!disposed && isActive()) options.onState("uploading"); } catch {}
    notify();
    let result: PasteImageAttemptResult;
    try {
      result = await attempt(controller.signal, report);
      if (controller.signal.aborted) {
        result = { failed: false, errorCode: "image_import_cancelled" };
        latest = { ...latest, errorCode: "image_import_cancelled" };
      } else if (result.errorCode) latest = { ...latest, errorCode: result.errorCode };
      else if (!result.failed && latest.errorCode) {
        latest = { ...latest };
        delete latest.errorCode;
      }
    } catch (error) {
      result = { failed: true, errorCode: (error as { code?: string })?.code ?? "image_import_failed" };
      latest = { ...latest, errorCode: result.errorCode };
    }
    running = false;
    controller = undefined;
    retryable = result.failed && !cancelled && !disposed;
    try { if (!disposed && isActive()) options.onState(retryable ? "error" : "idle"); } catch {}
    onFinish(result, !retryable);
    notify();
    if (!retryable && !disposed) { try { options.onTask?.(null); } catch {} }
  };
  try { options.onTask?.(handle); } catch {}
  void run();
  return handle;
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
  const current = () => !editor.isDestroyed && editor.isEditable && options.isCurrent();
  const downloaded = new Map<string, Extract<DownloadedImage, { bytes: Uint8Array }>>();
  const uploaded = new Map<string, string>();
  let persistPending = false;
  let persisted = false;
  let importedNotified = false;
  const attempt: PasteImageAttempt = async (signal, report) => {
    if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
    let release: (() => void) | undefined;
    let failed = false;
    let errorCode: string | undefined;
    let imported = false;
    const activeSources = () => [...new Set([...jobs.values()].map(job => job.source))];
    try {
      const sources = activeSources();
      const missing = sources.filter(source => !downloaded.has(source));
      if (missing.length) {
        report({ phase: "downloading", completed: 0, total: missing.length });
        let result: DownloadedImage[];
        try {
          const request = options.download(missing, { signal, onProgress: progress => report(progress) });
          result = await request;
        } catch (error) {
          if (signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
          failed = true;
          errorCode = (error as { code?: string })?.code ?? "image_download_failed";
          result = [];
        }
        if (signal.aborted || !current()) return { failed: false, errorCode: "image_import_cancelled" };
        for (const image of result) {
          if ("error" in image) { failed = true; errorCode ??= image.error; }
          else downloaded.set(image.url, image);
        }
        for (const source of missing) {
          if (!downloaded.has(source)) { failed = true; errorCode ??= "image_download_failed"; }
        }
        report({ phase: "downloading", completed: missing.length, total: missing.length, ...(failed && errorCode ? { errorCode } : {}) });
      }
      if (!current() || signal.aborted || (!jobs.size && !(persistPending && !persisted))) return { failed: false, errorCode: "image_import_cancelled" };
      const activeAfterDownload = activeSources();
      const uploadSources = [...downloaded.keys()].filter(source => activeAfterDownload.includes(source) && !uploaded.has(source));
      const needsPersist = persistPending && !persisted;
      if (uploadSources.length || needsPersist) {
        try { release = await options.begin?.(); }
        catch (error) {
          return { failed: true, imported: false, errorCode: (error as { code?: string })?.code ?? "image_import_prepare_failed" };
        }
      }
      if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
      report({ phase: "uploading", completed: 0, total: uploadSources.length, ...(failed && errorCode ? { errorCode } : {}) });
      for (let index = 0; index < uploadSources.length; index++) {
        const source = uploadSources[index];
        if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
        const image = downloaded.get(source)!;
        try {
          const bytes = new Uint8Array(image.bytes.byteLength);
          bytes.set(image.bytes);
          const resource = await options.upload(new File([bytes.buffer], image.filename, { type: image.mimeType }), { signal });
          if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
          uploaded.set(source, resource.url);
        } catch (error) {
          if (signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
          failed = true;
          errorCode ??= (error as { code?: string })?.code ?? "image_upload_failed";
        }
        report({ phase: "uploading", completed: index + 1, total: uploadSources.length, ...(failed && errorCode ? { errorCode } : {}) });
      }
      if (!current() || signal.aborted) return { failed: false, errorCode: "image_import_cancelled" };
      const transaction = insertion ? editor.state.tr.setMeta("addToHistory", false) : closeHistory(editor.state.tr);
      for (const job of jobs.values()) {
        const url = uploaded.get(job.source);
        const node = transaction.doc.nodeAt(job.position);
        if (url && node?.type.name === "image" && node.attrs.src === job.source) {
          transaction.setNodeMarkup(job.position, undefined, { ...node.attrs, src: url });
        }
      }
      if (transaction.docChanged) {
        editor.view.dispatch(transaction);
        if (!insertion) editor.view.dispatch(closeHistory(editor.state.tr));
        imported = true;
        persistPending = true;
        persisted = false;
      }
      if (persistPending && !persisted && current()) {
        report({ phase: "persisting", completed: 0, total: 1 });
        try {
          await options.persist?.();
          persisted = true;
          report({ phase: "persisting", completed: 1, total: 1 });
        } catch (error) {
          failed = true;
          errorCode ??= (error as { code?: string })?.code ?? "image_persist_failed";
        }
      }
      return { failed, imported, ...(errorCode ? { errorCode } : {}) };
    } finally { release?.(); }
  };
  createPasteImageTask(options, attempt, (result, terminal) => {
    if (terminal) editor.off("transaction", track);
    if (result.imported && current() && !importedNotified) {
      importedNotified = true;
      options.onImported();
    }
  }, current);
};
