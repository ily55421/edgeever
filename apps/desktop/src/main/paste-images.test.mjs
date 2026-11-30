import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { createPasteImageDownloader, createPasteImageFetch, registerPasteImageIpc } from "./paste-images.mjs";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const JPEG = new Uint8Array([255, 216, 255, 224, 5, 6, 7, 8]);
const contentFilename = (bytes, extension) => `pasted-image-${createHash("sha256").update(bytes).digest("hex")}.${extension}`;

const imageResponse = (bytes, { status = 200, headers = {} } = {}) => new Response(bytes, {
  status,
  headers: { "content-type": "image/png", ...headers },
});

const createIpc = () => {
  const handlers = new Map();
  const listeners = new Map();
  return {
    handlers,
    listeners,
    handle: (channel, handler) => handlers.set(channel, handler),
    on: (channel, listener) => listeners.set(channel, listener),
    invoke: (channel, event, payload) => handlers.get(channel)(event, payload),
    emit: (channel, event, payload) => listeners.get(channel)?.(event, payload),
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
  expect(results[0]).toMatchObject({ url: "https://cdn.example.com/a.png", mimeType: "image/png", filename: contentFilename(PNG, "png") });
  expect(results[0].bytes).toEqual(PNG);
  expect(requests[0].init.headers["User-Agent"]).toBe("EdgeEver Test");
});

test("rejects a payload that is not an image even when the server claims one", async () => {
  const download = createPasteImageDownloader({
    fetchPublic: async () => imageResponse(new Uint8Array([1, 2, 3, 4, 5])),
  });

  const results = await download(["https://cdn.example.com/fake.png"]);

  expect(results).toEqual([{ url: "https://cdn.example.com/fake.png", error: "image_unsupported_type" }]);
});

test("a non-image response fails the import without failing the batch", async () => {
  const download = createPasteImageDownloader({
    fetchPublic: async (url) => (url.includes("broken")
      ? new Response("nope", { status: 200, headers: { "content-type": "text/html" } })
      : imageResponse(JPEG)),
  });

  const results = await download(["https://cdn.example.com/broken.png", "https://cdn.example.com/ok.jpg"]);

  expect(results[0]).toEqual({ url: "https://cdn.example.com/broken.png", error: "image_download_failed" });
  expect(results[1]).toMatchObject({ mimeType: "image/jpeg", filename: contentFilename(JPEG, "jpg") });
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
    .toEqual([{ url: "https://cdn.example.com/a.png", error: "image_timeout" }]);
});

test("detects WebP even when the URL has a PNG extension", async () => {
  const webp = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(webp, { headers: { "content-type": "image/webp" } }) });

  expect((await download(["https://cdn.example.com/a.png?format=webp"]))[0])
    .toMatchObject({ mimeType: "image/webp", filename: contentFilename(webp, "webp"), bytes: webp });
});

test("rejects oversized images and cancels their response stream", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(20 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const download = createPasteImageDownloader({ fetchPublic: async () => new Response(body, { headers: { "content-type": "image/png" } }) });

  expect((await download(["https://cdn.example.com/large.png"]))[0].error).toBe("image_size_limit");
  expect(cancelled).toBe(true);
});

test("cancels a stalled response body when the image download times out", async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const download = createPasteImageDownloader({ timeoutMs: 10, fetchPublic: async () => new Response(body, { headers: { "content-type": "image/png" } }) });

  expect((await download(["https://cdn.example.com/stalled.png"]))[0].error).toBe("image_timeout");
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

test("uses a SHA-256 content filename independent of the source URL", async () => {
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(PNG) });
  const results = await download(["https://cdn.example.com/one.png", "https://cdn.example.com/two.png"]);

  expect(results.map(image => image.filename)).toEqual([contentFilename(PNG, "png"), contentFilename(PNG, "png")]);
});

test("keeps at most two batches with three active downloads each and releases cancelled slots", async () => {
  const requested = [];
  const controllers = Array.from({ length: 3 }, () => new AbortController());
  const download = createPasteImageDownloader({
    fetchPublic: (url, { signal }) => {
      requested.push(url);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  const batch = index => Array.from({ length: 5 }, (_, image) => `https://cdn.example.com/${index}/${image}.png`);
  const first = download(batch(0), { signal: controllers[0].signal });
  const second = download(batch(1), { signal: controllers[1].signal });
  let third;
  try {
    expect(requested).toEqual([...batch(0).slice(0, 3), ...batch(1).slice(0, 3)]);
    await expect(download(batch(2))).rejects.toMatchObject({ code: "image_too_many_imports" });
    controllers[0].abort();
    expect(await first).toEqual(batch(0).map(url => ({ url, error: "image_import_cancelled" })));
    third = download(batch(2), { signal: controllers[2].signal });
    expect(requested).toEqual([...batch(0).slice(0, 3), ...batch(1).slice(0, 3), ...batch(2).slice(0, 3)]);
  } finally {
    controllers.forEach(controller => controller.abort());
    await Promise.all([first, second, third]);
  }
});

test("enforces the cumulative batch size limit even when every individual image fits", async () => {
  const chunk = new Uint8Array(17 * 1024 * 1024);
  chunk.set(PNG);
  const urls = Array.from({ length: 4 }, (_, index) => `https://cdn.example.com/${index}.png`);
  const download = createPasteImageDownloader({ fetchPublic: async () => imageResponse(chunk) });

  const results = await download(urls);
  expect(results.filter(image => "bytes" in image)).toHaveLength(3);
  expect(results[3]).toEqual({ url: urls[3], error: "image_size_limit" });
});

test("cancelling a batch stops queued URLs and cancels only the three active response streams", async () => {
  const controller = new AbortController();
  const urls = Array.from({ length: 8 }, (_, index) => `https://cdn.example.com/${index}.png`);
  const requested = [];
  const cancelled = [];
  const progress = [];
  const download = createPasteImageDownloader({
    fetchPublic: async url => {
      requested.push(url);
      return new Response(new ReadableStream({ cancel() { cancelled.push(url); } }), {
        headers: { "content-type": "image/png" },
      });
    },
  });
  const pending = download(urls, { signal: controller.signal, onProgress: value => progress.push(value) });
  await new Promise(resolve => setImmediate(resolve));
  expect(requested).toEqual(urls.slice(0, 3));
  controller.abort();
  expect(await pending).toEqual(urls.map(url => ({ url, error: "image_import_cancelled" })));
  expect(requested).toEqual(urls.slice(0, 3));
  expect(cancelled.sort()).toEqual(urls.slice(0, 3));
  expect(progress.map(value => value.completed)).toEqual([1, 2, 3]);
  expect(progress.every(value => value.total === urls.length && value.errorCode === "image_import_cancelled")).toBe(true);

  // Cancellation must also release the batch slot for later explicit imports.
  const next = download([urls[0]], { signal: controller.signal });
  expect(await next).toEqual([{ url: urls[0], error: "image_import_cancelled" }]);
  expect(requested).toEqual(urls.slice(0, 3));
});

test("a pre-cancelled batch never schedules a URL or emits download progress", async () => {
  const controller = new AbortController();
  controller.abort();
  const requested = [];
  const progress = [];
  const download = createPasteImageDownloader({ fetchPublic: async url => { requested.push(url); return imageResponse(PNG); } });
  const urls = ["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"];

  expect(await download(urls, { signal: controller.signal, onProgress: value => progress.push(value) }))
    .toEqual(urls.map(url => ({ url, error: "image_import_cancelled" })));
  expect(requested).toEqual([]);
  expect(progress).toEqual([]);
  expect((await download([urls[0]]))[0]).toMatchObject({ url: urls[0], bytes: PNG });
});

test("cancels an image request only for the owning sender and frame", async () => {
  const ipcMain = createIpc();
  let started;
  const began = new Promise(resolve => { started = resolve; });
  let controllerSignal;
  registerPasteImageIpc(ipcMain, {
    enabled: true,
    authorize: () => true,
    download: async (_urls, { signal }) => {
      controllerSignal = signal;
      started();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  const event = { sender: {}, senderFrame: {} };
  const pending = ipcMain.invoke("desktop:download-paste-images", event, { requestId: "request-1", urls: ["https://cdn.example.com/a.png"] });
  await began;
  ipcMain.emit("desktop:cancel-paste-images", { sender: event.sender, senderFrame: {} }, "request-1");
  expect(controllerSignal.aborted).toBe(false);
  ipcMain.emit("desktop:cancel-paste-images", event, "request-1");
  expect(controllerSignal.aborted).toBe(true);
  await expect(pending).rejects.toMatchObject({ code: "image_import_cancelled" });
});

test("cancels in-flight image work when the initiating sender is destroyed", async () => {
  const { EventEmitter } = await import("node:events");
  const ipcMain = createIpc();
  let started;
  const began = new Promise(resolve => { started = resolve; });
  let controllerSignal;
  registerPasteImageIpc(ipcMain, {
    enabled: true,
    authorize: () => true,
    download: async (_urls, { signal }) => {
      controllerSignal = signal;
      started();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  const sender = new EventEmitter();
  const pending = ipcMain.invoke("desktop:download-paste-images", { sender, senderFrame: {} }, {
    requestId: "request-destroy", urls: ["https://cdn.example.com/a.png"],
  });
  await began;
  sender.emit("destroyed");
  expect(controllerSignal.aborted).toBe(true);
  await expect(pending).rejects.toMatchObject({ code: "image_import_cancelled" });
});
