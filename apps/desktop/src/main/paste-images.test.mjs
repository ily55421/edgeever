import { expect, test } from "bun:test";
import { createPasteImageDownloader, registerPasteImageIpc } from "./paste-images.mjs";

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
