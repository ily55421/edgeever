import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { localizeOfflineImages, pasteOfflineImages } from "./offline-image-paste";

const IMAGE_URL = "https://cdn.example.com/pasted.png";

const createEditor = () => {
  const editor = new Editor({
    extensions: [StarterKit, Image.configure({ allowBase64: true })],
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "note" }] }] },
  });
  // A state-only editor has no mounted view, so model its lifetime explicitly.
  Object.defineProperty(editor, "isDestroyed", { value: false, writable: true });
  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => { editor.isDestroyed = true; destroy(); };
  return editor;
};

// The clipboard slice mirrors a real paste: the image sits in a paragraph that
// merges into the current block, so the slice carries no open depths.
const imageSlice = (editor, src) => {
  const image = editor.schema.nodes.image.create({ src, alt: "caption" });
  const paragraph = editor.schema.nodes.paragraph.create(null, [image]);
  return new Slice(Fragment.from(paragraph), 0, 0);
};
const documentText = (editor) => JSON.stringify(editor.getJSON());

const clipboardEvent = () => ({ preventDefault() { this.prevented = true; }, prevented: false });
const imageNodes = editor => {
  const nodes = [];
  editor.state.doc.descendants(node => { if (node.type.name === "image") nodes.push(node.toJSON()); });
  return nodes;
};

// The import runs as a detached async chain, so wait for the observable result
// instead of guessing how many microtask turns it needs.
const waitFor = async (predicate, attempts = 100) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return predicate();
};

describe("offline image paste", () => {
  test("keeps the ordinary paste path when the slice has no remote image", () => {
    const editor = createEditor();
    const event = clipboardEvent();
    const handled = pasteOfflineImages(editor, event, imageSlice(editor, "data:image/png;base64,AAA"), {
      download: async () => { throw new Error("must not download"); },
      upload: async () => { throw new Error("must not upload"); },
      isCurrent: () => true,
      onState: () => {},
      onImported: () => {},
    });

    expect(handled).toBe(false);
    expect(event.prevented).toBe(false);
    editor.destroy();
  });

  test("inserts the pasted image immediately and replaces it with the uploaded resource", async () => {
    const editor = createEditor();
    const event = clipboardEvent();
    const states = [];
    let imported = false;

    const handled = pasteOfflineImages(editor, event, imageSlice(editor, IMAGE_URL), {
      download: async () => [{ url: IMAGE_URL, bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png", filename: "pasted-image-1.png" }],
      upload: async () => ({ url: "http://127.0.0.1:9999/api/v1/resources/res_local/blob" }),
      isCurrent: () => true,
      onState: (state) => states.push(state),
      onImported: () => { imported = true; },
    });

    expect(handled).toBe(true);
    expect(event.prevented).toBe(true);
    expect(documentText(editor)).toContain(IMAGE_URL);

    expect(await waitFor(() => imported)).toBe(true);

    expect(documentText(editor)).toContain("http://127.0.0.1:9999/api/v1/resources/res_local/blob");
    expect(documentText(editor)).not.toContain(IMAGE_URL);
    expect(states).toContain("uploading");
    expect(states.at(-1)).toBe("idle");
    editor.destroy();
  });

  test("reports an error state when the download fails", async () => {
    const editor = createEditor();
    const states = [];

    const handled = pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: async () => [{ url: IMAGE_URL, error: "image_download_failed" }],
      upload: async () => ({ url: "http://127.0.0.1:9999/unused" }),
      isCurrent: () => true,
      onState: (state) => states.push(state),
      onImported: () => {},
    });

    expect(handled).toBe(true);
    expect(await waitFor(() => states.at(-1) === "error")).toBe(true);
    expect(documentText(editor)).toContain(IMAGE_URL);
    editor.destroy();
  });

  test("does not upload when the note changed during the download", async () => {
    const editor = createEditor();
    let uploads = 0;
    let current = true;
    let completeDownload;
    const downloading = new Promise(resolve => { completeDownload = resolve; });

    expect(pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: () => downloading,
      upload: async () => { uploads++; return { url: "http://127.0.0.1:9999/unused" }; },
      isCurrent: () => current,
      onState: () => {},
      onImported: () => {},
    })).toBe(true);

    current = false;
    editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "other note" }] }] });
    completeDownload([{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "pasted-image-1.png" }]);
    await new Promise(resolve => setImmediate(resolve));
    expect(uploads).toBe(0);
    expect(editor.state.doc.textContent).toBe("other note");
    expect(documentText(editor)).not.toContain(IMAGE_URL);
    editor.destroy();
  });

  test("tracks a synchronous note replacement when the native download starts", async () => {
    const editor = createEditor();
    let current = true;
    let uploads = 0;
    let persisted = 0;
    const event = clipboardEvent();
    try {
      expect(pasteOfflineImages(editor, event, imageSlice(editor, IMAGE_URL), {
        download: () => {
          current = false;
          editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "other note" }] }] });
          return Promise.resolve([{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "pasted.png" }]);
        },
        upload: async () => { uploads++; return { url: "edgeever-resource://resource/unused" }; },
        persist: async () => { persisted++; },
        isCurrent: () => current,
        onState() {},
        onImported() {},
      })).toBe(true);
      await new Promise(resolve => setImmediate(resolve));
      expect(event.prevented).toBe(true);
      expect(uploads).toBe(0);
      expect(persisted).toBe(0);
      expect(editor.state.doc.textContent).toBe("other note");
      expect(imageNodes(editor)).toEqual([]);
    } finally { editor.destroy(); }
  });

  test("releases the import pause after the upload finishes", async () => {
    const editor = createEditor();
    let released = false;

    pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: async () => [{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "pasted-image-1.png" }],
      upload: async () => ({ url: "http://127.0.0.1:9999/uploaded" }),
      isCurrent: () => true,
      begin: async () => () => { released = true; },
      onState: () => {},
      onImported: () => {},
    });

    expect(await waitFor(() => released)).toBe(true);
    editor.destroy();
  });

  test("persists the note after the imported image replaces the pasted one", async () => {
    const editor = createEditor();
    let persisted = 0;

    pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: async () => [{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "pasted-image-1.png" }],
      upload: async () => ({ url: "http://127.0.0.1:9999/uploaded" }),
      isCurrent: () => true,
      persist: async () => { persisted++; },
      onState: () => {},
      onImported: () => {},
    });

    expect(await waitFor(() => persisted > 0)).toBe(true);
    expect(persisted).toBe(1);
    expect(documentText(editor)).toContain("http://127.0.0.1:9999/uploaded");
    editor.destroy();
  });

  test("does not persist when the download failed", async () => {
    const editor = createEditor();
    let persisted = 0;

    pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: async () => [{ url: IMAGE_URL, error: "image_download_failed" }],
      upload: async () => ({ url: "http://127.0.0.1:9999/unused" }),
      isCurrent: () => true,
      persist: async () => { persisted++; },
      onState: () => {},
      onImported: () => {},
    });

    expect(await waitFor(() => persisted > 0, 10)).toBe(false);
    expect(persisted).toBe(0);
    editor.destroy();
  });

  test("maps two different downloads by source URL even when responses are reversed", async () => {
    const editor = createEditor();
    const second = "https://fixtures.example.test/different-pasted.webp";
    const requested = [];
    const uploads = [];
    const saved = [];
    let imported = 0;
    const slice = new Slice(Fragment.fromArray([
      editor.schema.nodes.image.create({ src: IMAGE_URL, alt: "First caption", title: "First title" }),
      editor.schema.nodes.image.create({ src: second, alt: "Second caption", title: "Second title" }),
    ]), 0, 0);
    try {
      expect(pasteOfflineImages(editor, clipboardEvent(), slice, {
        download: async urls => {
          requested.push(urls);
          return [
            { url: second, bytes: new Uint8Array([7, 8]), mimeType: "image/webp", filename: "second.webp" },
            { url: IMAGE_URL, bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png", filename: "first.png" },
          ];
        },
        upload: async file => {
          uploads.push({ name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())] });
          return { url: `edgeever-resource://resource/${file.name}` };
        },
        persist: async () => { saved.push(editor.getJSON()); },
        isCurrent: () => true,
        onState() {},
        onImported() { imported++; },
      })).toBe(true);
      expect(await waitFor(() => imported === 1)).toBe(true);
      expect(requested).toEqual([[IMAGE_URL, second]]);
      expect(uploads).toEqual([
        { name: "second.webp", type: "image/webp", bytes: [7, 8] },
        { name: "first.png", type: "image/png", bytes: [1, 2, 3] },
      ]);
      expect(imageNodes(editor)).toMatchObject([
        { attrs: { src: "edgeever-resource://resource/first.png", alt: "First caption", title: "First title" } },
        { attrs: { src: "edgeever-resource://resource/second.webp", alt: "Second caption", title: "Second title" } },
      ]);
      expect(saved).toEqual([editor.getJSON()]);
      expect(editor.state.doc.textContent).toContain("note");
    } finally { editor.destroy(); }
  });

  for (const parsedMarkdown of [false, true]) {
    test(`sets paste rules metadata only for an unparsed clipboard slice (parsedMarkdown=${parsedMarkdown})`, async () => {
      const editor = createEditor();
      const changes = [];
      let imported = false;
      editor.on("transaction", ({ transaction }) => { if (transaction.docChanged) changes.push(transaction); });
      const options = {
        download: async () => [{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "image.png" }],
        upload: async () => ({ url: "edgeever-resource://resource/metadata-image" }),
        isCurrent: () => true,
        onState() {},
        onImported() { imported = true; },
      };
      try {
        const args = [editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), options];
        if (parsedMarkdown) args.push(true);
        expect(pasteOfflineImages(...args)).toBe(true);
        expect(changes).toHaveLength(1);
        expect(changes[0].getMeta("paste")).toBe(true);
        expect(changes[0].getMeta("uiEvent")).toBe(parsedMarkdown ? undefined : "paste");
        expect(await waitFor(() => imported)).toBe(true);
        expect(changes).toHaveLength(2);
        expect(changes[1].getMeta("addToHistory")).toBe(false);
      } finally { editor.destroy(); }
    });
  }
});

describe("manual offline image localization eligibility", () => {
  for (const sources of [[], ["edgeever-resource://resource/existing", "/api/v1/resources/existing/blob", "data:image/png;base64,AAA", "http://fixtures.example.test/insecure.png"]]) {
    test(`returns false without changing the document or starting callbacks for ${sources.length ? "non-HTTPS images" : "a text-only note"}`, () => {
      const editor = createEditor();
      const calls = [];
      try {
        if (sources.length) editor.commands.setContent({ type: "doc", content: [
          { type: "paragraph", content: [{ type: "text", text: "Keep this note" }] },
          ...sources.map(src => ({ type: "image", attrs: { src, alt: "Existing caption" } })),
        ] });
        const original = editor.getJSON();
        expect(localizeOfflineImages(editor, {
          download: async () => { calls.push("download"); return []; },
          upload: async () => { calls.push("upload"); return { url: "unused" }; },
          isCurrent: () => { calls.push("current"); return true; },
          begin: async () => { calls.push("begin"); return () => calls.push("release"); },
          persist: async () => { calls.push("persist"); },
          onState: state => calls.push(state),
          onImported: () => calls.push("imported"),
        })).toBe(false);
        expect(editor.getJSON()).toEqual(original);
        expect(calls).toEqual([]);
      } finally { editor.destroy(); }
    });
  }

  test("does not localize remote images in a read-only note", () => {
    const editor = createEditor();
    let requested = false;
    try {
      editor.commands.setContent({ type: "doc", content: [{ type: "image", attrs: { src: IMAGE_URL, alt: "Read-only image" } }] });
      editor.setEditable(false);
      const original = editor.getJSON();
      expect(localizeOfflineImages(editor, {
        download: async () => { requested = true; return []; },
        upload: async () => ({ url: "unused" }),
        isCurrent: () => true,
        onState() {},
        onImported() {},
      })).toBe(false);
      expect(requested).toBe(false);
      expect(editor.getJSON()).toEqual(original);
    } finally { editor.destroy(); }
  });
});
