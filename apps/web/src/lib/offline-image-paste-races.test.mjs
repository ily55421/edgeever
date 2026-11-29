import { expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { history } from "@tiptap/pm/history";
import { pasteOfflineImages } from "./offline-image-paste";

const source = "https://oscimg.oschina.net/picture.png?format=webp";
const local = "edgeever-resource://resource/local-image";
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const downloaded = () => [{ url: source, bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp", filename: "pasted-image.webp" }];
const settle = async () => { await new Promise(done => setImmediate(done)); };
const imageSources = editor => { const sources = []; editor.state.doc.descendants(node => { if (node.type.name === "image") sources.push(node.attrs.src); }); return sources; };

const fixture = () => {
  const editor = new Editor({
    extensions: [StarterKit, Image.extend({ addAttributes() { return { ...this.parent(), width: { default: null } }; } })],
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Original note" }] }] },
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
