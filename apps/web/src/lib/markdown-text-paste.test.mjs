import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { Slice } from "@tiptap/pm/model";
import { history } from "@tiptap/pm/history";
import { createEdgeEverDocumentExtensions } from "@edgeever/shared";
import { createEdgeEverMathematics } from "@edgeever/shared/mathematics";
import { ensureTestWindowDom } from "./restore-test-global.mjs";
import { isBlockMarkdownText, pasteBlockMarkdown } from "./markdown-text-paste.ts";
import { pasteOfflineImages } from "./offline-image-paste.ts";

const createEditor = (content = { type: "doc", content: [{ type: "paragraph" }] }) => {
  ensureTestWindowDom();
  const editor = new Editor({
    extensions: createEdgeEverDocumentExtensions({ mathematics: createEdgeEverMathematics() }),
    content,
  });
  // State-only editors have no mounted view; import liveness and history are explicit.
  Object.defineProperty(editor, "isDestroyed", { value: false, writable: true });
  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => { editor.isDestroyed = true; destroy(); };
  editor.registerPlugin(history());
  return editor;
};

const clipboard = (entries) => ({
  types: Object.keys(entries),
  getData: (type) => entries[type] ?? "",
});

// The unmounted Tiptap view throws on fields it does not have, such as
// `input`, so tests pass the state, dispatch and Shift state ProseMirror keeps.
const viewOf = (editor, shiftKey = false, lastKeyCode = 86) => ({
  get state() { return editor.state; },
  dispatch: (transaction) => editor.view.dispatch(transaction),
  input: { shiftKey, lastKeyCode },
});
const paste = (editor, entries, shiftKey, lastKeyCode) =>
  pasteBlockMarkdown(viewOf(editor, shiftKey, lastKeyCode), clipboard(entries));

const imageNodes = editor => {
  const images = [];
  editor.state.doc.descendants(node => { if (node.type.name === "image") images.push(node.toJSON()); });
  return images;
};
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(resolve => setImmediate(resolve));

// Preserve the user's qData prose and captions. The original image URLs were
// unavailable; these two distinct HTTPS fixtures are replacements, not original assets.
const QDATA_URLS = [
  "https://fixtures.example.test/qdata/authorization-form.png",
  "https://fixtures.example.test/qdata/authorization-records.png",
];
const QDATA_CAPTIONS = [
  "qData 主数据平台开源版 v1.0.2 发布：聚焦功能细节，完善数据展示与服务授权体验-图4",
  "qData 主数据平台开源版 v1.0.2 发布：聚焦功能细节，完善数据展示与服务授权体验-图5",
];
const QDATA_MARKDOWN = `## **04 数据分发与授权管理：完善数据服务授权关联**

此前，新增服务授权时，「数据服务」下拉选项采用固定数据，未与平台实际创建的数据服务建立关联；数据服务详情页也存在授权记录列表为空的问题。

v1.0.2 对这两个问题进行了修复：

- **新增授权时：** 可以从下拉列表中选择平台实际创建的数据服务，并配置授权主体、数据范围、字段权限及授权有效期。

![${QDATA_CAPTIONS[0]}](${QDATA_URLS[0]})

- **查看授权记录时：** 完成授权后，可以在对应数据服务的「授权记录」页签中查看目标系统、授权范围、授权人、授权时间及到期时间等信息。

![${QDATA_CAPTIONS[1]}](${QDATA_URLS[1]})

至此，服务授权与实际数据服务之间的关联及授权记录展示得到完善，方便用户查看和核对授权情况。
`;

// Excerpt of the sample attached to issue #660.
const ISSUE_SAMPLE = `# 一级标题

## 2. 行内格式

普通文字中包含 **粗体**、*斜体*、~~删除线~~ 和 \`行内代码\`。

- 第一项
- 第二项，包含 **粗体**
  - 第二层第一项

1. 打开笔记。
2. 粘贴 Markdown 文本。

> 引用

\`\`\`js
const count = 1;
\`\`\`

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |
`;

describe("block Markdown detection", () => {
  test("recognises headings, lists, quotes, fences, tables and rules across lines", () => {
    for (const text of [
      "# Title",
      "intro\n- item",
      "1. one\n2. two",
      "> quote\nmore",
      "```\ncode\n```",
      "| a | b |\n| --- | --- |",
      "above\n---\nbelow",
      "Name | Value\n--- | ---\na | b",
      "Name | Value\n:--- | ---:",
    ]) {
      expect(isBlockMarkdownText(text)).toBe(true);
    }
  });

  test("leaves ordinary text and single inline lines to the existing paste path", () => {
    for (const text of ["", "plain sentence", "first line\nsecond line", "**bold** only", "#hashtag\nnext", "- single item",
      "use a | b to pipe\nthen read the output", "A | B\nnot a delimiter"]) {
      expect(isBlockMarkdownText(text)).toBe(false);
    }
  });
});

describe("pasting plain-text Markdown in rich text", () => {
  test("renders the issue sample as structured content", () => {
    const editor = createEditor();
    expect(paste(editor, { "text/plain": ISSUE_SAMPLE })).toBe(true);
    const types = editor.getJSON().content.map((node) => node.type);
    expect(types[0]).toBe("heading");
    expect(types).toEqual(expect.arrayContaining(["heading", "bulletList", "orderedList", "blockquote", "codeBlock", "table"]));
    const paragraph = editor.getJSON().content.find((node) => node.type === "paragraph" && node.content);
    const marks = paragraph.content.flatMap((child) => child.marks?.map((mark) => mark.type) ?? []);
    expect(marks).toEqual(expect.arrayContaining(["bold", "italic", "strike", "code"]));
    expect(editor.getText()).not.toContain("## ");
    editor.destroy();
  });

  test("inserts at the cursor without replacing the surrounding note", () => {
    const editor = createEditor({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "Before" }] },
      { type: "paragraph", content: [{ type: "text", text: "After" }] },
    ] });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7)));
    expect(paste(editor, { "text/plain": "## Pasted\n- item" })).toBe(true);
    const json = editor.getJSON().content;
    expect(json[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "Before" }] });
    expect(json.map((node) => node.type)).toEqual(["paragraph", "heading", "bulletList", "paragraph"]);
    expect(json.at(-1)).toEqual({ type: "paragraph", content: [{ type: "text", text: "After" }] });
    editor.destroy();
  });

  test("joins leading and trailing paragraphs with the text around the cursor", () => {
    const editor = createEditor({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Ab" }] }] });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
    expect(paste(editor, { "text/plain": "one\n- item\n\ntwo" })).toBe(true);
    expect(editor.getJSON().content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "Aone" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item" }] }] }] },
      { type: "paragraph", content: [{ type: "text", text: "twob" }] },
    ]);
    editor.destroy();
  });

  test("keeps rich HTML, code from VS Code and pastes inside code blocks on the default path", () => {
    const editor = createEditor();
    expect(paste(editor, { "text/plain": "# Title\n- item", "text/html": "<h1>Title</h1>" })).toBe(false);
    expect(paste(editor, {
      "text/plain": "/**\n * Adds numbers.\n */",
      "text/html": "<div>…</div>",
      "vscode-editor-data": JSON.stringify({ mode: "typescript" }),
    })).toBe(false);
    expect(paste(editor, { "text/plain": "plain\ntext" })).toBe(false);

    const code = createEditor({ type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "x" }] }] });
    code.view.dispatch(code.state.tr.setSelection(TextSelection.create(code.state.doc, 2)));
    expect(paste(code, { "text/plain": "# Title\n- item" })).toBe(false);
    editor.destroy();
    code.destroy();
  });

  test("converts Markdown copied from VS Code", () => {
    const editor = createEditor();
    expect(paste(editor, {
      "text/plain": "# Notes\n- one\n- two",
      "text/html": "<div style=\"font-family: Menlo\">…</div>",
      "vscode-editor-data": JSON.stringify({ mode: "markdown" }),
    })).toBe(true);
    expect(editor.getJSON().content.map((node) => node.type)).toEqual(["heading", "bulletList"]);
    editor.destroy();
  });

  test("keeps escaped Markdown literal instead of running paste rules again", () => {
    const editor = createEditor();
    expect(paste(editor, { "text/plain": "# Title\n\n\\*not italic\\*\n\n\\`not code\\`" })).toBe(true);
    const json = editor.getJSON().content;
    expect(json.map((node) => node.type)).toEqual(["heading", "paragraph", "paragraph"]);
    expect(json[1]).toEqual({ type: "paragraph", content: [{ type: "text", text: "*not italic*" }] });
    expect(json[2]).toEqual({ type: "paragraph", content: [{ type: "text", text: "`not code`" }] });
    editor.destroy();
  });

  test("leaves paste as plain text to the default path", () => {
    const editor = createEditor();
    expect(paste(editor, { "text/plain": "# title\n- item" }, true)).toBe(false);
    expect(paste(editor, {
      "text/plain": "# title\n- item",
      "text/html": "<div>…</div>",
      "vscode-editor-data": JSON.stringify({ mode: "markdown" }),
    }, true)).toBe(false);
    expect(paste(editor, { "text/plain": "# title\n- item" })).toBe(true);
    editor.destroy();
  });

  test("renders a table written without outer pipes", () => {
    const editor = createEditor();
    expect(paste(editor, { "text/plain": "Name | Value\n--- | ---\na | b" })).toBe(true);
    expect(editor.getJSON().content.map((node) => node.type)).toContain("table");
    editor.destroy();
  });

  test("converts Shift+Insert pastes for plain text and VS Code Markdown", () => {
    for (const entries of [
      { "text/plain": "# title\n- item" },
      {
        "text/plain": "# title\n- item",
        "text/html": "<div># title</div>",
        "vscode-editor-data": JSON.stringify({ mode: "markdown" }),
      },
    ]) {
      const editor = createEditor();
      try {
        expect(paste(editor, entries, true, 45)).toBe(true);
        expect(editor.getJSON().content.map((node) => node.type)).toEqual(["heading", "bulletList"]);
        expect(editor.getText()).not.toContain("# title");
      } finally {
        editor.destroy();
      }
    }
  });
});

describe("parsed Markdown slice callback", () => {
  test("offers the parsed slice before insertion and lets the callback handle it", () => {
    const editor = createEditor();
    const original = editor.getJSON();
    let received;
    let calls = 0;
    let dispatched = 0;
    const view = viewOf(editor);
    try {
      expect(pasteBlockMarkdown({ ...view, dispatch() { dispatched++; } }, clipboard({
        "text/plain": `![First caption](${QDATA_URLS[0]})`,
      }), slice => {
        calls++;
        received = slice;
        expect(editor.getJSON()).toEqual(original);
        return true;
      })).toBe(true);
      expect(calls).toBe(1);
      expect(received).toBeInstanceOf(Slice);
      expect(received.content.firstChild.type.name).toBe("image");
      expect(received.content.firstChild.attrs).toMatchObject({ src: QDATA_URLS[0], alt: "First caption" });
      expect(dispatched).toBe(0);
      expect(editor.getJSON()).toEqual(original);
    } finally { editor.destroy(); }
  });

  test("inserts exactly once when the callback declines the parsed slice", () => {
    const editor = createEditor();
    const changes = [];
    let calls = 0;
    editor.on("transaction", ({ transaction }) => { if (transaction.docChanged) changes.push(transaction); });
    try {
      expect(pasteBlockMarkdown(viewOf(editor), clipboard({ "text/plain": "## Heading\n\n\\*literal stars\\*" }), slice => {
        calls++;
        expect(slice).toBeInstanceOf(Slice);
        expect(editor.state.doc.textContent).toBe("");
        return false;
      })).toBe(true);
      expect(calls).toBe(1);
      expect(changes).toHaveLength(1);
      expect(changes[0].getMeta("paste")).toBe(true);
      expect(changes[0].getMeta("uiEvent")).toBeUndefined();
      expect(editor.getJSON().content).toEqual([
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Heading" }] },
        { type: "paragraph", content: [{ type: "text", text: "*literal stars*" }] },
      ]);
    } finally { editor.destroy(); }
  });

  for (const count of [1, 2]) {
    test(`recognises ${count} standalone Markdown image(s) without headings or lists`, () => {
      const editor = createEditor();
      const markdown = QDATA_URLS.slice(0, count).map((url, index) => `![Caption ${index + 1}](${url} "Title ${index + 1}")`).join("\n\n");
      try {
        expect(isBlockMarkdownText(markdown)).toBe(false);
        expect(paste(editor, { "text/plain": markdown })).toBe(true);
        expect(imageNodes(editor)).toMatchObject(QDATA_URLS.slice(0, count).map((src, index) => ({
          attrs: { src, alt: `Caption ${index + 1}`, title: `Title ${index + 1}` },
        })));
        expect(editor.state.doc.textContent).toBe("");
        expect(editor.getJSON().content.map(node => node.type)).toEqual([count === 1 ? "image" : "edgeeverImageGallery"]);
      } finally { editor.destroy(); }
    });
  }

  test("does not offer ordinary text, escaped image syntax, inline code or code-block paste targets", () => {
    let calls = 0;
    const onParsed = () => { calls++; return true; };
    for (const text of [
      "Ordinary text",
      `\\![Example](${QDATA_URLS[0]})`,
      `\`![Example](${QDATA_URLS[0]})\``,
      `    ![Example](${QDATA_URLS[0]})`,
    ]) {
      const editor = createEditor();
      const original = editor.getJSON();
      try {
        expect(pasteBlockMarkdown(viewOf(editor), clipboard({ "text/plain": text }), onParsed)).toBe(false);
        expect(editor.getJSON()).toEqual(original);
      } finally { editor.destroy(); }
    }
    const editor = createEditor({ type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "example" }] }] });
    try {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
      expect(pasteBlockMarkdown(viewOf(editor), clipboard({ "text/plain": `![Example](${QDATA_URLS[0]})` }), onParsed)).toBe(false);
      expect(calls).toBe(0);
      expect(imageNodes(editor)).toEqual([]);
    } finally { editor.destroy(); }
  });

  test("keeps fenced Markdown image examples as code without starting image imports", () => {
    const editor = createEditor();
    const requests = [];
    const example = `![Example](${QDATA_URLS[0]})`;
    let calls = 0;
    const options = {
      download: async urls => { requests.push(urls); return []; },
      upload: async () => { throw new Error("Code examples must not upload"); },
      isCurrent: () => true,
      onState() {},
      onImported() {},
    };
    try {
      expect(pasteBlockMarkdown(viewOf(editor), clipboard({ "text/plain": `\`\`\`markdown\n${example}\n\`\`\`` }), slice => {
        calls++;
        return pasteOfflineImages(editor, { preventDefault() {} }, slice, options, true);
      })).toBe(true);
      expect(calls).toBe(1);
      expect(requests).toEqual([]);
      expect(imageNodes(editor)).toEqual([]);
      expect(editor.getJSON().content).toMatchObject([
        { type: "codeBlock", attrs: { language: "markdown" }, content: [{ type: "text", text: example }] },
      ]);
    } finally { editor.destroy(); }
  });

  test("localizes an image beside escaped prose through the callback without reparsing literal marks", async () => {
    const editor = createEditor();
    const changes = [];
    let imported = 0;
    editor.on("transaction", ({ transaction }) => { if (transaction.docChanged) changes.push(transaction); });
    try {
      expect(pasteBlockMarkdown(viewOf(editor), clipboard({
        "text/plain": "\\*not italic\\* and \\`not code\\`\n\n![Caption](" + QDATA_URLS[0] + ")",
      }), slice => pasteOfflineImages(editor, { preventDefault() {} }, slice, {
        download: async () => [{ url: QDATA_URLS[0], bytes: new Uint8Array([1]), mimeType: "image/png", filename: "literal.png" }],
        upload: async () => ({ url: "edgeever-resource://resource/literal-image" }),
        isCurrent: () => true,
        onState() {},
        onImported() { imported++; },
      }, true))).toBe(true);
      await settle();
      expect(imported).toBe(1);
      expect(changes[0].getMeta("uiEvent")).toBeUndefined();
      expect(editor.getJSON().content[0]).toEqual({
        type: "paragraph", content: [{ type: "text", text: "*not italic* and `not code`" }],
      });
      expect(imageNodes(editor)).toMatchObject([{ attrs: { src: "edgeever-resource://resource/literal-image", alt: "Caption" } }]);
    } finally { editor.destroy(); }
  });

  test("imports the qData article via callback, persists both localized images and reopens with one paste undo/redo", async () => {
    const editor = createEditor({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "Existing introduction" }] },
      { type: "paragraph", content: [{ type: "text", text: "Existing closing paragraph" }] },
    ] });
    const original = editor.getJSON();
    const downloading = deferred();
    const requested = [];
    const uploaded = [];
    const saved = [];
    const changes = [];
    const states = [];
    const order = [];
    const localUrls = ["edgeever-resource://resource/qdata-form", "edgeever-resource://resource/qdata-records"];
    const event = { prevented: 0, preventDefault() { this.prevented++; } };
    let calls = 0;
    let reopened;
    editor.on("transaction", ({ transaction }) => { if (transaction.docChanged) changes.push(transaction); });
    try {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, editor.state.doc.firstChild.nodeSize - 1)));
      expect(pasteBlockMarkdown(viewOf(editor), clipboard({ "text/plain": QDATA_MARKDOWN }), slice => {
        calls++;
        return pasteOfflineImages(editor, event, slice, {
          download: urls => { requested.push(urls); return downloading.promise; },
          upload: async file => {
            uploaded.push({ name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())] });
            return { url: file.name === "qdata-form.png" ? localUrls[0] : localUrls[1] };
          },
          isCurrent: () => true,
          begin: async () => { order.push("pause"); return () => order.push("resume"); },
          persist: async () => { saved.push(editor.getJSON()); order.push("persist"); },
          onState: state => states.push(state),
          onImported: () => order.push("imported"),
        }, true);
      })).toBe(true);
      expect(calls).toBe(1);
      expect(event.prevented).toBe(1);
      expect(requested).toEqual([QDATA_URLS]);
      expect(changes).toHaveLength(1);
      expect(changes[0].getMeta("uiEvent")).toBeUndefined();
      expect(imageNodes(editor)).toMatchObject(QDATA_URLS.map((src, index) => ({ attrs: { src, alt: QDATA_CAPTIONS[index] } })));
      expect(saved).toEqual([]);
      expect(editor.getJSON().content[0]).toEqual(original.content[0]);
      expect(editor.getJSON().content.at(-1)).toEqual(original.content[1]);
      const articleText = editor.state.doc.textContent;
      for (const text of [
        "04 数据分发与授权管理：完善数据服务授权关联",
        "此前，新增服务授权时，「数据服务」下拉选项采用固定数据，未与平台实际创建的数据服务建立关联；数据服务详情页也存在授权记录列表为空的问题。",
        "v1.0.2 对这两个问题进行了修复：",
        "新增授权时： 可以从下拉列表中选择平台实际创建的数据服务，并配置授权主体、数据范围、字段权限及授权有效期。",
        "查看授权记录时： 完成授权后，可以在对应数据服务的「授权记录」页签中查看目标系统、授权范围、授权人、授权时间及到期时间等信息。",
        "至此，服务授权与实际数据服务之间的关联及授权记录展示得到完善，方便用户查看和核对授权情况。",
      ]) expect(articleText).toContain(text);
      expect(editor.getJSON().content.find(node => node.type === "heading")).toMatchObject({
        attrs: { level: 2 },
        content: [{ type: "text", text: "04 数据分发与授权管理：完善数据服务授权关联", marks: [{ type: "bold" }] }],
      });
      expect(editor.getJSON().content.filter(node => node.type === "bulletList")).toHaveLength(2);

      const expected = structuredClone(editor.getJSON());
      const localizeExpected = node => {
        if (node.type === "image") node.attrs.src = localUrls[QDATA_URLS.indexOf(node.attrs.src)];
        node.content?.forEach(localizeExpected);
      };
      localizeExpected(expected);
      downloading.resolve([
        { url: QDATA_URLS[1], bytes: new Uint8Array([5, 6]), mimeType: "image/png", filename: "qdata-records.png" },
        { url: QDATA_URLS[0], bytes: new Uint8Array([3, 4]), mimeType: "image/png", filename: "qdata-form.png" },
      ]);
      await settle();
      expect(uploaded).toEqual([
        { name: "qdata-records.png", type: "image/png", bytes: [5, 6] },
        { name: "qdata-form.png", type: "image/png", bytes: [3, 4] },
      ]);
      expect(editor.getJSON()).toEqual(expected);
      expect(editor.state.doc.textContent).toBe(articleText);
      expect(saved).toEqual([expected]);
      expect(order).toEqual(["pause", "persist", "resume", "imported"]);
      expect(states).toEqual(["uploading", "idle"]);
      expect(changes).toHaveLength(2);
      expect(changes[1].steps).toHaveLength(2);
      expect(changes[1].getMeta("addToHistory")).toBe(false);

      reopened = createEditor(saved[0]);
      expect(reopened.getJSON()).toEqual(expected);
      expect(imageNodes(reopened)).toMatchObject(localUrls.map((src, index) => ({ attrs: { src, alt: QDATA_CAPTIONS[index] } })));
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getJSON()).toEqual(original);
      expect(editor.commands.undo()).toBe(false);
      expect(editor.commands.redo()).toBe(true);
      expect(editor.getJSON()).toEqual(expected);
      expect(editor.commands.redo()).toBe(false);
      expect(saved).toHaveLength(1);
      expect(uploaded).toHaveLength(2);
    } finally { reopened?.destroy(); editor.destroy(); }
  });
});
