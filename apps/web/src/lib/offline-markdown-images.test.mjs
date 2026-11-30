import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState, StateField, Transaction } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import {
  cancelOfflineMarkdownImagePaste,
  findOfflineMarkdownImages,
  localizeOfflineMarkdownImages,
  offlineMarkdownImageTracking,
  pasteOfflineMarkdownImages,
} from "./offline-markdown-images";

const remote = "https://images.example.org/a_(b).png?q=1&size=2";
const second = "https://images.example.org/second.png";
const local = "edgeever-resource://workspace/local-image";
const secondLocal = "/api/v1/resources/a-very-long-second-local-image-name/file";
const image = `![caption](${remote} 'original title')`;
const localizedImage = image.replace(remote, local);
const result = (url = remote) => ({ url, bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png", filename: "image.png" });
const defer = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const settle = () => new Promise(resolve => setImmediate(resolve));
const trackedState = (doc = "", selection, extensions = []) => EditorState.create({
  doc,
  selection: selection ?? { anchor: doc.length },
  extensions: [history(), offlineMarkdownImageTracking, ...extensions],
});

function harness(doc = "", selection, overrides = {}) {
  let state = trackedState(doc, selection);
  let current = true;
  let alive = true;
  const download = defer();
  const calls = { download: [], upload: [], states: [], persisted: [], changes: [], transactions: [], imported: 0, released: 0, begun: 0 };
  const view = {
    get state() { return state; },
    isAlive: () => alive,
    dispatch(spec) {
      const transaction = spec instanceof Transaction ? spec : state.update(spec);
      state = transaction.state;
      calls.transactions.push(transaction);
      if (transaction.docChanged) calls.changes.push(state.doc.toString());
    },
  };
  const options = {
    download: urls => { calls.download.push(urls); return download.promise; },
    upload: async file => { calls.upload.push(file); return { url: local }; },
    isCurrent: () => current,
    begin: async () => { calls.begun++; return () => { calls.released++; }; },
    persist: async () => { calls.persisted.push(state.doc.toString()); },
    onState: status => calls.states.push(status),
    onImported: () => { calls.imported++; },
    ...overrides,
  };
  return {
    view, options, calls, download,
    text: () => state.doc.toString(),
    pending: () => state.field(offlineMarkdownImageTracking),
    paste: (text = image) => pasteOfflineMarkdownImages(view, text, options),
    localize: () => localizeOfflineMarkdownImages(view, options),
    edit: changes => view.dispatch({ changes, userEvent: "input.type" }),
    type: text => view.dispatch({ ...state.replaceSelection(text), userEvent: "input.type" }),
    select: selection => view.dispatch({ selection }),
    leave: () => { current = false; },
    returnToNote: () => { current = true; },
    destroy: () => { alive = false; },
    replaceState: next => { state = next; },
  };
}

const expectNormalPasteChange = h => {
  const changes = h.calls.transactions.filter(transaction => transaction.docChanged);
  expect(changes).toHaveLength(1);
  expect(changes[0].isUserEvent("input.paste")).toBe(true);
  expect(changes[0].annotation(Transaction.addToHistory)).not.toBe(false);
};

describe("offline Markdown image parsing", () => {
  test("finds only actual HTTPS images with concrete spans, balanced parentheses and queries", () => {
    const source = `😀正文 ${image} and [ordinary](${remote})\n\n![angle](<${second}> "title")\n\n![skip](http://images.example.org/image.png)`;
    const images = findOfflineMarkdownImages(source);
    expect(images.map(item => item.source)).toEqual([remote, second]);
    expect(images.map(item => source.slice(item.destinationFrom, item.destinationTo))).toEqual([remote, second]);
    expect(source.slice(images[0].from, images[0].to)).toBe(image);
  });

  test("uses the shared parser to protect front matter, fenced/inline/indented code and escaped examples", () => {
    const source = `---\nexample: ${image}\n---\n\n\`${image}\`\n\n\`\`\`md\n${image}\n\`\`\`\n\n~~~markdown\n${image}\n~~~\n\n    ${image}\n\n\\${image}\n\n${image}`;
    const images = findOfflineMarkdownImages(source);
    expect(images).toHaveLength(1);
    expect(images[0].from).toBe(source.lastIndexOf(image));
  });

  test("resolves full, collapsed and shortcut image references without treating ordinary links as images", () => {
    const source = `![cap][Shared ID] ![short][] ![short]\n\n[link][shared id]\n\n[shared id]: <${remote}> 'reference title'\n[short]: ${second}\n`;
    const images = findOfflineMarkdownImages(source);
    expect(images.map(item => item.source)).toEqual([remote, second, second]);
    expect(images[0].reference.title).toBe(" 'reference title'");
  });

  test("preserves escaped URL destinations and skips HTML/wiki examples", () => {
    const source = String.raw`![x](https://images.example.org/a\(b\).png?x=1&amp;y=2) ![[https://images.example.org/wiki.png]]` + `\n\n<pre>\n![no](https://images.example.org/no.png)\n</pre>`;
    const images = findOfflineMarkdownImages(source);
    expect(images.map(item => item.source)).toEqual(["https://images.example.org/a(b).png?x=1&y=2"]);
  });
});

describe("offline Markdown source paste", () => {
  test("waits for download and upload, then inserts localized clipboard text once through normal history and onChange", async () => {
    const source = `**before** ${image} [ordinary](${remote})\n\nend`;
    const upload = defer();
    const h = harness();
    h.options.upload = file => { h.calls.upload.push(file); return upload.promise; };
    expect(offlineMarkdownImageTracking).toBeInstanceOf(StateField);
    expect(h.paste(source)).toBe(true);
    expect(h.text()).toBe("");
    expect(h.calls.changes).toEqual([]);
    expect(h.calls.download).toEqual([[remote]]);
    expect(h.calls.states).toEqual(["uploading"]);
    h.download.resolve([result()]);
    await settle();
    expect(h.calls.upload).toHaveLength(1);
    expect(h.text()).toBe("");
    expect(h.calls.persisted).toEqual([]);
    upload.resolve({ url: local });
    await settle();
    expect(h.text()).toBe(source.replace(remote, local));
    expect(h.calls.upload[0].type).toBe("image/png");
    expect(h.calls.upload[0].name).toBe("image.png");
    expect(new Uint8Array(await h.calls.upload[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(h.calls.persisted).toEqual([h.text()]);
    expect(h.calls.changes).toEqual([h.text()]);
    expectNormalPasteChange(h);
    expect(h.calls.imported).toBe(1);
    expect(h.calls.states).toEqual(["uploading", "idle"]);
    expect(h.calls.released).toBe(1);
    expect(h.pending().pastes).toEqual([]);
  });

  test("expands only reference image uses while preserving shared ordinary links, definitions and titles", async () => {
    const source = `![cap][id] ![id][] ![id] [ordinary][id]\n\n[id]: <${remote}> 'reference title'\n`;
    const h = harness();
    expect(h.paste(source)).toBe(true);
    expect(h.text()).toBe("");
    h.download.resolve([result()]);
    await settle();
    const expected = `![cap](${local} 'reference title') ![id](${local} 'reference title') ![id](${local} 'reference title') [ordinary][id]\n\n[id]: <${remote}> 'reference title'\n`;
    expect(h.text()).toBe(expected);
    expect(h.calls.download).toEqual([[remote]]);
    expect(h.calls.upload).toHaveLength(1);
    expectNormalPasteChange(h);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("");
    expect(redo(h.view)).toBe(true);
    expect(h.text()).toBe(expected);
  });

  test("keeps definitions outside the clipboard and localizes only the newly pasted reference image", async () => {
    const doc = `[id]: ${remote} "title"\n\n${image}\n\n`;
    const h = harness(doc);
    expect(h.paste("![pasted][id]")).toBe(true);
    expect(h.text()).toBe(doc);
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(doc + `![pasted](${local} "title")`);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe(doc);
  });

  test("does not intercept ordinary links, local images or clipboard code examples", () => {
    for (const text of [
      `[ordinary](${remote})`, `![local](${local})`, `\`${image}\``,
      `\`\`\`\n${image}\n\`\`\``, `    ${image}`, `\\${image}`,
    ]) {
      const h = harness();
      expect(h.paste(text)).toBe(false);
      expect(h.calls.download).toEqual([]);
      expect(h.calls.transactions).toEqual([]);
      expect(h.text()).toBe("");
    }
  });

  test("does not paste images into existing fenced, inline or indented code targets", () => {
    for (const [doc, anchor] of [["```md\n\n```", 6], ["~~~md\n\n~~~", 6], ["`code`", 3], ["    code", 5]]) {
      const h = harness(doc, { anchor });
      expect(h.paste()).toBe(false);
      expect(h.text()).toBe(doc);
      expect(h.calls.download).toEqual([]);
      expect(h.calls.transactions).toEqual([]);
    }
  });

  test("does not start an import for readOnly, multi-selection, inactive or destroyed views", () => {
    const readOnly = harness();
    readOnly.replaceState(trackedState("", undefined, [EditorState.readOnly.of(true)]));
    const multi = harness();
    multi.replaceState(trackedState("ab", EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)]), [EditorState.allowMultipleSelections.of(true)]));
    const inactive = harness();
    inactive.leave();
    const destroyed = harness();
    destroyed.destroy();
    for (const h of [readOnly, multi, inactive, destroyed]) {
      expect(h.paste()).toBe(false);
      expect(h.calls.download).toEqual([]);
      expect(h.calls.transactions).toEqual([]);
    }
  });

  test("maps a pending selected target through typing before and after it", async () => {
    const h = harness("before ORIGINAL after", { anchor: 7, head: 15 });
    h.paste();
    expect(h.text()).toBe("before ORIGINAL after");
    h.edit({ from: 0, insert: "prefix " });
    h.edit({ from: h.text().length, insert: " tail" });
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(`prefix before ${localizedImage} after tail`);
    expect(h.calls.upload).toHaveLength(1);
    expect(h.calls.persisted).toEqual([h.text()]);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("prefix before ORIGINAL after tail");
  });

  test("follows typing at an empty insertion caret while keeping the typing outside the paste", async () => {
    const h = harness("start ");
    h.paste();
    h.type("typed ");
    expect(h.text()).toBe("start typed ");
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe("start typed " + localizedImage);
    expect(h.view.state.selection.main.empty).toBe(true);
    expect(h.view.state.selection.main.head).toBe(h.text().length);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("start typed ");
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("start ");
  });

  test("does not revive a pending paste after its selected target is deleted, replaced or edited inside", async () => {
    for (const changes of [
      { from: 7, to: 15 },
      { from: 7, to: 15, insert: "replacement" },
      { from: 9, to: 10, insert: "x" },
      { from: 10, insert: "typed" },
    ]) {
      const h = harness("before ORIGINAL after", { anchor: 7, head: 15 });
      h.paste();
      h.edit(changes);
      const expected = h.text();
      expect(h.pending().pastes).toEqual([]);
      h.download.resolve([result()]);
      await settle();
      expect(h.text()).toBe(expected);
      expect(h.calls.upload).toEqual([]);
      expect(h.calls.persisted).toEqual([]);
      expect(h.calls.imported).toBe(0);
    }
  });

  test("editing the selected target and undoing that edit does not resurrect its canceled import", async () => {
    const h = harness("before ORIGINAL after", { anchor: 7, head: 15 });
    h.paste();
    h.edit({ from: 7, to: 15, insert: "replacement" });
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("before ORIGINAL after");
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe("before ORIGINAL after");
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("a native undo transaction cancels pending clipboard work while undoing earlier typing", async () => {
    const h = harness("before ");
    h.type("typing");
    h.paste();
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("before ");
    expect(h.pending().pastes).toEqual([]);
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe("before ");
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("the key/beforeinput cancellation helper clears pending empty-doc pastes and returns false for native undo", async () => {
    for (const rejected of [false, true]) {
      const h = harness();
      expect(h.paste()).toBe(true);
      expect(h.pending().pastes).toHaveLength(1);
      expect(undo(h.view)).toBe(false);
      expect(cancelOfflineMarkdownImagePaste(h.view)).toBe(false);
      expect(h.pending().pastes).toEqual([]);
      expect(undo(h.view)).toBe(false);
      if (rejected) h.download.reject(new Error("canceled download"));
      else h.download.resolve([result()]);
      await settle();
      expect(h.text()).toBe("");
      expect(h.calls.changes).toEqual([]);
      expect(h.calls.upload).toEqual([]);
      expect(h.calls.persisted).toEqual([]);
      expect(h.calls.imported).toBe(0);
    }
  });

  test("revalidates external reference definitions without overwriting edits or uploading a stale URL", async () => {
    const doc = `[id]: ${remote} "title"\n\n`;
    const h = harness(doc);
    h.paste("![pasted][id]");
    const from = h.text().indexOf(remote);
    h.edit({ from, to: from + remote.length, insert: second });
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(doc.replace(remote, second) + "![pasted][id]");
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([h.text()]);
    expect(h.calls.imported).toBe(0);
  });

  test("does not insert if the selected target changes during upload", async () => {
    const uploading = defer();
    const h = harness("before ORIGINAL after", { anchor: 7, head: 15 }, { upload: () => uploading.promise });
    h.paste();
    h.download.resolve([result()]);
    await settle();
    h.edit({ from: 7, to: 15, insert: "user replacement" });
    uploading.resolve({ url: local });
    await settle();
    expect(h.text()).toBe("before user replacement after");
    expect(h.calls.persisted).toEqual([]);
    expect(h.calls.imported).toBe(0);
    expect(h.calls.released).toBe(1);
  });

  test("switching notes during download, begin or upload cannot insert into or save the next note", async () => {
    for (const stage of ["download", "begin", "upload"]) {
      const waiting = defer();
      const h = harness("Old note");
      if (stage === "begin") h.options.begin = () => { h.calls.begun++; return waiting.promise; };
      if (stage === "upload") h.options.upload = file => { h.calls.upload.push(file); return waiting.promise; };
      h.paste();
      if (stage !== "download") { h.download.resolve([result()]); await settle(); }
      h.leave();
      h.replaceState(trackedState(`Different note ${image}`));
      h.download.resolve([result()]);
      waiting.resolve(stage === "begin" ? () => { h.calls.released++; } : { url: local });
      await settle();
      expect(h.text()).toBe(`Different note ${image}`);
      expect(h.calls.upload).toHaveLength(stage === "upload" ? 1 : 0);
      expect(h.calls.persisted).toEqual([]);
      expect(h.calls.imported).toBe(0);
      expect(h.calls.released).toBe(stage === "download" ? 0 : 1);
      expect(h.calls.states).toEqual(["uploading"]);
    }
  });

  test("does not dispatch or persist after the source view is destroyed", async () => {
    const h = harness("Original note");
    h.paste();
    h.destroy();
    const transactions = h.calls.transactions.length;
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe("Original note");
    expect(h.calls.transactions).toHaveLength(transactions);
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("does not begin a download if registering pending metadata synchronously leaves the note", () => {
    const h = harness("Original note");
    const dispatch = h.view.dispatch;
    h.view.dispatch = spec => { dispatch(spec); h.leave(); };
    expect(h.paste()).toBe(true);
    expect(h.text()).toBe("Original note");
    expect(h.calls.download).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("deduplicates downloads and inserts partial successes with failed image links unchanged", async () => {
    const h = harness();
    h.paste(`${image}\n${image}\n![failed](${second})`);
    expect(h.text()).toBe("");
    expect(h.calls.download).toEqual([[remote, second]]);
    h.download.resolve([result(), { url: second, error: "network" }]);
    await settle();
    expect(h.text()).toBe(`${localizedImage}\n${localizedImage}\n![failed](${second})`);
    expect(h.calls.upload).toHaveLength(1);
    expect(h.calls.states).toEqual(["uploading", "error"]);
    expect(h.calls.persisted).toEqual([h.text()]);
    expect(h.calls.imported).toBe(1);
    expectNormalPasteChange(h);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("");
    expect(redo(h.view)).toBe(true);
    expect(h.text()).toBe(`${localizedImage}\n${localizedImage}\n![failed](${second})`);
  });

  test("download throws/rejections, begin rejection, failed or missing downloads and upload rejection insert the original clipboard once", async () => {
    for (const stage of ["download-throw", "download-reject", "begin-reject", "download-error", "download-missing", "upload-reject"]) {
      const h = harness();
      if (stage === "download-throw") h.options.download = () => { throw new Error("native download failed"); };
      if (stage === "begin-reject") h.options.begin = async () => { h.calls.begun++; throw new Error("cannot pause imports"); };
      if (stage === "upload-reject") h.options.upload = async () => { throw new Error("cannot save image"); };
      expect(h.paste()).toBe(true);
      expect(h.text()).toBe("");
      if (stage === "download-reject") h.download.reject(new Error("download rejected"));
      else if (stage === "download-error") h.download.resolve([{ url: remote, error: "network" }]);
      else if (stage === "download-missing") h.download.resolve([]);
      else h.download.resolve([result()]);
      await settle();
      expect(h.text()).toBe(image);
      expect(h.calls.changes).toEqual([image]);
      expect(h.calls.persisted).toEqual([image]);
      expect(h.calls.imported).toBe(0);
      expect(h.calls.states).toEqual(["uploading", "error"]);
      expect(h.calls.released).toBe(stage.startsWith("download-") && stage !== "download-error" && stage !== "download-missing" || stage === "begin-reject" ? 0 : 1);
      expect(h.pending().pastes).toEqual([]);
      expectNormalPasteChange(h);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe("");
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(image);
    }
  });

  test("persist rejection never triggers a second insertion or fallback over a committed paste", async () => {
    for (const success of [true, false]) {
      const h = harness();
      h.options.persist = async () => { h.calls.persisted.push(h.text()); throw new Error("persist failed"); };
      h.paste();
      h.download.resolve(success ? [result()] : [{ url: remote, error: "network" }]);
      await settle();
      const expected = success ? localizedImage : image;
      expect(h.text()).toBe(expected);
      expect(h.calls.changes).toEqual([expected]);
      expect(h.calls.persisted).toEqual([expected]);
      expect(h.calls.states).toEqual(["uploading", "error"]);
      expect(h.calls.released).toBe(1);
      expect(h.calls.imported).toBe(success ? 1 : 0);
      expectNormalPasteChange(h);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe("");
      expect(undo(h.view)).toBe(false);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(expected);
    }
  });

  test("retries only failed Markdown image sources after one ordinary paste", async () => {
    const h = harness();
    const second = "https://images.example.org/retry.png";
    const clipboard = `${image}\n![retry](${second})`;
    const requested = [];
    const uploads = [];
    let round = 0;
    let task;
    let cleared = false;
    h.options.download = urls => {
      requested.push(urls);
      round++;
      return Promise.resolve(round === 1
        ? [result(), { url: second, error: "image_download_failed" }]
        : [{ ...result(second), filename: "retry.png" }]);
    };
    h.options.upload = async file => { uploads.push(file.name); return { url: file.name === "retry.png" ? secondLocal : local }; };
    h.options.onTask = value => { if (value) task = value; else cleared = true; };
    expect(h.paste(clipboard)).toBe(true);
    await settle();
    expect(task?.canRetry).toBe(true);
    expect(h.text()).toBe(`${localizedImage}\n![retry](${second})`);
    task.retry();
    await settle();
    expect(cleared).toBe(true);
    expect(requested).toEqual([[remote, second], [second]]);
    expect(uploads).toEqual(["image.png", "retry.png"]);
    expect(h.text()).toBe(`${localizedImage}\n![retry](${secondLocal})`);
    expect(h.calls.changes).toHaveLength(2);
    expect(h.calls.persisted).toEqual([
      `${localizedImage}\n![retry](${second})`,
      `${localizedImage}\n![retry](${secondLocal})`,
    ]);
    expect(h.calls.imported).toBe(1);
    expect(h.pending().pastes).toEqual([]);
    expect(h.pending().images).toEqual([]);
  });

  test("retry after a thrown download localizes the committed fallback without a second paste", async () => {
    const h = harness("before ORIGINAL after", { anchor: 7, head: 15 });
    let task;
    let cleared = false;
    let downloads = 0;
    h.options.onTask = value => { if (value) task = value; else cleared = true; };
    h.options.download = () => { downloads++; if (downloads === 1) throw new Error("native download failed"); return Promise.resolve([result()]); };
    expect(h.paste()).toBe(true);
    await settle();
    expect(task.canRetry).toBe(true);
    expect(h.text()).toBe(`before ${image} after`);
    expect(h.pending().pastes).toEqual([]);
    expect(h.pending().images).toHaveLength(1);
    h.edit({ from: 0, insert: "typed " });
    task.retry();
    await settle();
    expect(cleared).toBe(true);
    expect(h.text()).toBe(`typed before ${localizedImage} after`);
    expect(downloads).toBe(2);
    expect(h.calls.upload).toHaveLength(1);
    expect(h.calls.persisted).toEqual([`before ${image} after`, h.text()]);
    expect(h.calls.transactions.filter(transaction => transaction.docChanged && transaction.isUserEvent("input.paste"))).toHaveLength(1);
    expect(h.pending()).toEqual({ images: [], pastes: [] });
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe(`typed before ${image} after`);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe(`before ${image} after`);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("before ORIGINAL after");
  });

  test("persistence retry does not download, upload or insert a committed Markdown paste again", async () => {
    const h = harness();
    let task;
    let cleared = false;
    h.options.onTask = value => { if (value) task = value; else cleared = true; };
    h.options.persist = async () => { h.calls.persisted.push(h.text()); if (h.calls.persisted.length === 1) throw new Error("disk full"); };
    h.paste();
    h.download.resolve([result()]);
    await settle();
    expect(task.canRetry).toBe(true);
    expect(h.text()).toBe(localizedImage);
    expect(h.pending()).toEqual({ images: [], pastes: [] });
    task.retry();
    await settle();
    expect(cleared).toBe(true);
    expect(h.calls.download).toEqual([[remote]]);
    expect(h.calls.upload).toHaveLength(1);
    expect(h.calls.persisted).toEqual([localizedImage, localizedImage]);
    expect(h.calls.changes).toEqual([localizedImage]);
    expect(h.calls.imported).toBe(1);
    expect(h.calls.released).toBe(2);
    expectNormalPasteChange(h);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("");
    expect(redo(h.view)).toBe(true);
    expect(h.text()).toBe(localizedImage);
  });

  test("cancelling a source download inserts the untouched clipboard exactly once", async () => {
    const h = harness();
    let task;
    let progress;
    let cleared = false;
    h.options.download = (_urls, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    h.options.onTask = value => { if (value) task = value; else cleared = true; };
    h.options.onProgress = value => { progress = value; };
    expect(h.paste()).toBe(true);
    expect(h.text()).toBe("");
    task.cancel();
    await settle();
    expect(cleared).toBe(true);
    expect(h.text()).toBe(image);
    expect(h.calls.changes).toEqual([image]);
    expect(progress).toMatchObject({ errorCode: "image_import_cancelled", canCancel: false, canRetry: false });
    expect(h.pending().pastes).toEqual([]);
  });
});

describe("localized Markdown source native history", () => {
  test("one native undo completely clears a localized empty-doc paste across multiple undo/redo rounds", async () => {
    const h = harness();
    h.paste();
    h.download.resolve([result()]);
    await settle();
    expectNormalPasteChange(h);
    for (let round = 0; round < 3; round++) {
      expect(h.text()).toBe(localizedImage);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe("");
      expect(undo(h.view)).toBe(false);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(localizedImage);
      expect(redo(h.view)).toBe(false);
    }
  });

  test("two different local URL lengths and typing before/after completion remain normal separate history events", async () => {
    const h = harness("before ", undefined, { upload: async file => ({ url: file.name === "second.png" ? secondLocal : local }) });
    h.paste(`${image}\n![second](${second})`);
    h.type("during ");
    h.download.resolve([result(), { ...result(second), filename: "second.png" }]);
    await settle();
    const localized = `before during ${localizedImage}\n![second](${secondLocal})`;
    expect(h.text()).toBe(localized);
    h.type(" after");
    for (let round = 0; round < 3; round++) {
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(localized);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe("before during ");
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe("before ");
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe("before during ");
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(localized);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(localized + " after");
    }
  });

  test("undoing a localized paste restores the replaced selection and never leaves local URL fragments", async () => {
    const h = harness("before ORIGINAL after", { anchor: 15, head: 7 });
    h.paste();
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(`before ${localizedImage} after`);
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe("before ORIGINAL after");
    expect(h.view.state.selection.main.anchor).toBe(15);
    expect(h.view.state.selection.main.head).toBe(7);
    expect(redo(h.view)).toBe(true);
    expect(h.text()).toBe(`before ${localizedImage} after`);
  });

  test("later typing or editing/deleting a local URL supports undo edit, undo paste and redo twice", async () => {
    for (const edit of [
      h => h.type(" later typing"),
      h => { const from = h.text().indexOf(local); h.edit({ from, to: from + local.length, insert: "changed" }); },
      h => { const from = h.text().indexOf(local); h.edit({ from, to: from + local.length }); },
    ]) {
      const h = harness();
      h.paste();
      h.download.resolve([result()]);
      await settle();
      const localized = h.text();
      edit(h);
      const edited = h.text();
      for (let round = 0; round < 3; round++) {
        expect(undo(h.view)).toBe(true);
        expect(h.text()).toBe(localized);
        expect(undo(h.view)).toBe(true);
        expect(h.text()).toBe("");
        expect(redo(h.view)).toBe(true);
        expect(h.text()).toBe(localized);
        expect(redo(h.view)).toBe(true);
        expect(h.text()).toBe(edited);
      }
    }
  });

  test("two pending pastes completing in reverse order undo independently in completion order", async () => {
    const doc = "left \nright ";
    const h = harness(doc, { anchor: 5 });
    const otherDownload = defer();
    expect(h.paste()).toBe(true);
    h.select({ anchor: doc.length });
    expect(pasteOfflineMarkdownImages(h.view, `![two](${second})`, {
      ...h.options, download: () => otherDownload.promise, upload: async () => ({ url: secondLocal }),
    })).toBe(true);
    expect(h.text()).toBe(doc);
    expect(h.pending().pastes).toHaveLength(2);
    otherDownload.resolve([result(second)]);
    await settle();
    const secondOnly = doc + `![two](${secondLocal})`;
    expect(h.text()).toBe(secondOnly);
    h.download.resolve([result()]);
    await settle();
    const both = `left ${localizedImage}\nright ![two](${secondLocal})`;
    expect(h.text()).toBe(both);
    expect(h.pending().pastes).toEqual([]);
    for (let round = 0; round < 3; round++) {
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(secondOnly);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(doc);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(secondOnly);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(both);
    }
    expect(h.calls.persisted).toEqual([secondOnly, both]);
  });
});

describe("manual Markdown image localization", () => {
  test("localizes in place as one independently undoable edit while preserving concurrent typing", async () => {
    const h = harness(image);
    expect(h.localize()).toBe(true);
    expect(h.localize()).toBe(false);
    h.type(" continued");
    h.download.resolve([result()]);
    await settle();
    const localized = localizedImage + " continued";
    expect(h.text()).toBe(localized);
    const changes = h.calls.transactions.filter(transaction => transaction.docChanged);
    expect(changes).toHaveLength(2);
    expect(changes[1].annotation(Transaction.addToHistory)).not.toBe(false);
    h.type(" later");
    for (let round = 0; round < 3; round++) {
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(localized);
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(image + " continued");
      expect(undo(h.view)).toBe(true);
      expect(h.text()).toBe(image);
      expect(redo(h.view)).toBe(true);
      expect(redo(h.view)).toBe(true);
      expect(redo(h.view)).toBe(true);
      expect(h.text()).toBe(localized + " later");
    }
  });

  test("tracks positions and edited captions while atomically converting two distinct existing URLs", async () => {
    const uploading = defer();
    const h = harness(`${image}\n![two](${second})`);
    const files = [];
    h.options.upload = async file => { files.push(file.name); return file.name === "second.png" ? uploading.promise : { url: local }; };
    h.localize();
    h.edit({ from: 0, insert: "prefix " });
    const caption = h.text().indexOf("caption");
    h.edit({ from: caption, to: caption + 7, insert: "new caption" });
    h.download.resolve([result(), { ...result(second), filename: "second.png" }]);
    await settle();
    expect(files).toEqual(["image.png", "second.png"]);
    expect(h.text()).toBe(`prefix ${image.replace("caption", "new caption")}\n![two](${second})`);
    const beforeCommit = h.calls.changes.length;
    uploading.resolve({ url: secondLocal });
    await settle();
    expect(h.text()).toBe(`prefix ${localizedImage.replace("caption", "new caption")}\n![two](${secondLocal})`);
    expect(h.calls.changes).toHaveLength(beforeCommit + 1);
    expect(h.calls.persisted).toEqual([h.text()]);
  });

  test("does not revive deleted images, changed URLs or newly protected code examples", async () => {
    for (const edit of [
      h => h.edit({ from: 0, to: h.text().length }),
      h => { const from = h.text().indexOf(remote); h.edit({ from, to: from + remote.length, insert: second }); },
      h => h.edit([{ from: 0, insert: "`" }, { from: h.text().length, insert: "`" }]),
    ]) {
      const h = harness(image);
      h.localize();
      edit(h);
      const expected = h.text();
      h.download.resolve([result()]);
      await settle();
      expect(h.text()).toBe(expected);
      expect(h.calls.upload).toEqual([]);
      expect(h.calls.persisted).toEqual([]);
      expect(h.pending().images).toEqual([]);
    }
  });

  test("changing an image URL then undoing the edit leaves that manual import canceled", async () => {
    const h = harness(image);
    h.localize();
    const from = h.text().indexOf(remote);
    h.edit({ from, to: from + remote.length, insert: second });
    expect(undo(h.view)).toBe(true);
    expect(h.text()).toBe(image);
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(image);
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("revalidates changed reference definitions and preserves ordinary links", async () => {
    const doc = `![x][id] [ordinary][id]\n\n[id]: ${remote}`;
    const h = harness(doc);
    h.localize();
    const from = h.text().indexOf(remote);
    h.edit({ from, to: from + remote.length, insert: second });
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(doc.replace(remote, second));
    expect(h.calls.upload).toEqual([]);
    expect(h.calls.persisted).toEqual([]);
  });

  test("does not overwrite a manual image URL changed during upload and releases the import", async () => {
    const uploading = defer();
    const h = harness(image, undefined, { upload: () => uploading.promise });
    h.localize();
    h.download.resolve([result()]);
    await settle();
    const from = h.text().indexOf(remote);
    h.edit({ from, to: from + remote.length, insert: second });
    uploading.resolve({ url: local });
    await settle();
    expect(h.text()).toBe(image.replace(remote, second));
    expect(h.calls.persisted).toEqual([]);
    expect(h.calls.imported).toBe(0);
    expect(h.calls.released).toBe(1);
  });

  test("temporary current=false always clears tracking so returning to the note can retry manual localization", async () => {
    const h = harness(image);
    expect(h.localize()).toBe(true);
    h.leave();
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(image);
    expect(h.pending().images).toEqual([]);
    expect(h.calls.upload).toEqual([]);
    h.returnToNote();
    expect(h.localize()).toBe(true);
    await settle();
    expect(h.calls.download).toEqual([[remote], [remote]]);
    expect(h.text()).toBe(localizedImage);
    expect(h.calls.persisted).toEqual([localizedImage]);
    expect(h.calls.imported).toBe(1);
    expect(h.pending().images).toEqual([]);
  });

  test("failed manual localization leaves the existing source and native history untouched", async () => {
    for (const rejected of [false, true]) {
      const h = harness(image);
      h.localize();
      if (rejected) h.download.reject(new Error("download failed"));
      else h.download.resolve([{ url: remote, error: "network" }]);
      await settle();
      expect(h.text()).toBe(image);
      expect(h.calls.changes).toEqual([]);
      expect(h.calls.persisted).toEqual([]);
      expect(h.calls.states.at(-1)).toBe("error");
      expect(h.calls.imported).toBe(0);
      expect(undo(h.view)).toBe(false);
      expect(h.pending().images).toHaveLength(1);
    }
  });

  test("returns false without side effects when the note contains no actual HTTPS image", () => {
    for (const doc of ["text only", `[ordinary](${remote})`, `![local](${local})`, `\`\`\`md\n${image}\n\`\`\``]) {
      const h = harness(doc);
      expect(h.localize()).toBe(false);
      expect(h.text()).toBe(doc);
      expect(h.calls.download).toEqual([]);
      expect(h.calls.transactions).toEqual([]);
    }
  });
});

describe("source selection preservation", () => {
  test("keeps a cursor moved away from the waiting target instead of stealing it on completion", async () => {
    const h = harness("before after", { anchor: 7 });
    h.paste();
    h.select({ anchor: 0 });
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(`before ${localizedImage}after`);
    expect(h.view.state.selection.main.anchor).toBe(0);
    expect(h.view.state.selection.main.head).toBe(0);
  });

  test("preserves a different selection made while waiting for a selected-target paste", async () => {
    const h = harness("AA ORIGINAL ZZ", { anchor: 3, head: 11 });
    h.paste();
    h.select({ anchor: 2, head: 0 });
    h.download.resolve([result()]);
    await settle();
    expect(h.text()).toBe(`AA ${localizedImage} ZZ`);
    expect(h.view.state.selection.main.anchor).toBe(2);
    expect(h.view.state.selection.main.head).toBe(0);
    expect(h.view.state.sliceDoc(0, 2)).toBe("AA");
  });

  test("manual localization maps both cursor and reversed selection without changing the selected surrounding text", async () => {
    const doc = `prefix ${image} suffix`;
    for (const selection of [{ anchor: 2 }, { anchor: doc.length, head: doc.length - 6 }]) {
      const h = harness(doc, selection);
      const originalSelection = h.view.state.selection.main;
      const selected = h.view.state.sliceDoc(originalSelection.from, originalSelection.to);
      h.localize();
      h.download.resolve([result()]);
      await settle();
      expect(h.text()).toBe(`prefix ${localizedImage} suffix`);
      const after = h.view.state.selection.main;
      expect(h.view.state.sliceDoc(after.from, after.to)).toBe(selected);
      expect(after.empty).toBe(originalSelection.empty);
      expect(after.anchor > after.head).toBe(originalSelection.anchor > originalSelection.head);
      if (originalSelection.empty) expect(after.head).toBe(originalSelection.head);
      else expect(after.anchor).toBe(h.text().length);
    }
  });
});
