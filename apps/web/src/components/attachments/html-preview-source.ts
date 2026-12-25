export const MAX_INLINE_HTML_BYTES = 10 * 1024 * 1024;

export class HtmlPreviewTooLargeError extends Error {}

type HtmlPreviewSource =
  | { kind: "http"; url: string }
  | { kind: "resource" | "staged"; id: string };

const resourceId = (encoded: string) => {
  try {
    const id = decodeURIComponent(encoded);
    return /^[a-z0-9_-]+$/i.test(id) ? id : null;
  } catch {
    return null;
  }
};

const parseHtmlPreviewSource = (url: string): HtmlPreviewSource | null => {
  // 先校验原始路径，避免 URL 规范化掩盖路径穿越或伪造的资源地址。
  if (/[\s\\]/.test(url)) return null;
  const http = /^\/api\/v1\/resources\/([^/?#]+)\/blob(?:[?#].*)?$/.exec(url);
  if (http && resourceId(http[1])) return { kind: "http", url };

  const resource = /^edgeever-resource:\/\/(?:resource\/)?([^/?#]+)(?:[?#].*)?$/.exec(url);
  const staged = /^edgeever-staged:\/\/([^/?#]+)(?:[?#].*)?$/.exec(url);
  const match = resource || staged;
  const id = match ? resourceId(match[1]) : null;
  return id ? { kind: resource ? "resource" : "staged", id } : null;
};

export const isPreviewableHtml = (filename: string, url: string, mimeType = "") =>
  (/\.html?$/i.test(filename.trim()) || mimeType.split(";", 1)[0].trim().toLowerCase() === "text/html")
  && parseHtmlPreviewSource(url) !== null;

const requireAllowedSize = (size: number) => {
  if (size > MAX_INLINE_HTML_BYTES) throw new HtmlPreviewTooLargeError();
};

const abortReason = (signal: AbortSignal) => signal.reason ?? new DOMException("Aborted", "AbortError");

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw abortReason(signal);
};

// Bridge 没有取消接口；取消后立即结束等待，迟到的结果不再交给预览。
const withAbort = <T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener("abort", onAbort);
      onAbort();
    }
    pending.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(abortReason(signal));
        else resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
};

export const loadHtmlPreviewBytes = async (
  url: string,
  signal?: AbortSignal,
  bridge: Pick<EdgeEverDesktopBridge, "readResource" | "readStagedResource"> | undefined =
    typeof window === "undefined" ? undefined : window.edgeeverDesktop,
): Promise<Uint8Array> => {
  throwIfAborted(signal);
  const source = parseHtmlPreviewSource(url);
  if (!source) throw new Error("Unsupported HTML resource URL");

  if (source.kind !== "http") {
    if (!bridge) throw new Error("HTML resource bridge unavailable");
    const resource = await withAbort<{ bytes: Uint8Array }>(source.kind === "staged"
      ? bridge.readStagedResource(source.id)
      : bridge.readResource(source.id), signal);
    throwIfAborted(signal);
    requireAllowedSize(resource.bytes.byteLength);
    return new Uint8Array(resource.bytes);
  }

  const response = await withAbort(fetch(source.url, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  }), signal);
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`HTML resource request failed: ${response.status}`);
  }
  const declaredSize = Number(response.headers.get("Content-Length"));
  if (declaredSize > MAX_INLINE_HTML_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new HtmlPreviewTooLargeError();
  }

  if (!response.body) {
    const bytes = new Uint8Array(await withAbort(response.arrayBuffer(), signal));
    throwIfAborted(signal);
    requireAllowedSize(bytes.byteLength);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await withAbort(reader.read(), signal);
      if (done) break;
      byteLength += value.byteLength;
      requireAllowedSize(byteLength);
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  throwIfAborted(signal);
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};
