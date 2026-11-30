import assert from "node:assert/strict";
import { mock } from "bun:test";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { markdownToDoc, resolveNoteProse } from "@edgeever/shared";
import { ThemeProvider } from "../ThemeProvider.tsx";
import { useResourceIntegrity } from "./useResourceIntegrity.ts";

// Isolate output boundaries and Vite-only CSS in this subprocess. React, both
// hooks, providers and editor content resolution execute their real lifecycle.
const downloads = [];
const previews = [];
mock.module("@/lib/note-html-export-assets", () => ({ NOTE_HTML_FULL_STYLES: "" }));
mock.module("@/lib/note-markdown-export", () => ({
  buildSingleNoteMarkdown: markdown => markdown,
  downloadMarkdownFile: (markdown, title) => downloads.push({ format: "markdown", markdown, title }),
}));
mock.module("@/lib/note-html-export", () => ({
  downloadNoteHtmlFile: async payload => {
    downloads.push({ format: "html", ...payload });
    return { images: { total: 1, embedded: 1, failed: 0 } };
  },
  getHtmlImageEmbedNoticeKind: () => "none",
}));
mock.module("@/lib/note-print", () => ({
  serializeNoteDocumentForPrint: (_editor, document) => JSON.stringify(document),
  openNotePrintPreview: (payload, printWindow) => { previews.push({ payload, printWindow }); return true; },
}));
const { useEditorDocumentActions } = await import("./useEditorDocumentActions.ts");

const originalGlobals = new Map(["window", "document", "localStorage", "IS_REACT_ACT_ENVIRONMENT", "edgeeverDesktop"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const originalMarkdown = "original note\n\n![remote](https://images.example/note.png)";
let root;
const restore = async () => {
  if (root) await act(async () => root.unmount());
  root = undefined;
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
};
const mount = async (mode = "rich", desktop = true) => {
  const { window } = parseHTML("<html><body><div id='root'></div></body></html>");
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const values = new Map([["edgeever.theme", "light"]]);
  globalThis.localStorage = window.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  window.edgeeverDesktop = desktop ? { inspectResources() { throw new Error("Export confirmation must not inspect or fetch resources"); } } : undefined;
  window.alert = message => { throw new Error(`Unexpected alert: ${message}`); };
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", resources: { "en-US": { translation: {} } } });
  let markdown = originalMarkdown;
  let document = markdownToDoc(markdown);
  const editor = { extensionManager: {}, isDestroyed: false, getJSON: () => document };
  let integrity;
  let actions;
  let consumed = 0;
  let overrides = {};
  const Harness = ({ identity }) => {
    integrity = useResourceIntegrity({ identity, getDocument: () => document });
    actions = useEditorDocumentActions({
      canShareMemo: false,
      confirmResourceExport: integrity.confirmExport,
      editor,
      effectiveReadOnly: false,
      getMobilePlainTextValue: () => markdown,
      hydratedEditorMemoId: "memo-a",
      markdownSource: markdown,
      memo: { id: "memo-a", updatedAt: "2026-11-30T00:00:00Z" },
      noteProse: resolveNoteProse({}),
      notebookName: "Notebook",
      onDocumentActionConsumed: () => { consumed++; overrides = { ...overrides, documentActionRequest: null }; },
      onSaveAsTemplate: async () => {},
      tagsText: "",
      title: "Note",
      useMarkdownSourceEditor: mode === "markdown",
      useMobilePlainTextEditor: mode === "plain",
      ...overrides,
    });
    return null;
  };
  root = createRoot(window.document.getElementById("root"));
  const render = async (identity = "instance:note-a") => {
    await act(async () => root.render(createElement(StrictMode, null,
      createElement(I18nextProvider, { i18n }, createElement(ThemeProvider, null, createElement(Harness, { identity }))))));
  };
  await render();
  return {
    get integrity() { return integrity; },
    get actions() { return actions; },
    get consumed() { return consumed; },
    render,
    setMarkdown(value) { markdown = value; document = markdownToDoc(markdown); },
    change() { markdown = "edited note\n\n![remote](https://images.example/changed.png)"; document = markdownToDoc(markdown); },
    setOverrides(value) { overrides = value; },
  };
};
const popup = () => ({ closed: false, closes: 0, close() { this.closed = true; this.closes++; } });
let cases = 0;
const runCase = async (name, testCase) => {
  downloads.length = 0;
  previews.length = 0;
  try { await testCase(); cases++; }
  catch (error) { error.message = `${name}: ${error.message}`; throw error; }
  finally { await restore(); }
};

for (const format of ["Markdown", "Html", "Pdf"]) {
  for (const mode of ["rich", "markdown", "plain"]) {
    await runCase(`${format}/${mode} confirmation blocks changed content`, async () => {
      const h = await mount(mode);
      const printWindow = popup();
      await act(async () => h.actions[`handleExport${format}`](format === "Pdf" ? printWindow : undefined));
      assert.ok(h.integrity.exportConfirmation);
      assert.equal(downloads.length + previews.length, 0);
      h.change();
      await h.render();
      await act(async () => h.integrity.proceedExport());
      assert.equal(h.integrity.exportChanged, true);
      assert.equal(downloads.length + previews.length, 0);
      await act(async () => h.integrity.cancelExport());
      assert.equal(printWindow.closed, format === "Pdf");
      assert.equal(printWindow.closes, format === "Pdf" ? 1 : 0);
    });
  }
  await runCase(`${format} continues once with unchanged snapshot`, async () => {
    const h = await mount("markdown");
    const printWindow = popup();
    await act(async () => h.actions[`handleExport${format}`](format === "Pdf" ? printWindow : undefined));
    await h.render();
    const proceed = h.integrity.proceedExport;
    await act(async () => { proceed(); proceed(); });
    assert.equal(h.integrity.exportConfirmation, null);
    assert.equal(downloads.length + previews.length, 1);
    if (format === "Pdf") assert.equal(previews[0].printWindow, printWindow);
    if (format === "Markdown") assert.equal(downloads[0].markdown, originalMarkdown);
    if (format === "Html") assert.equal(downloads[0].bodyHtml, JSON.stringify(markdownToDoc(originalMarkdown)));
    await restore();
    assert.equal(printWindow.closed, false);
  });
}

for (const action of ["cancel", "identity", "unmount"]) {
  await runCase(`PDF ${action} closes preopened window`, async () => {
    const h = await mount();
    const printWindow = popup();
    await act(async () => h.actions.handleExportPdf(printWindow));
    assert.equal(printWindow.closes, 0);
    if (action === "cancel") await act(async () => { h.integrity.cancelExport(); h.integrity.cancelExport(); });
    if (action === "identity") await h.render("other-instance:note-a");
    if (action === "unmount") await restore();
    await restore();
    assert.equal(printWindow.closes, 1);
    assert.equal(previews.length, 0);
  });
}

await runCase("queued PDF action cancellation closes supplied popup", async () => {
  const h = await mount();
  const printWindow = popup();
  h.setOverrides({ documentActionRequest: { id: 1, memoId: "memo-a", action: "export-pdf", printWindow } });
  await h.render();
  assert.equal(h.consumed, 1);
  assert.ok(h.integrity.exportConfirmation);
  await act(async () => h.integrity.cancelExport());
  assert.equal(printWindow.closes, 1);
  assert.equal(previews.length, 0);
});

await runCase("Markdown click events do not bypass confirmation", async () => {
  const h = await mount();
  await act(async () => h.actions.handleExportMarkdown({ type: "click" }));
  assert.ok(h.integrity.exportConfirmation);
  assert.equal(downloads.length, 0);
});

await runCase("ordinary web Markdown export remains immediate", async () => {
  const h = await mount("markdown", false);
  await act(async () => h.actions.handleExportMarkdown());
  assert.equal(h.integrity.exportConfirmation, null);
  assert.equal(downloads.length, 1);
});

for (const markdown of [
  "![localized](edgeever-resource://resource/cached)",
  "![local API](/api/v1/resources/cached/blob)",
  "![staged](edgeever-staged://staged_image)",
  "[attachment](edgeever-resource://resource/attachment)",
]) {
  for (const mode of ["rich", "markdown", "plain"]) {
    await runCase(`Markdown/${mode} local resource warns before preserving links`, async () => {
      const h = await mount(mode);
      h.setMarkdown(markdown);
      await h.render();
      await act(async () => h.actions.handleExportMarkdown());
      assert.equal(h.integrity.exportConfirmation?.format, "markdown");
      assert.equal(downloads.length, 0);
      await act(async () => h.integrity.cancelExport());
      assert.equal(downloads.length, 0);
      await act(async () => h.actions.handleExportMarkdown());
      await act(async () => h.integrity.proceedExport());
      assert.equal(downloads.length, 1);
      assert.equal(downloads[0].markdown, markdown);
    });
  }
}

console.log(`export confirmation lifecycle passed (${cases} cases)`);
