import { createHash } from "node:crypto";
import { createNodePublicFetch, nodePublicFetch } from "@edgeever/public-network/node";
import { validatePublicUrl } from "@edgeever/public-network/policy";
import { createPasteImageResolve } from "./paste-image-dns.mjs";

const MAX_IMAGES = 64;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
const codedError = (code, message) => Object.assign(new Error(message), { code });

const imageMimeType = (bytes) => {
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 8 && bytes.subarray(0, 8).every((byte, index) => byte === [137, 80, 78, 71, 13, 10, 26, 10][index])) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return "image/avif";
  throw codedError("image_unsupported_type", "The downloaded file is not a supported image");
};

/** A configured system proxy resolves destinations itself; direct requests retain DNS pinning. */
export const createPasteImageFetch = ({
  getSession,
  fetchDirect = (url, init) => createNodePublicFetch({ resolve: createPasteImageResolve({ signal: init?.signal }) })(url, init),
}) => async (url, init) => {
  validatePublicUrl(url);
  const isolated = getSession();
  init?.signal?.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(init.signal.reason);
    init?.signal?.addEventListener("abort", abort, { once: true });
  });
  let proxy;
  try { proxy = await Promise.race([isolated.resolveProxy(url), cancelled]); }
  finally { init?.signal?.removeEventListener("abort", abort); }
  init?.signal?.throwIfAborted();
  // Never let Chromium fall back to an unvalidated direct connection.
  if (/^(?:PROXY|HTTPS|SOCKS4?|SOCKS5)\s/i.test(proxy) && !/(?:^|;)\s*DIRECT\b/i.test(proxy)) {
    return isolated.fetch(url, { ...init, credentials: "omit", cache: "no-store", redirect: "manual" });
  }
  return fetchDirect(url, init);
};

/** Only explicit paste imports may reach the Internet in the local-only edition. */
export const createPasteImageDownloader = ({ fetchPublic = nodePublicFetch, userAgent, timeoutMs = 20_000 } = {}) => {
  let active = 0;
  return async (input, { signal, onProgress } = {}) => {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_IMAGES
      || input.some(url => typeof url !== "string" || url.length > 8192)) throw codedError("image_invalid_request", "Invalid pasted images");
    if (active >= 2) throw codedError("image_too_many_imports", "Too many image imports");
    active++;
    const urls = [...new Set(input)];
    const results = Array.from({ length: urls.length });
    let next = 0;
    let completed = 0;
    let totalBytes = 0;
    const report = (errorCode) => {
      try { onProgress?.({ phase: "downloading", completed, total: urls.length, ...(errorCode ? { errorCode } : {}) }); } catch {}
    };
    try {
      await Promise.all(Array.from({ length: Math.min(3, urls.length) }, async () => {
        while (next < urls.length && !signal?.aborted) {
          const index = next++;
          const source = urls[index];
          const controller = new AbortController();
          const abortParent = () => controller.abort(signal.reason ?? codedError("image_import_cancelled", "Image import cancelled"));
          if (signal?.aborted) abortParent();
          else signal?.addEventListener("abort", abortParent, { once: true });
          const timeout = setTimeout(() => controller.abort(codedError("image_timeout", "Image download timed out")), timeoutMs);
          let reader;
          let errorCode;
          try {
            let url = validatePublicUrl(source);
            let response;
            for (let redirects = 0; ; redirects++) {
              controller.signal.throwIfAborted();
              response = await fetchPublic(url.href, {
                headers: { "User-Agent": userAgent || "Mozilla/5.0 EdgeEver", Accept: "image/avif,image/webp,image/*;q=0.8" },
                redirect: "manual", signal: controller.signal,
              });
              if (![301, 302, 303, 307, 308].includes(response.status)) break;
              await response.body?.cancel();
              if (redirects >= 4 || !response.headers.get("location")) throw codedError("image_download_failed", "Too many image redirects");
              url = validatePublicUrl(new URL(response.headers.get("location"), url).href);
            }
            if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/")) {
              await response.body?.cancel();
              throw codedError("image_download_failed", "Image download failed");
            }
            reader = response.body?.getReader();
            if (!reader) throw codedError("image_download_failed", "The downloaded image is empty");
            const abort = () => { void reader.cancel().catch(() => {}); };
            controller.signal.addEventListener("abort", abort, { once: true });
            let bytes;
            try {
              const chunks = [];
              let size = 0;
              while (true) {
                controller.signal.throwIfAborted();
                const { done, value } = await reader.read();
                controller.signal.throwIfAborted();
                if (done) break;
                size += value.byteLength;
                totalBytes += value.byteLength;
                if (size > MAX_IMAGE_BYTES || totalBytes > MAX_BATCH_BYTES) throw codedError("image_size_limit", "Image import exceeds the size limit");
                chunks.push(value);
              }
              bytes = new Uint8Array(size);
              let offset = 0;
              for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
            } finally { controller.signal.removeEventListener("abort", abort); }
            const mimeType = imageMimeType(bytes);
            const hash = createHash("sha256").update(bytes).digest("hex");
            results[index] = { url: source, bytes, mimeType, filename: `pasted-image-${hash}.${IMAGE_EXTENSIONS[mimeType]}` };
          } catch (error) {
            errorCode = signal?.aborted ? "image_import_cancelled"
              : controller.signal.reason?.code === "image_timeout" ? "image_timeout"
                : error?.code || "image_download_failed";
            results[index] = { url: source, error: errorCode };
          } finally {
            await reader?.cancel().catch(() => {});
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abortParent);
            if (!controller.signal.aborted) controller.abort();
            completed++;
            report(errorCode);
          }
        }
      }));
      // Keep a result for every source without scheduling canceled queue entries.
      for (; next < urls.length; next++) results[next] = { url: urls[next], error: "image_import_cancelled" };
      return results;
    } finally { active--; }
  };
};

const CANCELLED = "Image import cancelled";
const isRequestOwner = (request, event) => request.sender === event.sender && request.frame === event.senderFrame;
const cleanupListener = (emitter, name, listener) => {
  if (typeof emitter?.removeListener === "function") emitter.removeListener(name, listener);
};

/** Associate cancellation with the initiating renderer and frame, never just a guessable request ID. */
export const registerPasteImageIpc = (ipcMain, { enabled, authorize, userAgent, download = createPasteImageDownloader({ userAgent }) }) => {
  const requests = new Map();
  const cancel = (request) => {
    if (!request.controller.signal.aborted) request.controller.abort(codedError("image_import_cancelled", CANCELLED));
  };
  const remove = (request) => {
    if (request.requestId && requests.get(request.requestId) === request) requests.delete(request.requestId);
    cleanupListener(request.sender, "destroyed", request.onSenderDestroyed);
    cleanupListener(request.frame, "destroyed", request.onFrameDestroyed);
  };

  if (typeof ipcMain.on === "function") {
    ipcMain.on("desktop:cancel-paste-images", (event, requestId) => {
      if (typeof requestId !== "string") return;
      const request = requests.get(requestId);
      if (request && isRequestOwner(request, event)) cancel(request);
    });
  }

  ipcMain.handle("desktop:download-paste-images", async (event, payload) => {
    const requestId = Array.isArray(payload) ? undefined : payload?.requestId;
    const urls = Array.isArray(payload) ? payload : payload?.urls;
    if (!enabled || !authorize(event)) throw codedError("image_import_forbidden", "Image import forbidden");
    if (requestId !== undefined && (typeof requestId !== "string" || requestId.length < 1 || requestId.length > 128)) {
      throw codedError("image_invalid_request", "Invalid image import request ID");
    }
    if (requestId && requests.has(requestId)) throw codedError("image_request_conflict", "Image import request already exists");

    const request = {
      requestId,
      sender: event.sender,
      frame: event.senderFrame,
      controller: new AbortController(),
      onSenderDestroyed: null,
      onFrameDestroyed: null,
    };
    request.onSenderDestroyed = () => cancel(request);
    request.onFrameDestroyed = () => cancel(request);
    if (requestId) requests.set(requestId, request);
    request.sender?.once?.("destroyed", request.onSenderDestroyed);
    request.frame?.once?.("destroyed", request.onFrameDestroyed);
    try {
      const results = await download(urls, {
        signal: request.controller.signal,
        onProgress: (progress) => {
          if (request.controller.signal.aborted || !requestId || !authorize(event)) return;
          try { request.sender?.send?.("desktop:paste-image-progress", requestId, progress); } catch {}
        },
      });
      if (request.controller.signal.aborted) throw request.controller.signal.reason;
      if (!authorize(event)) throw codedError("image_import_forbidden", "Image import forbidden");
      return results;
    } finally { remove(request); }
  });
};
