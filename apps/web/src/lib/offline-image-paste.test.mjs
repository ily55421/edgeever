import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Fragment, Slice } from "@tiptap/pm/model";
import { pasteOfflineImages } from "./offline-image-paste";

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

    pasteOfflineImages(editor, clipboardEvent(), imageSlice(editor, IMAGE_URL), {
      download: async () => {
        editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "other note" }] }] });
        return [{ url: IMAGE_URL, bytes: new Uint8Array([1]), mimeType: "image/png", filename: "pasted-image-1.png" }];
      },
      upload: async () => { uploads++; return { url: "http://127.0.0.1:9999/unused" }; },
      isCurrent: () => false,
      onState: () => {},
      onImported: () => {},
    });

    expect(await waitFor(() => uploads > 0)).toBe(false);
    expect(uploads).toBe(0);
    editor.destroy();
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
});
