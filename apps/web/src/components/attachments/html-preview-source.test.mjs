import { afterEach, describe, expect, test } from "bun:test";
import {
  HtmlPreviewTooLargeError,
  isPreviewableHtml,
  loadHtmlPreviewBytes,
  MAX_INLINE_HTML_BYTES,
} from "./html-preview-source.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const apiUrl = "/api/v1/resources/res_1/blob";
const forbiddenUrls = [
  "https://other.example/api/v1/resources/res_1/blob",
  "https://edgeever.local/api/v1/resources/res_1/blob",
  "//other.example/api/v1/resources/res_1/blob",
  "/other/api/v1/resources/res_1/blob",
  "/api/v1/resources/res_1",
  "/api/v1/resources/res_1/metadata",
  "/api/v1/resources/res_1/blob/extra",
  "/api/v1/resources/res_1/blob.html",
  "/api/v1/resources/../blob",
  "/api/v1/resources/%2e%2e/blob",
  "/api/v1/resources/res%2fsecret/blob",
  "/api/v1/resources/res%5csecret/blob",
  "/api/v1/resources/res_1/../res_2/blob",
  "/api/v1/resources/%ZZ/blob",
  " /api/v1/resources/res_1/blob",
  "/api/v1/resources/res_1/blob\n",
  "edgeever-resource://resource/res_1/extra",
  "edgeever-resource://other/res_1",
  "edgeever-resource://user@resource/res_1",
  "edgeever-resource://resource:123/res_1",
  "edgeever-resource://resource/%2e%2e",
  "edgeever-resource://resource/res%2fsecret",
  "edgeever-resource:///res_1",
  "edgeever-staged://stage_1/extra",
  "edgeever-staged://stage_1/",
  "edgeever-staged://stage_1@other",
  "edgeever-staged://%ZZ",
  "edgeever-staged://",
  "file:///tmp/course.html",
  "data:text/html,<h1>Course</h1>",
  "javascript:alert(1)",
];

describe("HTML preview sources", () => {
  test("recognizes HTML extensions and MIME only for local resource blobs", () => {
    for (const filename of ["course.html", "course.HTM", " Course.HTML "]) {
      expect(isPreviewableHtml(filename, apiUrl)).toBe(true);
    }
    expect(isPreviewableHtml("course", apiUrl, "Text/HTML; charset=utf-8")).toBe(true);
    expect(isPreviewableHtml("course.xhtml", apiUrl, "application/xhtml+xml")).toBe(false);
    expect(isPreviewableHtml("course.html.exe", apiUrl, "text/plain")).toBe(false);
    expect(isPreviewableHtml("course", apiUrl, "text/html-extra")).toBe(false);
    for (const url of [
      apiUrl,
      `${apiUrl}?download=course.html#chapter`,
      "edgeever-resource://resource/res_1",
      "edgeever-resource://res_1",
      "edgeever-staged://stage_1",
      "edgeever-resource://resource/res%5f1",
    ]) {
      expect(isPreviewableHtml("course.html", url)).toBe(true);
    }
  });

  test("rejects external URLs, metadata endpoints, traversal and forged desktop paths", () => {
    for (const url of forbiddenUrls) {
      expect(isPreviewableHtml("course.html", url)).toBe(false);
      expect(isPreviewableHtml("course", url, "text/html")).toBe(false);
    }
  });

  test("validates the source again before attempting HTTP or bridge reads", async () => {
    let calls = 0;
    const unexpectedRead = async () => { calls += 1; throw new Error("unexpected read"); };
    globalThis.fetch = unexpectedRead;
    const bridge = { readResource: unexpectedRead, readStagedResource: unexpectedRead };
    for (const url of forbiddenUrls) {
      await expect(loadHtmlPreviewBytes(url, undefined, bridge)).rejects.toThrow("Unsupported HTML resource URL");
    }
    expect(calls).toBe(0);
  });

  test("reads stored and staged bridge resources and copies bridge-owned bytes", async () => {
    const original = new Uint8Array([1, 2, 3]);
    const ids = [];
    const bridge = {
      readResource: async (id) => { ids.push(`resource:${id}`); return { type: "text/html", bytes: original }; },
      readStagedResource: async (id) => { ids.push(`staged:${id}`); return { name: "course.html", type: "text/html", bytes: original }; },
    };
    for (const url of ["edgeever-resource://resource/res%5f1", "edgeever-resource://res_1", "edgeever-staged://stage_1"]) {
      const bytes = await loadHtmlPreviewBytes(url, undefined, bridge);
      expect(bytes).toEqual(original);
      expect(bytes).not.toBe(original);
      bytes[0] = 99;
      expect(original[0]).toBe(1);
    }
    expect(ids).toEqual(["resource:res_1", "resource:res_1", "staged:stage_1"]);
  });

  test("rejects oversized bridge data for both desktop schemes", async () => {
    const read = async () => ({ type: "text/html", bytes: new Uint8Array(MAX_INLINE_HTML_BYTES + 1) });
    const bridge = { readResource: read, readStagedResource: read };
    for (const url of ["edgeever-resource://resource/res_1", "edgeever-staged://stage_1"]) {
      await expect(loadHtmlPreviewBytes(url, undefined, bridge)).rejects.toBeInstanceOf(HtmlPreviewTooLargeError);
    }
  });

  test("reports missing bridges and propagates bridge read failures", async () => {
    await expect(loadHtmlPreviewBytes("edgeever-staged://stage_1", undefined, undefined))
      .rejects.toThrow("HTML resource bridge unavailable");
    const failure = new Error("Resource not found");
    const read = async () => { throw failure; };
    await expect(loadHtmlPreviewBytes("edgeever-resource://resource/res_1", undefined, {
      readResource: read, readStagedResource: read,
    })).rejects.toBe(failure);
  });

  test("aborts before starting any HTTP or bridge operation", async () => {
    let calls = 0;
    const read = async () => { calls += 1; throw new Error("unexpected read"); };
    const controller = new AbortController();
    controller.abort();
    globalThis.fetch = read;
    for (const url of [apiUrl, "edgeever-resource://resource/res_1", "edgeever-staged://stage_1"]) {
      await expect(loadHtmlPreviewBytes(url, controller.signal, { readResource: read, readStagedResource: read }))
        .rejects.toHaveProperty("name", "AbortError");
    }
    expect(calls).toBe(0);
  });

  test("aborts a pending bridge read and ignores its late result", async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const controller = new AbortController();
    const request = loadHtmlPreviewBytes("edgeever-staged://stage_1", controller.signal, {
      readStagedResource: () => pending,
      readResource: async () => { throw new Error("wrong source"); },
    });
    controller.abort();
    await expect(request).rejects.toHaveProperty("name", "AbortError");
    finish({ name: "course.html", type: "text/html", bytes: new Uint8Array([1]) });
  });

  test("loads authenticated HTTP chunks without allowing redirects", async () => {
    const controller = new AbortController();
    const content = new TextEncoder().encode("<h1>课程</h1>");
    globalThis.fetch = async (url, options) => {
      expect(url).toBe(apiUrl);
      expect(options.credentials).toBe("same-origin");
      expect(options.cache).toBe("no-store");
      expect(options.redirect).toBe("error");
      expect(options.signal).toBe(controller.signal);
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(content.slice(0, 4));
          stream.enqueue(content.slice(4));
          stream.close();
        },
      }));
    };
    await expect(loadHtmlPreviewBytes(apiUrl, controller.signal)).resolves.toEqual(content);
  });

  test("rejects HTTP failures and releases their bodies", async () => {
    for (const status of [403, 404, 500]) {
      let canceled = false;
      globalThis.fetch = async () => new Response(new ReadableStream({
        cancel() { canceled = true; },
      }), { status });
      await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toThrow(`HTML resource request failed: ${status}`);
      expect(canceled).toBe(true);
    }
  });

  test("propagates network errors", async () => {
    const failure = new TypeError("Network failed");
    globalThis.fetch = async () => { throw failure; };
    await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toBe(failure);
  });

  test("rejects oversized Content-Length before reading and cancels the body", async () => {
    let pulls = 0;
    let canceled = false;
    const body = new ReadableStream({
      pull() { pulls += 1; },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    globalThis.fetch = async () => new Response(body, {
      headers: { "Content-Length": String(MAX_INLINE_HTML_BYTES + 1) },
    });
    await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toBeInstanceOf(HtmlPreviewTooLargeError);
    expect(pulls).toBe(0);
    expect(canceled).toBe(true);
    expect(body.locked).toBe(false);
  });

  test("enforces cumulative stream limits with absent or understated Content-Length", async () => {
    for (const headers of [{}, { "Content-Length": "1" }]) {
      let canceled = false;
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(new Uint8Array(MAX_INLINE_HTML_BYTES));
          stream.enqueue(new Uint8Array([1]));
        },
        cancel() { canceled = true; },
      });
      globalThis.fetch = async () => new Response(body, { headers });
      await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toBeInstanceOf(HtmlPreviewTooLargeError);
      expect(canceled).toBe(true);
      expect(body.locked).toBe(false);
    }
  });

  test("accepts exactly the byte limit", async () => {
    const content = new Uint8Array(MAX_INLINE_HTML_BYTES);
    content[content.length - 1] = 42;
    globalThis.fetch = async () => new Response(content, {
      headers: { "Content-Length": String(MAX_INLINE_HTML_BYTES) },
    });
    const bytes = await loadHtmlPreviewBytes(apiUrl);
    expect(bytes.byteLength).toBe(MAX_INLINE_HTML_BYTES);
    expect(bytes[bytes.length - 1]).toBe(42);
  });

  test("enforces the limit when a runtime exposes no response stream", async () => {
    globalThis.fetch = async () => ({
      ok: true,
      redirected: false,
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new ArrayBuffer(MAX_INLINE_HTML_BYTES + 1),
    });
    await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toBeInstanceOf(HtmlPreviewTooLargeError);
  });

  test("propagates stream failures and releases the reader lock", async () => {
    const failure = new Error("Broken stream");
    const body = new ReadableStream({ start(stream) { stream.error(failure); } });
    globalThis.fetch = async () => new Response(body);
    await expect(loadHtmlPreviewBytes(apiUrl)).rejects.toBe(failure);
    expect(body.locked).toBe(false);
  });

  test("aborts an in-flight stream read and cancels the body", async () => {
    let started;
    const reading = new Promise((resolve) => { started = resolve; });
    let canceled = false;
    const body = new ReadableStream({
      pull() { started(); },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    const controller = new AbortController();
    globalThis.fetch = async () => new Response(body);
    const request = loadHtmlPreviewBytes(apiUrl, controller.signal);
    await reading;
    controller.abort();
    await expect(request).rejects.toHaveProperty("name", "AbortError");
    expect(canceled).toBe(true);
    expect(body.locked).toBe(false);
  });
});
