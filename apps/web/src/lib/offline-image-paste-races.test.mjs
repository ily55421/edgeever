import { expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { closeHistory, history } from "@tiptap/pm/history";
import { localizeOfflineImages, pasteOfflineImages } from "./offline-image-paste";

const source = "https://oscimg.oschina.net/picture.png?format=webp";
const local = "edgeever-resource://resource/local-image";
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const downloaded = () => [{ url: source, bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp", filename: "pasted-image.webp" }];
const settle = async () => { await new Promise(done => setImmediate(done)); };
const imageSources = editor => { const sources = []; editor.state.doc.descendants(node => { if (node.type.name === "image") sources.push(node.attrs.src); }); return sources; };

const fixture = (content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Original note" }] }] }) => {
  const editor = new Editor({
    extensions: [StarterKit, Image.extend({ addAttributes() { return { ...this.parent(), width: { default: null } }; } })],
    content,
  });
  // Exercise real ProseMirror transactions without a mounted browser view.
  Object.defineProperty(editor, "isDestroyed", { value: false, writable: true });
  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => { editor.isDestroyed = true; destroy(); };
  editor.registerPlugin(history());
  const { schema } = editor;
  const paragraph = text => schema.nodes.paragraph.create(null, schema.text(text));
  const image = () => schema.nodes.image.create({ src: source, alt: "Original caption", width: 1910 });
  const slice = new Slice(Fragment.fromArray([paragraph("Pasted before"), image(), paragraph("Pasted after"), image()]), 0, 0);
  const pending = deferred();
  const uploads = [];
  const states = [];
  const options = {
    download: () => pending.promise,
    upload: async file => { uploads.push(file); return { url: local }; },
    isCurrent: () => true,
    onState: state => states.push(state),
    onImported() {},
  };
  const paste = () => pasteOfflineImages(editor, { preventDefault() {} }, slice, options);
  return { editor, pending, uploads, states, options, paste };
};

test("localizes repeated images once while preserving rich content, captions and sizes", async () => {
  const { editor, pending, uploads, options, paste } = fixture();
  const order = [];
  options.begin = async () => { order.push("pause"); return () => order.push("resume"); };
  options.persist = async () => { order.push("persist"); };
  expect(paste()).toBe(true);
  expect(imageSources(editor)).toEqual([source, source]);
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([local, local]);
  expect(uploads).toHaveLength(1);
  expect(uploads[0].name).toBe("pasted-image.webp");
  expect(uploads[0].type).toBe("image/webp");
  expect(editor.state.doc.textContent).toContain("Pasted before");
  expect(editor.state.doc.textContent).toContain("Pasted after");
  expect(editor.state.doc.textContent).toContain("Original note");
  editor.state.doc.descendants(node => {
    if (node.type.name === "image") expect(node.attrs).toMatchObject({ alt: "Original caption", width: 1910 });
  });
  expect(order).toEqual(["pause", "persist", "resume"]);
  editor.destroy();
});

test("tracks image positions while the user types elsewhere during download", async () => {
  const { editor, pending, paste } = fixture();
  paste();
  editor.view.dispatch(editor.state.tr.insertText("Typed ", 1));
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([local, local]);
  expect(editor.state.doc.textContent).toContain("Typed Pasted before");
  editor.destroy();
});

test("does not resurrect images deleted before the download finishes", async () => {
  const { editor, pending, uploads, paste } = fixture();
  paste();
  const positions = [];
  editor.state.doc.descendants((node, pos) => { if (node.type.name === "image") positions.push(pos); });
  let tr = editor.state.tr;
  for (const pos of positions.reverse()) tr = tr.delete(pos, pos + 1);
  editor.view.dispatch(tr);
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([]);
  expect(uploads).toHaveLength(0);
  editor.destroy();
});

test("undoing the paste while downloading prevents any later image insertion", async () => {
  const { editor, pending, uploads, paste } = fixture();
  paste();
  editor.commands.undo();
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([]);
  expect(editor.state.doc.textContent).toBe("Original note");
  expect(uploads).toHaveLength(0);
  editor.destroy();
});

test("undoes an imported paste in one step and redoes it with local image sources", async () => {
  const { editor, pending, paste } = fixture();
  paste();
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([local, local]);

  expect(editor.commands.undo()).toBe(true);
  expect(editor.state.doc.textContent).toBe("Original note");
  expect(imageSources(editor)).toEqual([]);
  expect(editor.commands.redo()).toBe(true);
  expect(imageSources(editor)).toEqual([local, local]);
  expect(editor.state.doc.textContent).toContain("Pasted before");
  editor.destroy();
});

test("keeps later typing separately undoable after images are localized", async () => {
  const { editor, pending, paste } = fixture();
  paste();
  editor.view.dispatch(closeHistory(editor.state.tr).insertText("Typed ", 1));
  pending.resolve(downloaded());
  await settle();

  expect(editor.commands.undo()).toBe(true);
  expect(editor.state.doc.textContent).not.toContain("Typed ");
  expect(imageSources(editor)).toEqual([local, local]);
  expect(editor.commands.undo()).toBe(true);
  expect(editor.state.doc.textContent).toBe("Original note");
  expect(imageSources(editor)).toEqual([]);
  expect(editor.commands.redo()).toBe(true);
  expect(imageSources(editor)).toEqual([local, local]);
  expect(editor.commands.redo()).toBe(true);
  expect(editor.state.doc.textContent).toContain("Typed Pasted before");
  expect(imageSources(editor)).toEqual([local, local]);
  editor.destroy();
});

test("switching notes during upload never changes the new note", async () => {
  const { editor, pending, options, paste } = fixture();
  const upload = deferred();
  let current = true;
  let released = false;
  options.upload = () => upload.promise;
  options.isCurrent = () => current;
  options.begin = async () => () => { released = true; };
  paste();
  pending.resolve(downloaded());
  await settle();
  current = false;
  editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Different note" }] }] });
  upload.resolve({ url: local });
  await settle();
  expect(editor.state.doc.textContent).toBe("Different note");
  expect(imageSources(editor)).toEqual([]);
  expect(released).toBe(true);
  editor.destroy();
});

test("upload errors preserve original image references and release the import pause", async () => {
  const { editor, pending, options, states, paste } = fixture();
  let released = false;
  options.upload = async () => { throw new Error("Disk full"); };
  options.begin = async () => () => { released = true; };
  paste();
  pending.resolve(downloaded());
  await settle();
  expect(imageSources(editor)).toEqual([source, source]);
  expect(states.at(-1)).toBe("error");
  expect(released).toBe(true);
  editor.destroy();
});

const secondSource = "https://fixtures.example.test/second-image.png";
const secondLocal = "edgeever-resource://resource/second-local-image";
const retainedLocal = "edgeever-resource://resource/already-local";
const originalSources = [source, secondSource, retainedLocal];
const localizedSources = [local, secondLocal, retainedLocal];
const downloadedPair = () => [
  ...downloaded(),
  { url: secondSource, bytes: new Uint8Array([4, 5, 6]), mimeType: "image/png", filename: "second-image.png" },
];
const manualFixture = () => {
  const result = fixture({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "Before existing images" }] },
    { type: "image", attrs: { src: source, alt: "First caption", title: "First title", width: 1910 } },
    { type: "paragraph", content: [{ type: "text", text: "Between existing images" }] },
    { type: "image", attrs: { src: secondSource, alt: "Second caption", width: 640 } },
    { type: "image", attrs: { src: retainedLocal, alt: "Already local" } },
    { type: "paragraph", content: [{ type: "text", text: "After existing images" }] },
  ] });
  result.options.upload = async file => {
    result.uploads.push(file);
    return { url: file.name === "second-image.png" ? secondLocal : local };
  };
  return { ...result, localize: () => localizeOfflineImages(result.editor, result.options) };
};

test("manual localization replaces two different images atomically and undoes/redoes in one step", async () => {
  const { editor, pending, options, states, localize } = manualFixture();
  const original = editor.getJSON();
  const firstUpload = deferred();
  const secondUpload = deferred();
  const requested = [];
  const uploads = [];
  const changes = [];
  const saved = [];
  const order = [];
  options.download = urls => { requested.push(urls); return pending.promise; };
  options.upload = file => { uploads.push(file.name); return uploads.length === 1 ? firstUpload.promise : secondUpload.promise; };
  options.begin = async () => { order.push("pause"); return () => order.push("resume"); };
  options.persist = async () => { saved.push(editor.getJSON()); order.push("persist"); };
  options.onImported = () => order.push("imported");
  editor.on("transaction", ({ transaction }) => { if (transaction.docChanged) changes.push(transaction.steps.length); });
  try {
    expect(localize()).toBe(true);
    expect(requested).toEqual([[source, secondSource]]);
    expect(imageSources(editor)).toEqual(originalSources);
    expect(editor.getJSON()).toEqual(original);
    pending.resolve(downloadedPair());
    await settle();
    expect(uploads).toEqual(["pasted-image.webp"]);
    firstUpload.resolve({ url: local });
    await settle();
    expect(uploads).toEqual(["pasted-image.webp", "second-image.png"]);
    expect(editor.getJSON()).toEqual(original);
    expect(changes).toEqual([]);

    secondUpload.resolve({ url: secondLocal });
    await settle();
    const localized = editor.getJSON();
    expect(imageSources(editor)).toEqual(localizedSources);
    expect(changes).toEqual([2]);
    expect(localized.content.filter(node => node.type === "image")).toMatchObject([
      { attrs: { src: local, alt: "First caption", title: "First title", width: 1910 } },
      { attrs: { src: secondLocal, alt: "Second caption", width: 640 } },
      { attrs: { src: retainedLocal, alt: "Already local" } },
    ]);
    expect(localized.content.filter(node => node.type !== "image")).toEqual(original.content.filter(node => node.type !== "image"));
    expect(saved).toEqual([localized]);
    expect(order).toEqual(["pause", "persist", "resume", "imported"]);
    expect(states).toEqual(["uploading", "idle"]);

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(original);
    expect(editor.commands.undo()).toBe(false);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(localized);
    expect(editor.commands.redo()).toBe(false);
    expect(saved).toHaveLength(1);
  } finally { editor.destroy(); }
});

test("manual localization is independently undoable from immediately adjacent typing", async () => {
  const { editor, pending, localize } = manualFixture();
  const original = editor.getJSON();
  try {
    editor.view.dispatch(editor.state.tr.insertText("Earlier edit: ", 1));
    const beforeImport = editor.getJSON();
    expect(localize()).toBe(true);
    pending.resolve(downloadedPair());
    await settle();
    const afterImport = editor.getJSON();
    expect(imageSources(editor)).toEqual(localizedSources);
    editor.view.dispatch(editor.state.tr.insertText("Later edit: ", 1));
    const afterTyping = editor.getJSON();

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(afterImport);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(beforeImport);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(original);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(beforeImport);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(afterImport);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(afterTyping);
  } finally { editor.destroy(); }
});

test("manual localization tracks edits made during both download and upload", async () => {
  const { editor, pending, options, localize } = manualFixture();
  const uploading = deferred();
  options.upload = async file => {
    if (file.name === "pasted-image.webp") return uploading.promise;
    return { url: secondLocal };
  };
  try {
    localize();
    editor.view.dispatch(editor.state.tr.insertText("During download: ", 1));
    pending.resolve(downloadedPair());
    await settle();
    editor.view.dispatch(editor.state.tr.insertText("During upload: ", 1));
    const editedRemote = editor.getJSON();
    uploading.resolve({ url: local });
    await settle();
    expect(imageSources(editor)).toEqual(localizedSources);
    expect(editor.state.doc.textContent).toContain("During upload: During download: Before existing images");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(editedRemote);
  } finally { editor.destroy(); }
});

test("manual localization skips a deleted image and still imports the surviving different image", async () => {
  const { editor, pending, uploads, localize } = manualFixture();
  try {
    localize();
    let firstPosition;
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "image" && node.attrs.src === source) firstPosition = pos; });
    editor.view.dispatch(editor.state.tr.delete(firstPosition, firstPosition + 1));
    pending.resolve(downloadedPair());
    await settle();
    expect(uploads.map(file => file.name)).toEqual(["second-image.png"]);
    expect(imageSources(editor)).toEqual([secondLocal, retainedLocal]);
    expect(editor.state.doc.textContent).toContain("Between existing images");
  } finally { editor.destroy(); }
});

test("manual localization never recreates images deleted during upload", async () => {
  const { editor, pending, options, states, localize } = manualFixture();
  const uploading = deferred();
  const saved = [];
  let imported = 0;
  let released = false;
  options.upload = () => uploading.promise;
  options.persist = async () => { saved.push(editor.getJSON()); };
  options.onImported = () => { imported++; };
  options.begin = async () => () => { released = true; };
  try {
    localize();
    pending.resolve(downloadedPair());
    await settle();
    const positions = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "image" && node.attrs.src !== retainedLocal) positions.push(pos); });
    let transaction = editor.state.tr;
    for (const pos of positions.reverse()) transaction = transaction.delete(pos, pos + 1);
    editor.view.dispatch(transaction);
    const deleted = editor.getJSON();
    uploading.resolve({ url: local });
    await settle();
    expect(editor.getJSON()).toEqual(deleted);
    expect(imageSources(editor)).toEqual([retainedLocal]);
    expect(saved).toEqual([]);
    expect(imported).toBe(0);
    expect(released).toBe(true);
    expect(states.at(-1)).toBe("idle");
  } finally { editor.destroy(); }
});

for (const stage of ["download", "upload"]) {
  test(`manual localization does not mutate or save the new note after switching during ${stage}`, async () => {
    const { editor, pending, options, uploads, localize } = manualFixture();
    const uploading = deferred();
    let current = true;
    let saved = 0;
    let imported = 0;
    let released = false;
    options.isCurrent = () => current;
    options.persist = async () => { saved++; };
    options.onImported = () => { imported++; };
    options.begin = async () => () => { released = true; };
    options.upload = file => { uploads.push(file); return uploading.promise; };
    try {
      localize();
      if (stage === "upload") { pending.resolve(downloadedPair()); await settle(); expect(uploads).toHaveLength(1); }
      current = false;
      editor.commands.setContent({ type: "doc", content: [
        { type: "paragraph", content: [{ type: "text", text: "Different note" }] },
        { type: "image", attrs: { src: source, alt: "New note image with the same source" } },
      ] });
      const newNote = editor.getJSON();
      pending.resolve(downloadedPair());
      uploading.resolve({ url: local });
      await settle();
      expect(editor.getJSON()).toEqual(newNote);
      expect(imageSources(editor)).toEqual([source]);
      expect(uploads).toHaveLength(stage === "upload" ? 1 : 0);
      expect(saved).toBe(0);
      expect(imported).toBe(0);
      expect(released).toBe(stage === "upload");
    } finally { editor.destroy(); }
  });
}

test("manual localization preserves failed downloads while saving successful images once", async () => {
  const { editor, pending, options, uploads, states, localize } = manualFixture();
  const original = editor.getJSON();
  const saved = [];
  let imported = 0;
  let released = false;
  options.persist = async () => { saved.push(editor.getJSON()); };
  options.onImported = () => { imported++; };
  options.begin = async () => () => { released = true; };
  try {
    localize();
    pending.resolve([{ url: source, error: "image_download_failed" }, downloadedPair()[1]]);
    await settle();
    expect(imageSources(editor)).toEqual([source, secondLocal, retainedLocal]);
    expect(uploads.map(file => file.name)).toEqual(["second-image.png"]);
    expect(saved).toEqual([editor.getJSON()]);
    expect(imported).toBe(1);
    expect(released).toBe(true);
    expect(states).toEqual(["uploading", "error"]);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(original);
    expect(editor.commands.redo()).toBe(true);
    expect(imageSources(editor)).toEqual([source, secondLocal, retainedLocal]);
  } finally { editor.destroy(); }
});
