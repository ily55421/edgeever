import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { docToMarkdown, markdownToDoc, normalizeImageGalleries } from "@edgeever/shared";
import { parseTagsText } from "../../lib/utils.ts";
import { getWritableEditorMemoFields } from "./editor-draft-state.ts";
import { isEditorReady } from "./editor-pane-helpers.ts";
import {
  analyzeMarkdownModeContent,
  createMarkdownModeSnapshot,
  resolveMarkdownModeContent,
} from "./editor-mode-content.ts";

// Callback-level regression, not a mounted React/Tiptap test. Execute the actual
// EditorPane functions, preserving one render's closures while only refs change.
// AST extraction fails closed if their declarations or mutation options move.
const source = ts.createSourceFile(
  "EditorPane.tsx",
  readFileSync(new URL("../EditorPane.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
function declaration(name) {
  const matches = [];
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (matches.length !== 1) throw new Error(`Expected one EditorPane declaration: ${name}`);
  return matches[0].initializer;
}
function callback(name) {
  const node = declaration(name);
  if (!ts.isCallExpression(node) || node.expression.getText(source) !== "useCallback" || !ts.isArrowFunction(node.arguments[0])) {
    throw new Error(`Expected useCallback arrow: ${name}`);
  }
  return node.arguments[0].getText(source);
}
const mutation = declaration("saveMutation");
if (!ts.isCallExpression(mutation) || mutation.expression.getText(source) !== "useMutation" || !ts.isObjectLiteralExpression(mutation.arguments[0])) {
  throw new Error("Expected saveMutation useMutation options");
}
function mutationCallback(name) {
  const matches = mutation.arguments[0].properties.filter((node) => ts.isPropertyAssignment(node) && node.name.getText(source) === name);
  if (matches.length !== 1 || !ts.isArrowFunction(matches[0].initializer)) throw new Error(`Expected mutation callback: ${name}`);
  return matches[0].initializer.getText(source);
}
const callbackCode = ts.transpileModule(`
  const getCurrentContentJson = ${callback("getCurrentContentJson")};
  const currentSnapshot = ${callback("currentSnapshot")};
  const persistCurrentDraft = ${callback("persistCurrentDraft")};
  const mutationFn = ${mutationCallback("mutationFn")};
  const onSuccess = ${mutationCallback("onSuccess")};
  return { getCurrentContentJson, currentSnapshot, persistCurrentDraft, mutationFn, onSuccess };
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
const initialSource = "Original note";
const pastedSource = "Original note\n\nPasted **new content**\n\n![localized image](edgeever-resource://resource/res-local)\n\n![failed image](https://example.com/failed.png)";

function harness(mode = "markdown", contentJson = markdownToDoc(initialSource)) {
  const markdown = docToMarkdown(contentJson);
  const memo = { id: "memo-1", revision: 1, contentHash: "hash-1", contentJson, contentMarkdown: markdown, isDeleted: false };
  const fields = { memoId: memo.id, title: "Original title", tagsText: "original" };
  const refs = {
    memo: { current: memo },
    fields: { current: fields },
    source: { current: markdown },
    plainText: { current: markdown },
    rich: { current: contentJson },
    surface: { current: { markdown: mode === "markdown", plainText: false } },
    snapshot: { current: createMarkdownModeSnapshot(memo.id, contentJson, markdown) },
    session: { current: { id: "edit-1", memoId: memo.id, baseRevision: 1, baseContentHash: "hash-1" } },
    hydrated: { current: memo.id },
    hydrating: { current: false },
  };
  const editor = { isDestroyed: false, extensionManager: {}, getJSON: () => refs.rich.current };
  const drafts = new Map([[memo.id, { memoId: memo.id, title: fields.title, tagsText: fields.tagsText, contentJson }]]);
  const calls = { puts: [], deletes: [], updates: [], emergency: [], removedEmergency: [], saved: [], safety: [], timers: [] };
  const state = { dirty: true, saveState: "saving", conflict: null, storageError: false, mobileText: markdown, richTableBlocked: false };
  const savedGate = deferred();
  const savedEntered = deferred();
  const bindings = {
    memoRef: refs.memo,
    memoFieldsRef: refs.fields,
    editorRef: { current: editor },
    headingShortcutSurfaceRef: refs.surface,
    markdownModeSnapshotRef: refs.snapshot,
    editSessionRef: refs.session,
    hydratedMemoIdRef: refs.hydrated,
    hydratingRef: refs.hydrating,
    // Frozen render values intentionally remain stale, including for baseline validation.
    useMarkdownSourceEditor: mode === "markdown",
    useMobilePlainTextEditor: false,
    markdownSource: markdown,
    memoFields: fields,
    fieldsMemoId: fields.memoId,
    title: fields.title,
    tagsText: fields.tagsText,
    getMarkdownSource: () => refs.source.current,
    getMobilePlainTextValue: () => refs.plainText.current,
    markdownToDoc,
    docToMarkdown,
    normalizeImageGalleries,
    resolveMarkdownModeContent,
    isEditorReady,
    getWritableEditorMemoFields,
    parseTagsText,
    analyzeMarkdownModeContent: (...args) => {
      calls.safety.push(args);
      return analyzeMarkdownModeContent(...args);
    },
    setHasUnsavedChanges: (value) => { state.dirty = value; },
    setSaveState: (value) => { state.saveState = value; },
    setSaveConflictInfo: (value) => { state.conflict = value; },
    setStorageSaveError: (value) => { state.storageError = value; },
    setMobilePlainText: (value) => { state.mobileText = value; },
    setRichTableEditBlocked: (value) => { state.richTableBlocked = value; },
    persistEmergencyDraft: (draft) => { calls.emergency.push(structuredClone(draft)); },
    removeEmergencyDraft: (id) => { calls.removedEmergency.push(id); },
    localDb: { drafts: {
      put: async (draft) => {
        calls.puts.push(structuredClone(draft));
        drafts.set(draft.memoId, structuredClone(draft));
      },
      delete: async (id) => { calls.deletes.push(id); drafts.delete(id); },
    } },
    repository: { updateMemo: async (currentMemo, payload) => {
      calls.updates.push(structuredClone(payload));
      return { memo: { ...currentMemo, ...payload, revision: 2, contentHash: "hash-2" } };
    } },
    onSaved: (saved) => {
      calls.saved.push(saved);
      savedEntered.resolve();
      return savedGate.promise;
    },
    window: { setTimeout: (run, delay) => { calls.timers.push({ run, delay }); } },
  };
  const callbacks = new Function(...Object.keys(bindings), callbackCode)(...Object.values(bindings));
  return {
    refs, drafts, calls, state, callbacks,
    async startSave(queued = true) {
      const result = { ...await callbacks.mutationFn(), queued };
      const completion = callbacks.onSuccess(result);
      await savedEntered.promise; // The old callback is now suspended at await onSaved.
      return { result, completion };
    },
    async finish(completion) {
      savedGate.resolve();
      await completion;
    },
  };
}
function expectPreserved(h, expectedDoc, expectedFields = h.refs.fields.current) {
  expect(h.calls.deletes).toEqual([]);
  expect(h.state.dirty).toBe(true);
  expect(h.state.saveState).toBe("idle");
  expect(h.calls.puts).toHaveLength(1);
  expect(h.drafts.get("memo-1")).toMatchObject({ ...expectedFields, contentJson: expectedDoc });
}

describe("EditorPane save snapshot across await onSaved", () => {
  for (const queued of [true, false]) {
    test(`unchanged successful save clears dirty and draft (queued=${queued})`, async () => {
      const h = harness();
      const { result, completion } = await h.startSave(queued);
      expect(h.state.dirty).toBe(true);
      expect(h.drafts.has("memo-1")).toBe(true);
      await h.finish(completion);
      expect(h.calls.saved).toEqual([result.memo]);
      expect(h.refs.session.current).toMatchObject({ baseRevision: 2, baseContentHash: "hash-2" });
      expect(h.state.dirty).toBe(false);
      expect(h.state.saveState).toBe(queued ? "queued" : "saved");
      expect(h.calls.deletes).toEqual(["memo-1"]);
      expect(h.drafts.has("memo-1")).toBe(false);
      expect(h.calls.puts).toEqual([]);
      expect(h.calls.timers.map(({ delay }) => delay)).toEqual(queued ? [] : [1400]);
    });
  }

  test("source paste during onSaved preserves dirty and the new draft", async () => {
    const h = harness("markdown", markdownToDoc(""));
    const { completion } = await h.startSave();
    const newerDoc = markdownToDoc(pastedSource);
    h.refs.source.current = pastedSource;
    // A paste may already have persisted its draft before the older save resumes.
    h.drafts.set("memo-1", { ...h.refs.fields.current, contentJson: newerDoc });
    await h.finish(completion);
    expectPreserved(h, newerDoc);
    await h.callbacks.mutationFn();
    expect(h.calls.updates).toHaveLength(2);
    const payload = h.calls.updates[1];
    expect(payload.contentMarkdown).toBe(pastedSource);
    const imageSources = (node) => [
      ...(node.type === "image" ? [node.attrs.src] : []),
      ...(node.content?.flatMap(imageSources) ?? []),
    ];
    expect(imageSources(payload.contentJson)).toEqual([
      "edgeever-resource://resource/res-local",
      "https://example.com/failed.png",
    ]);
  });

  for (const nextMode of ["markdown", "rich", "plainText"]) {
    test(`old callback follows the live surface after switching to ${nextMode}`, async () => {
      const h = harness(nextMode === "rich" ? "markdown" : "rich");
      const { completion } = await h.startSave();
      h.refs.surface.current = { markdown: nextMode === "markdown", plainText: nextMode === "plainText" };
      if (nextMode === "rich") h.refs.rich.current = markdownToDoc(pastedSource);
      else if (nextMode === "plainText") h.refs.plainText.current = pastedSource;
      else h.refs.source.current = pastedSource;
      // The inactive rich/source buffer still holds the submitted content.
      await h.finish(completion);
      expectPreserved(h, markdownToDoc(pastedSource));
    });
  }

  for (const [field, value] of [["title", "New title"], ["tagsText", "new, pasted"]]) {
    test(`live ${field} change during onSaved preserves dirty and latest fields`, async () => {
      const h = harness();
      const { completion } = await h.startSave();
      h.refs.fields.current = { ...h.refs.fields.current, [field]: value };
      await h.finish(completion);
      expectPreserved(h, markdownToDoc(initialSource));
    });
  }

  test("switching note identity during onSaved leaves the active note and its draft untouched", async () => {
    const h = harness();
    const { result, completion } = await h.startSave();
    h.refs.memo.current = { ...h.refs.memo.current, id: "memo-2" };
    h.refs.fields.current = { ...h.refs.fields.current, memoId: "memo-2" };
    h.refs.hydrated.current = "memo-2";
    h.refs.session.current = { id: "edit-2", memoId: "memo-2", baseRevision: 9 };
    const activeDraft = { ...h.refs.fields.current, contentJson: h.refs.rich.current };
    h.drafts.set("memo-2", activeDraft);
    Object.assign(h.state, { saveState: "error", storageError: true, conflict: { memoId: "memo-2" } });
    const activeState = structuredClone(h.state);
    await h.finish(completion);
    expect(JSON.parse(h.callbacks.currentSnapshot()).memoId).toBe("memo-2");
    expect(h.callbacks.currentSnapshot()).not.toBe(result.snapshot);
    expect(h.state).toEqual(activeState);
    expect(h.refs.memo.current.id).toBe("memo-2");
    expect(h.refs.session.current).toEqual({ id: "edit-2", memoId: "memo-2", baseRevision: 9 });
    expect(h.drafts.get("memo-2")).toEqual(activeDraft);
    expect(h.calls.deletes).toEqual([]);
    expect(h.calls.puts).toEqual([]);
  });

  test("mutation safety check, payload and snapshot all use latest source and fields", async () => {
    const h = harness("rich");
    h.refs.surface.current = { markdown: true, plainText: false };
    h.refs.source.current = pastedSource;
    h.refs.fields.current = { ...h.refs.fields.current, title: "Latest title", tagsText: "one, two" };
    const result = await h.callbacks.mutationFn();
    expect(h.calls.safety).toHaveLength(1);
    expect(h.calls.safety[0][2]).toBe(pastedSource);
    expect(h.calls.updates).toHaveLength(1);
    const payload = h.calls.updates[0];
    expect(payload).toMatchObject({ title: "Latest title", tags: ["one", "two"], contentMarkdown: pastedSource, contentJson: markdownToDoc(pastedSource) });
    expect(JSON.parse(result.snapshot)).toEqual({ ...h.refs.fields.current, contentJson: payload.contentJson });
    expect(h.calls.emergency[0]).toMatchObject({ title: "Latest title", tagsText: "one, two", contentJson: payload.contentJson });
  });

  test("mutation rejects fields belonging to another note instead of using captured fields", async () => {
    const h = harness();
    h.refs.fields.current = { ...h.refs.fields.current, memoId: "memo-2" };
    await expect(h.callbacks.mutationFn()).rejects.toThrow("No memo selected");
    expect(h.calls.updates).toEqual([]);
    expect(h.calls.emergency).toEqual([]);
  });
});
