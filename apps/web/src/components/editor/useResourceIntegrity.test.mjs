import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { useResourceIntegrity } from "./useResourceIntegrity.ts";

const globals = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
const originals = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root;
let restoreDesktop;
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined;
  restoreDesktop?.();
  restoreDesktop = undefined;
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

const doc = src => ({ type: "doc", content: [{ type: "image", attrs: { src } }] });
const remoteDoc = () => doc("https://images.example/note.png");
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const inspection = (references, status = "verified") => ({
  checkedCount: references.length,
  results: references.map(item => ({ ...item, status })),
});

const mount = async ({ strict = false, desktop = true } = {}) => {
  const { window } = parseHTML("<html><body><div id='root'></div></body></html>");
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // linkedom's window forwards unknown properties to globalThis.
  const previousDesktop = Object.getOwnPropertyDescriptor(window, "edgeeverDesktop");
  restoreDesktop = () => {
    if (previousDesktop) Object.defineProperty(window, "edgeeverDesktop", previousDesktop);
    else delete window.edgeeverDesktop;
  };
  const requests = [];
  window.edgeeverDesktop = desktop ? {
    inspectResources(references) {
      const request = { references, ...deferred() };
      requests.push(request);
      return request.promise;
    },
  } : undefined;
  root = createRoot(window.document.getElementById("root"));
  let currentDoc = remoteDoc();
  let value;
  const Harness = ({ identity }) => {
    value = useResourceIntegrity({ identity, getDocument: () => currentDoc, apiBaseUrl: "https://notes.example" });
    return null;
  };
  const render = async (identity = "instance-a:note-a") => {
    const element = createElement(Harness, { identity });
    await act(async () => root.render(strict ? createElement(StrictMode, null, element) : element));
  };
  await render();
  return {
    get value() { return value; },
    setDocument(document) { currentDoc = document; },
    render,
    requests,
    async unmount() {
      await act(async () => root.unmount());
      root = undefined;
    },
    async check() {
      let pending;
      await act(async () => { pending = value.check(); });
      return { pending };
    },
    async confirm(proceed, cancel, format) {
      let intercepted;
      await act(async () => { intercepted = value.confirmExport(currentDoc, proceed, cancel, format); });
      return intercepted;
    },
  };
};

const popup = () => ({ closed: false, closes: 0, close() { this.closed = true; this.closes++; } });

describe("resource integrity hook lifecycle", () => {
  test("cancel, identity change and unmount dispose the pending PDF window once", async () => {
    const h = await mount({ strict: true });
    let exports = 0;
    for (const action of ["cancel", "identity", "unmount"]) {
      const printWindow = popup();
      expect(await h.confirm(() => exports++, () => printWindow.close())).toBe(true);
      expect(printWindow.closed).toBe(false);
      if (action === "cancel") await act(async () => { h.value.cancelExport(); h.value.cancelExport(); });
      else if (action === "identity") await h.render("instance-b:note-a");
      else await h.unmount();
      expect(printWindow.closes).toBe(1);
      expect(exports).toBe(0);
      if (action !== "unmount") expect(h.value.exportConfirmation).toBeNull();
    }
  });

  test("unchanged content survives ordinary rerenders and exports only once", async () => {
    const h = await mount();
    let exports = 0;
    let cancels = 0;
    await h.confirm(() => exports++, () => cancels++);
    await h.render();
    const proceed = h.value.proceedExport;
    await act(async () => { proceed(); proceed(); });
    expect(exports).toBe(1);
    expect(cancels).toBe(0);
    expect(h.value.exportConfirmation).toBeNull();
    await h.unmount();
    expect(cancels).toBe(0);
  });

  test("changed content blocks the old export until canceled and confirmed again", async () => {
    const h = await mount();
    let oldExports = 0;
    let newExports = 0;
    const printWindow = popup();
    await h.confirm(() => oldExports++, () => printWindow.close());
    h.setDocument(doc("https://images.example/edited.png"));
    await h.render();
    await act(async () => h.value.proceedExport());
    expect(oldExports).toBe(0);
    expect(h.value.exportChanged).toBe(true);
    expect(h.value.exportConfirmation).not.toBeNull();
    await act(async () => h.value.cancelExport());
    expect(printWindow.closed).toBe(true);
    await h.confirm(() => newExports++);
    expect(h.value.exportChanged).toBe(false);
    await act(async () => h.value.proceedExport());
    expect(oldExports).toBe(0);
    expect(newExports).toBe(1);
  });

  test("a retained confirmation cannot export after cancellation or replacement", async () => {
    const h = await mount();
    let oldExports = 0;
    let newExports = 0;
    const printWindow = popup();
    await h.confirm(() => oldExports++, () => printWindow.close());
    const oldProceed = h.value.proceedExport;
    await act(async () => h.value.cancelExport());
    await act(async () => oldProceed());
    expect(oldExports).toBe(0);
    await h.confirm(() => oldExports++);
    const replacedProceed = h.value.proceedExport;
    await h.confirm(() => newExports++);
    await act(async () => replacedProceed());
    expect(oldExports).toBe(0);
    expect(h.value.exportConfirmation).not.toBeNull();
    await act(async () => h.value.proceedExport());
    expect(newExports).toBe(1);
  });

  test("a retained confirmation cannot export after unmount or a round trip to another note", async () => {
    const h = await mount();
    let exports = 0;
    await h.confirm(() => exports++);
    const oldProceed = h.value.proceedExport;
    await h.render("instance-a:note-b");
    await h.render();
    await act(async () => oldProceed());
    expect(exports).toBe(0);
    await h.confirm(() => exports++);
    const unmountedProceed = h.value.proceedExport;
    await h.unmount();
    unmountedProceed();
    expect(exports).toBe(0);
  });

  test("replacing a pending export disposes its window but not the successful replacement", async () => {
    const h = await mount();
    const first = popup();
    const second = popup();
    let exports = 0;
    await h.confirm(() => { throw new Error("stale export"); }, () => first.close());
    await h.confirm(() => exports++, () => second.close());
    expect(first.closes).toBe(1);
    await act(async () => h.value.proceedExport());
    await h.unmount();
    expect(exports).toBe(1);
    expect(second.closed).toBe(false);
  });

  test("late success and failure cannot update a new note's in-flight check", async () => {
    const h = await mount();
    h.setDocument(doc("edgeever-resource://resource/old"));
    const first = await h.check();
    const second = await h.check();
    await h.render("instance-a:note-b");
    h.setDocument(doc("edgeever-resource://resource/new"));
    const latest = await h.check();
    await act(async () => {
      h.requests[0].resolve(inspection(h.requests[0].references));
      h.requests[1].reject(new Error("old instance unavailable"));
      await Promise.all([first.pending, second.pending]);
    });
    expect(h.value.open).toBe(true);
    expect(h.value.checking).toBe(true);
    expect(h.value.error).toBe(false);
    expect(h.value.report).toBeNull();
    await act(async () => {
      h.requests[2].resolve(inspection(h.requests[2].references));
      await latest.pending;
    });
    expect(h.value.checking).toBe(false);
    expect(h.value.report.inspection.results).toEqual([{ kind: "resource", id: "new", status: "verified" }]);
  });

  test("a superseded check in the same note cannot overwrite the latest report", async () => {
    const h = await mount();
    h.setDocument(doc("edgeever-resource://resource/local"));
    const first = await h.check();
    const second = await h.check();
    await act(async () => {
      h.requests[1].resolve(inspection(h.requests[1].references, "missing"));
      await second.pending;
      h.requests[0].resolve(inspection(h.requests[0].references));
      await first.pending;
    });
    expect(h.value.report.inspection.results[0].status).toBe("missing");
  });

  test("closing an inspection prevents its late result and remaining batches", async () => {
    const h = await mount();
    h.setDocument({ type: "doc", content: Array.from({ length: 300 }, (_, id) => doc(`edgeever-resource://resource/r_${id}`).content[0]) });
    const { pending } = await h.check();
    expect(h.requests[0].references).toHaveLength(256);
    await act(async () => h.value.close());
    await act(async () => {
      h.requests[0].resolve(inspection(h.requests[0].references));
      await pending;
    });
    expect(h.requests).toHaveLength(1);
    expect(h.value.open).toBe(false);
    expect(h.value.checking).toBe(false);
    expect(h.value.report).toBeNull();
  });

  test("content edits during inspection invalidate the report and allow a fresh retry", async () => {
    const h = await mount();
    h.setDocument(doc("edgeever-resource://resource/old"));
    const { pending } = await h.check();
    h.setDocument(doc("edgeever-resource://resource/new"));
    await act(async () => {
      h.requests[0].resolve(inspection(h.requests[0].references));
      await pending;
    });
    expect(h.value.error).toBe(true);
    expect(h.value.checking).toBe(false);
    expect(h.value.report).toBeNull();
    const retry = await h.check();
    expect(h.value.error).toBe(false);
    await act(async () => {
      h.requests[1].resolve(inspection(h.requests[1].references));
      await retry.pending;
    });
    expect(h.value.report.references.local).toEqual([{ kind: "resource", id: "new" }]);
  });

  test("starting export confirmation invalidates an older inspection", async () => {
    const h = await mount();
    h.setDocument(doc("edgeever-staged://staged_image"));
    const { pending } = await h.check();
    await h.confirm(() => {});
    await act(async () => {
      h.requests[0].reject(new Error("late failure"));
      await pending;
    });
    expect(h.value.open).toBe(false);
    expect(h.value.checking).toBe(false);
    expect(h.value.error).toBe(false);
    expect(h.value.report).toBeNull();
    expect(h.value.exportConfirmation).not.toBeNull();
  });

  test("Markdown exports warn about local images and attachments while rendered exports retain their own guard", async () => {
    const h = await mount();
    let exports = 0;
    for (const src of ["edgeever-resource://resource/cached", "/api/v1/resources/cached/blob", "edgeever-staged://staged_image"]) {
      h.setDocument(doc(src));
      expect(await h.confirm(() => exports++, undefined, "markdown")).toBe(true);
      expect(h.value.exportConfirmation.format).toBe("markdown");
      await act(async () => h.value.cancelExport());
    }
    h.setDocument({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "attachment", marks: [{ type: "link", attrs: { href: "edgeever-resource://resource/attachment" } }] }] }] });
    expect(await h.confirm(() => exports++, undefined, "markdown")).toBe(true);
    await act(async () => h.value.proceedExport());
    expect(exports).toBe(1);
    h.setDocument(doc("data:image/png;base64,YQ=="));
    expect(await h.confirm(() => exports++, undefined, "markdown")).toBe(false);
  });

  test("web exports and self-contained or local-only rendered desktop notes bypass confirmation", async () => {
    const h = await mount({ desktop: false });
    expect(await h.confirm(() => {})).toBe(false);
    window.edgeeverDesktop = { inspectResources() { throw new Error("export must not inspect or fetch"); } };
    for (const src of ["data:image/png;base64,YQ==", "edgeever-resource://resource/cached", "/api/v1/resources/cached/blob"]) {
      h.setDocument(doc(src));
      expect(await h.confirm(() => {})).toBe(false);
    }
    for (const src of ["https://images.example/image.png", "blob:unavailable", "edgeever-staged://staged_image"]) {
      h.setDocument(doc(src));
      expect(await h.confirm(() => {})).toBe(true);
      await act(async () => h.value.cancelExport());
    }
  });
});
