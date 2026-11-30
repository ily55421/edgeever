import { createNodePublicFetch, nodePublicFetch } from "@edgeever/public-network/node";
import { validatePublicUrl } from "@edgeever/public-network/policy";
import { createPasteImageResolve } from "./paste-image-dns.mjs";

const MAX_IMAGES = 64;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

const imageMimeType = (bytes) => {
  const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 8 && bytes.subarray(0, 8).every((byte, index) => byte === [137, 80, 78, 71, 13, 10, 26, 10][index])) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return "image/avif";
  throw new Error("The downloaded file is not a supported image");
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
  return async (input) => {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_IMAGES
      || input.some(url => typeof url !== "string" || url.length > 8192)) throw new Error("Invalid pasted images");
    if (active >= 2) throw new Error("Too many image imports");
    active++;
    const urls = [...new Set(input)];
    const results = new Array(urls.length);
    let next = 0;
    let totalBytes = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(3, urls.length) }, async () => {
        while (next < urls.length) {
          const index = next++;
          const source = urls[index];
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(new Error("Image download timed out")), timeoutMs);
          let reader;
          try {
            let url = validatePublicUrl(source);
            let response;
            for (let redirects = 0; ; redirects++) {
              response = await fetchPublic(url.href, {
                headers: { "User-Agent": userAgent || "Mozilla/5.0 EdgeEver", Accept: "image/avif,image/webp,image/*;q=0.8" },
                redirect: "manual", signal: controller.signal,
              });
              if (![301, 302, 303, 307, 308].includes(response.status)) break;
              await response.body?.cancel();
              if (redirects >= 4 || !response.headers.get("location")) throw new Error("Too many image redirects");
              url = validatePublicUrl(new URL(response.headers.get("location"), url).href);
            }
            if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("image/")) {
              await response.body?.cancel();
              throw new Error("Image download failed");
            }
            reader = response.body?.getReader();
            if (!reader) throw new Error("The downloaded image is empty");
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
                if (size > MAX_IMAGE_BYTES || totalBytes > MAX_BATCH_BYTES) throw new Error("Image import exceeds the size limit");
                chunks.push(value);
              }
              bytes = new Uint8Array(size);
              let offset = 0;
              for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
            } finally { controller.signal.removeEventListener("abort", abort); }
            const mimeType = imageMimeType(bytes);
            results[index] = { url: source, bytes, mimeType, filename: `pasted-image-${index + 1}.${IMAGE_EXTENSIONS[mimeType]}` };
          } catch {
            results[index] = { url: source, error: "image_download_failed" };
          } finally {
            await reader?.cancel().catch(() => {});
            clearTimeout(timeout);
            controller.abort();
          }
        }
      }));
      return results;
    } finally { active--; }
  };
};

export const registerPasteImageIpc = (ipcMain, { enabled, authorize, userAgent, download = createPasteImageDownloader({ userAgent }) }) => {
  ipcMain.handle("desktop:download-paste-images", async (event, urls) => {
    if (!enabled || !authorize(event)) throw new Error("Image import forbidden");
    const results = await download(urls);
    if (!authorize(event)) throw new Error("Image import forbidden");
    return results;
  });
};
