import { expect, test } from "bun:test";
import { createPasteImageDownloader, createPasteImageFetch, registerPasteImageIpc } from "./paste-images.mjs";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const JPEG = new Uint8Array([255, 216, 255, 224, 5, 6, 7, 8]);

const imageResponse = (bytes, { status = 200, headers = {} } = {}) => new Response(bytes, {
  status,
  headers: { "content-type": "image/png", ...headers },
});

const createIpc = () => {
  const handlers = new Map();
  return {
    handlers,
    handle: (channel, handler) => handlers.set(channel, handler),
    invoke: (channel, event, payload) => handlers.get(channel)(event, payload),
  };
};

test("downloads a pasted image and detects its type from the content", async () => {
  const requests = [];
  const download = createPasteImageDownloader({
    userAgent: "EdgeEver Test",
    fetchPublic: async (url, init) => {
      requests.push({ url, init });
      return imageResponse(PNG);
    },
  });

  const results = await download(["https://cdn.example.com/a.png"]);

  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ url: "https://cdn.example.com/a.png", mimeType: "image/png", filename: "pasted-image-1.png" });
  expect(results[0].bytes).toEqual(PNG);
  expect(requests[0].init.headers["User-Agent"]).toBe("EdgeEver Test");
});

test("rejects a payload that is not an image even when the server claims one", async () => {
  const download = createPasteImageDownloader({
    fetchPublic: async () => imageResponse(new Uint8Array([1, 2, 3, 4, 5])),
  });

  const results = await download(["https://cdn.example.com/fake.png"]);

  expect(results).toEqual([{ url: "https://cdn.example.com/fake.png", error: "image_download_failed" }]);
});

test("a non-image response fails the import without failing the batch", async () => {
  const download = createPasteImageDownloader({
    fetchPublic: async (url) => (url.includes("broken")
      ? new Response("nope", { status: 200, headers: { "content-type": "text/html" } })
      : imageResponse(JPEG)),
  });

  const results = await download(["https://cdn.example.com/broken.png", "https://cdn.example.com/ok.jpg"]);

  expect(results[0]).toEqual({ url: "https://cdn.example.com/broken.png", error: "image_download_failed" });
  expect(results[1]).toMatchObject({ mimeType: "image/jpeg", filename: "pasted-image-2.jpg" });
});

test("follows a redirect only to a validated public image", async () => {
  const requested = [];
  const download = createPasteImageDownloader({
    fetchPublic: async (url) => {
      requested.push(url);
      if (requested.length === 1) {
        return new Response(null, { status: 302, headers: { location: "https://cdn.example.com/final.png" } });
      }
      return imageResponse(PNG);
    },
  });

  const results = await download(["https://cdn.example.com/start.png"]);

  expect(requested).toEqual(["https://cdn.example.com/start.png", "https://cdn.example.com/final.png"]);
  expect(results[0]).toMatchObject({ mimeType: "image/png" });
});

test("a redirect to a private address is refused", async () => {
  const download = createPasteImageDownloader({
    fetchPublic: async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8787/internal" } }),
  });

  const results = await download(["https://cdn.example.com/start.png"]);

  expect(results).toEqual([{ url: "https://cdn.example.com/start.png", error: "image_download_failed" }]);
});

test("a redirect loop stops after the allowed number of hops", async () => {
  let hops = 0;
  const download = createPasteImageDownloader({
    fetchPublic: async () => {
      hops++;
      return new Response(null, { status: 302, headers: { location: `https://cdn.example.com/${hops}.png` } });
    },
  });

  const results = await download(["https://cdn.example.com/start.png"]);

  expect(hops).toBe(5);
  expect(results[0].error).toBe("image_download_failed");
});

test("refuses an empty or oversized request list", async () => {
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(PNG) });

  await expect(download([])).rejects.toThrow("Invalid pasted images");
  await expect(download(Array.from({ length: 65 }, () => "https://cdn.example.com/a.png"))).rejects.toThrow("Invalid pasted images");
  await expect(download(["https://cdn.example.com/a.png", 42])).rejects.toThrow("Invalid pasted images");
});

test("downloads each distinct image once", async () => {
  const requested = [];
  const download = createPasteImageDownloader({
    fetchPublic: async (url) => { requested.push(url); return imageResponse(PNG); },
  });

  await download(["https://cdn.example.com/a.png", "https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]);

  expect(requested).toEqual(["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]);
});

test("the IPC handler refuses the request when the offline edition is disabled", async () => {
  const ipcMain = createIpc();
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(PNG) });
  registerPasteImageIpc(ipcMain, { enabled: false, authorize: () => true, userAgent: "EdgeEver Test", download });

  await expect(ipcMain.invoke("desktop:download-paste-images", {}, ["https://cdn.example.com/a.png"]))
    .rejects.toThrow("Image import forbidden");
});

test("the IPC handler refuses an unauthorized sender", async () => {
  const ipcMain = createIpc();
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(PNG) });
  registerPasteImageIpc(ipcMain, { enabled: true, authorize: () => false, userAgent: "EdgeEver Test", download });

  await expect(ipcMain.invoke("desktop:download-paste-images", {}, ["https://cdn.example.com/a.png"]))
    .rejects.toThrow("Image import forbidden");
});

test("the IPC handler serves an authorized sender", async () => {
  const ipcMain = createIpc();
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(PNG) });
  registerPasteImageIpc(ipcMain, { enabled: true, authorize: () => true, userAgent: "EdgeEver Test", download });

  const results = await ipcMain.invoke("desktop:download-paste-images", {}, ["https://cdn.example.com/a.png"]);

  expect(results[0]).toMatchObject({ mimeType: "image/png" });
});

test("uses an isolated system proxy without cookies, cache, or automatic redirects", async () => {
  const requests = [];
  const fetchImage = createPasteImageFetch({
    getSession: () => ({
      resolveProxy: async () => "PROXY localhost:7890",
      fetch: async (url, init) => { requests.push({ url, init }); return imageResponse(PNG); },
    }),
    fetchDirect: async () => { throw new Error("Unexpected direct request"); },
  });
  const controller = new AbortController();

  await fetchImage("https://cdn.example.com/a.png", { credentials: "include", redirect: "follow", signal: controller.signal });

  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ url: "https://cdn.example.com/a.png", init: { credentials: "omit", cache: "no-store", redirect: "manual", signal: controller.signal } });
});

test("direct proxy results and proxy fallback chains retain pinned direct requests", async () => {
  for (const proxy of ["DIRECT", "PROXY localhost:7890; DIRECT", "", "UNKNOWN localhost:7890"]) {
    const requests = [];
    const fetchImage = createPasteImageFetch({
      getSession: () => ({ resolveProxy: async () => proxy, fetch: async () => { throw new Error("Unexpected proxy request"); } }),
      fetchDirect: async (url, init) => { requests.push({ url, init }); return imageResponse(PNG); },
    });

    await fetchImage("https://cdn.example.com/a.png", { redirect: "manual" });

    expect(requests).toEqual([{ url: "https://cdn.example.com/a.png", init: { redirect: "manual" } }]);
  }
});

test("rejects private URLs before consulting the proxy", async () => {
  const fetchImage = createPasteImageFetch({ getSession: () => { throw new Error("Unexpected session access"); } });

  await expect(fetchImage("https://127.0.0.1/a.png")).rejects.toThrow("public Internet hostname");
  await expect(fetchImage("http://cdn.example.com/a.png")).rejects.toThrow("public HTTPS");
});

test("a stalled system proxy lookup respects the download timeout", async () => {
  const fetchImage = createPasteImageFetch({ getSession: () => ({ resolveProxy: () => new Promise(() => {}) }) });
  const download = createPasteImageDownloader({ fetchPublic: fetchImage, timeoutMs: 10 });

  expect(await download(["https://cdn.example.com/a.png"]))
    .toEqual([{ url: "https://cdn.example.com/a.png", error: "image_download_failed" }]);
});

test("detects WebP even when the URL has a PNG extension", async () => {
  const webp = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(webp, { headers: { "content-type": "image/webp" } }) });

  expect((await download(["https://cdn.example.com/a.png?format=webp"]))[0])
    .toMatchObject({ mimeType: "image/webp", filename: "pasted-image-1.webp", bytes: webp });
});

test("rejects oversized images and cancels their response stream", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(20 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const download = createPasteImageDownloader({ fetchPublic: async () => new Response(body, { headers: { "content-type": "image/png" } }) });

  expect((await download(["https://cdn.example.com/large.png"]))[0].error).toBe("image_download_failed");
  expect(cancelled).toBe(true);
});

test("cancels a stalled response body when the image download times out", async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const download = createPasteImageDownloader({ timeoutMs: 10, fetchPublic: async () => new Response(body, { headers: { "content-type": "image/png" } }) });

  expect((await download(["https://cdn.example.com/stalled.png"]))[0].error).toBe("image_download_failed");
  expect(cancelled).toBe(true);
});

test("the IPC handler rechecks authorization after downloading", async () => {
  const ipcMain = createIpc();
  let authorized = true;
  registerPasteImageIpc(ipcMain, {
    enabled: true,
    authorize: () => authorized,
    download: async () => { authorized = false; return []; },
  });

  await expect(ipcMain.invoke("desktop:download-paste-images", {}, ["https://cdn.example.com/a.png"]))
    .rejects.toThrow("Image import forbidden");
});
