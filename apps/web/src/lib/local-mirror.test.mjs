import { afterEach, describe, expect, test } from "bun:test";
import { NotebookNotEmptyError } from "./notebook-delete.ts";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const { localDb } = await import("./local-db.ts");
const {
  clearLocalListCache,
  getLocalListCacheStats,
  getOrLoadLocalListCache,
  LOCAL_LIST_CACHE_LIMITS,
} = await import("./local-list-cache.ts");
const {
  createLocalDataScope,
  clearLocalScope,
  createLocalMemo,
  getLocalMemo,
  listLocalTemplates,
  listLocalTags,
  listLocalNotebooks,
  listLocalMemos,
  putLocalTemplate,
  putLocalMemo,
  putLocalMemoUpdate,
  applyLocalTagRename,
  applyLocalMemoMove,
  applyLocalMemoPin,
  applyLocalMemoDeleteBatch,
  applyLocalEmptyTrash,
  updateLocalNotebook,
  getLocalNotebook,
  deleteLocalNotebook,
  deleteLocalNotebookTree,
  putLocalNotebook,
  reconcileLocalNotebooks,
  mergeLocalMemos,
  putLocalMemoRevisions,
  listLocalMemoRevisions,
  getLocalMemoRevision,
  putLocalResource,
  createLocalResource,
  listLocalResources,
  listLocalMemoIdMappings,
  observeLocalMemoIdMappings,
  replaceLocalResources,
  remapLocalDraftMemoId,
  replaceLocalMemoId,
  hasLocalSyncCursorRewound,
  syncLocalMirror,
} = await import("./local-mirror.ts");
const { api } = await import("./api.ts");
const { getCachedLocalResourceBytes } = await import("./local-resource-cache.ts");

afterEach(async () => {
  await localDb.transaction(
    "rw",
    [localDb.drafts, localDb.syncQueue, localDb.notebooks, localDb.memos, localDb.templates, localDb.revisions, localDb.resources, localDb.syncMeta, localDb.idMappings],
    async () => {
      await Promise.all([
        localDb.drafts.clear(),
        localDb.syncQueue.clear(),
        localDb.notebooks.clear(),
        localDb.memos.clear(),
        localDb.templates.clear(),
        localDb.revisions.clear(),
        localDb.resources.clear(),
        localDb.syncMeta.clear(),
        localDb.idMappings.clear(),
      ]);
    },
  );
  clearLocalListCache();
}, 300_000);

describe("local mirror", () => {
  test("records a durable mapping when a new memo receives its remote id", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const localMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "New note" });
    const remoteMemo = {
      ...localMemo,
      id: "memo-remote",
      revision: 1,
      contentHash: "remote-hash",
    };

    await replaceLocalMemoId(scope, localMemo.id, remoteMemo);

    expect(await listLocalMemoIdMappings(scope)).toEqual(new Map([[localMemo.id, remoteMemo.id]]));
  });

  test("observes a new memo id mapping so another live workspace can recover", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const localMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "New note" });
    const remoteMemo = {
      ...localMemo,
      id: "memo-remote",
      revision: 1,
      contentHash: "remote-hash",
    };
    const observedMapping = new Promise((resolve) => {
      const unsubscribe = observeLocalMemoIdMappings(scope, (mappings) => {
        if (mappings.get(localMemo.id) !== remoteMemo.id) return;
        unsubscribe();
        resolve(mappings);
      });
    });

    await replaceLocalMemoId(scope, localMemo.id, remoteMemo);

    expect(await observedMapping).toEqual(new Map([[localMemo.id, remoteMemo.id]]));
  });

  test("clears cached data, drafts, and pending changes for a reset scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const otherScope = createLocalDataScope("https://notes.example.org", "user-2");
    const scopedMemo = await createLocalMemo(scope, { notebookId: "demo-notebook", title: "Changed demo note" });
    const otherMemo = await createLocalMemo(otherScope, { notebookId: "private-notebook", title: "Keep me" });
    await localDb.drafts.bulkPut([
      { memoId: scopedMemo.id, title: "Demo draft", contentJson: { type: "doc", content: [] }, tagsText: "", updatedAt: "2026-01-01T00:00:00.000Z" },
      { memoId: otherMemo.id, title: "Private draft", contentJson: { type: "doc", content: [] }, tagsText: "", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    await localDb.syncQueue.bulkPut([
      {
        id: `memo.update:${scopedMemo.id}`,
        kind: "memo.update",
        scope,
        memoId: scopedMemo.id,
        status: "pending",
        payload: {},
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        claimId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: `memo.update:${otherMemo.id}`,
        kind: "memo.update",
        scope: otherScope,
        memoId: otherMemo.id,
        status: "pending",
        payload: {},
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        claimId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    await clearLocalScope(scope);

    expect(await getLocalMemo(scope, scopedMemo.id)).toBeNull();
    expect(await localDb.drafts.get(scopedMemo.id)).toBeUndefined();
    expect(await localDb.syncQueue.get(`memo.update:${scopedMemo.id}`)).toBeUndefined();
    expect(await getLocalMemo(otherScope, otherMemo.id)).not.toBeNull();
    expect(await localDb.drafts.get(otherMemo.id)).toBeDefined();
    expect(await localDb.syncQueue.get(`memo.update:${otherMemo.id}`)).toBeDefined();
  });

  test("rebuilds the browser mirror when the server change cursor rewinds", () => {
    expect(hasLocalSyncCursorRewound(42, 7)).toBe(true);
    expect(hasLocalSyncCursorRewound(42, 42)).toBe(false);
    expect(hasLocalSyncCursorRewound(42, 64)).toBe(false);
    expect(hasLocalSyncCursorRewound(42)).toBe(false);
  });

  test("replaces stale IndexedDB data after the server change log is reset", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await createLocalMemo(scope, { notebookId: "old-notebook", title: "Stale cached note" });
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "42", updatedAt: "2026-01-01T00:00:00.000Z" },
      { scope, key: "identity", value: "same-workspace", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const originalSyncChanges = api.syncChanges;
    const originalSyncBootstrap = api.syncBootstrap;
    api.syncChanges = async () => ({
      changes: [],
      cursor: 42,
      hasMore: false,
      serverCursor: 7,
      syncIdentity: "same-workspace",
    });
    api.syncBootstrap = async () => ({
      notebooks: [],
      memos: [],
      snapshotCursor: 7,
      syncIdentity: "same-workspace",
      totalCount: 0,
      nextAfterId: null,
    });

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: true, changed: 0 });
      expect((await listLocalMemos(scope, {})).totalCount).toBe(0);
      expect((await localDb.syncMeta.get([scope, "cursor"]))?.value).toBe("7");
    } finally {
      api.syncChanges = originalSyncChanges;
      api.syncBootstrap = originalSyncBootstrap;
    }
  });

  test("keeps the newest draft when memo ids are remapped more than once", async () => {
    await localDb.drafts.put({
      memoId: "local-memo",
      title: "Older draft",
      tagsText: "",
      contentJson: { type: "doc", content: [] },
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await localDb.drafts.put({
      memoId: "remote-memo",
      title: "Newer draft",
      tagsText: "",
      contentJson: { type: "doc", content: [] },
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    await remapLocalDraftMemoId("local-memo", "remote-memo");

    expect(await localDb.drafts.get("local-memo")).toBeUndefined();
    expect(await localDb.drafts.get("remote-memo")).toMatchObject({ title: "Newer draft" });
  });

  test("creates and lists a memo without a network request", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, {
      notebookId: "nb-inbox",
      title: "Local note",
      contentMarkdown: "Hello local first",
      tags: ["draft"],
    });

    const result = await listLocalMemos(scope, { notebookId: "nb-inbox" });
    expect(result.totalCount).toBe(1);
    expect(result.memos[0]?.id).toBe(memo.id);
    expect(result.memos[0]?.excerpt).toContain("Hello local first");
  });

  test("filters local memos by an exact tag across notebooks", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const expected = await createLocalMemo(scope, { notebookId: "nb-a", tags: ["Demo"] });
    await createLocalMemo(scope, { notebookId: "nb-b", tags: ["demo-extra"] });
    await createLocalMemo(scope, { notebookId: "nb-b", title: "Demo without tag" });

    const result = await listLocalMemos(scope, { tag: "demo" });

    expect(result.totalCount).toBe(1);
    expect(result.memos.map((memo) => memo.id)).toEqual([expected.id]);
  });

  test("puts pinned notes first before paginating each active list sort", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const pinned = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Middle" });
    await putLocalMemo(scope, { ...pinned, createdAt: "2020-01-01T00:00:00.000Z" });
    const alpha = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Alpha" });
    const zulu = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Zulu" });
    await applyLocalMemoPin(scope, [pinned.id], true);

    for (const sort of ["updated-desc", "created-desc", "title-asc", "title-desc"]) {
      const first = await listLocalMemos(scope, { sort, limit: 1 });
      expect(first.memos.map((memo) => memo.id)).toEqual([pinned.id]);
      expect(first.nextCursor).toBe("1");
      const rest = await listLocalMemos(scope, { sort, offset: Number(first.nextCursor) });
      const restIds = rest.memos.map((memo) => memo.id);
      if (sort === "title-asc") expect(restIds).toEqual([alpha.id, zulu.id]);
      else if (sort === "title-desc") expect(restIds).toEqual([zulu.id, alpha.id]);
      else expect(restIds.sort()).toEqual([alpha.id, zulu.id].sort());
    }
  });

  test("updates local content and preserves the memo identity", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox" });
    const updated = await putLocalMemoUpdate(scope, memo, {
      title: "Updated locally",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Changed" }] }] },
      tags: ["updated"],
    });

    expect(updated.id).toBe(memo.id);
    expect((await getLocalMemo(scope, memo.id))?.title).toBe("Updated locally");
    expect((await getLocalMemo(scope, memo.id))?.tags).toEqual(["updated"]);
    expect((await getLocalMemo(scope, memo.id))?.contentMarkdown).toContain("Changed");
  });

  test("caches templates inside the same local data scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalTemplate(scope, {
      id: "template-1",
      name: "Daily note",
      description: null,
      title: "Daily",
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "# Daily",
      tags: ["journal"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect((await listLocalTemplates(scope)).templates[0]?.id).toBe("template-1");
  });

  test("derives tags from the local memo mirror", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await createLocalMemo(scope, { notebookId: "nb-inbox", tags: ["offline", "offline"] });
    expect((await listLocalTags(scope)).tags).toEqual([{ name: "offline", memoCount: 1, updatedAt: expect.any(String) }]);
  });

  test("applies batch mutations to the local mirror immediately", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", tags: ["old"] });
    const second = await createLocalMemo(scope, { notebookId: "inbox" });
    expect(await applyLocalTagRename(scope, "old", "new")).toBe(1);
    expect(await applyLocalMemoMove(scope, [first.id, second.id], "archive")).toBe(2);
    expect(await applyLocalMemoPin(scope, [first.id], true)).toBe(1);
    expect((await getLocalMemo(scope, first.id))?.tags).toEqual(["new"]);
    expect((await getLocalMemo(scope, first.id))?.notebookId).toBe("archive");
    expect((await getLocalMemo(scope, first.id))?.isPinned).toBe(true);
  });

  test("deletes and empties trash locally without waiting for the API", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const activeMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "Keep me" });
    const trashedMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "Delete me" });
    expect(await applyLocalMemoDeleteBatch(scope, [trashedMemo.id])).toBe(1);
    expect((await getLocalMemo(scope, trashedMemo.id))?.isDeleted).toBe(true);
    expect(await applyLocalEmptyTrash(scope)).toBe(1);
    expect(await getLocalMemo(scope, trashedMemo.id)).toBeNull();
    expect(await applyLocalEmptyTrash(scope)).toBe(0);
    expect((await getLocalMemo(scope, activeMemo.id))?.title).toBe("Keep me");
  });

  test("treats empty batch selections as no-ops", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox", title: "Keep me", tags: ["old"] });

    expect(await applyLocalMemoMove(scope, [], "archive")).toBe(0);
    expect(await applyLocalMemoPin(scope, [], true)).toBe(0);
    expect(await applyLocalMemoDeleteBatch(scope, [])).toBe(0);
    expect(await applyLocalMemoDeleteBatch(scope, [], true)).toBe(0);
    expect(await applyLocalTagRename(scope, "missing", "new")).toBe(0);

    expect(await getLocalMemo(scope, memo.id)).toMatchObject({
      notebookId: "inbox",
      isPinned: false,
      isDeleted: false,
      tags: ["old"],
    });
  });

  test("updates and removes notebooks in the local mirror immediately", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalNotebook(scope, {
      id: "notebook-1",
      parentId: null,
      name: "Inbox",
      slug: "inbox",
      icon: null,
      color: null,
      sortOrder: 0,
      memoCount: 0,
      lastMemoUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect((await updateLocalNotebook(scope, "notebook-1", { name: "Archive" }))?.name).toBe("Archive");
    expect((await getLocalNotebook(scope, "notebook-1"))?.name).toBe("Archive");
    expect(await deleteLocalNotebook(scope, "notebook-1")).toBe(true);
    expect(await getLocalNotebook(scope, "notebook-1")).toBeNull();
  });

  test("deletes an empty notebook subtree and refuses one that still has notes", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const notebook = (id, parentId, name) => putLocalNotebook(scope, {
      id,
      parentId,
      name,
      slug: null,
      icon: null,
      color: null,
      sortOrder: 0,
      memoCount: 0,
      lastMemoUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await notebook("exam", null, "注册考试");
    await notebook("law", "exam", "法律法规");
    await notebook("history", "exam", "建筑史");
    await notebook("games", null, "游戏");

    const deletedIds = await deleteLocalNotebookTree(scope, "exam");
    expect(new Set(deletedIds)).toEqual(new Set(["law", "history", "exam"]));
    expect(deletedIds.at(-1)).toBe("exam");
    expect(await getLocalNotebook(scope, "exam")).toBeNull();
    expect(await getLocalNotebook(scope, "law")).toBeNull();
    expect(await getLocalNotebook(scope, "history")).toBeNull();
    expect(await getLocalNotebook(scope, "games")).not.toBeNull();

    await notebook("blocked", null, "仍有笔记");
    await notebook("blocked-child", "blocked", "子笔记本");
    await createLocalMemo(scope, { notebookId: "blocked-child", title: "还在", tags: [] });
    await expect(deleteLocalNotebookTree(scope, "blocked")).rejects.toBeInstanceOf(NotebookNotEmptyError);
    expect(await getLocalNotebook(scope, "blocked")).not.toBeNull();
    expect(await getLocalNotebook(scope, "blocked-child")).not.toBeNull();
  });

  test("does not restore a notebook that is waiting to be deleted", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const notebook = (id, parentId, name) => ({
      id,
      parentId,
      name,
      slug: null,
      icon: null,
      color: null,
      sortOrder: 0,
      memoCount: 0,
      lastMemoUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await putLocalNotebook(scope, notebook("exam", null, "注册考试"));
    await putLocalNotebook(scope, notebook("law", "exam", "法律法规"));
    await putLocalNotebook(scope, notebook("local_new", null, "未同步"));

    await reconcileLocalNotebooks(
      scope,
      [notebook("exam", null, "注册考试"), notebook("law", "exam", "法律法规"), notebook("games", null, "游戏")],
      new Set(["exam", "law"]),
      new Set(["local_new"]),
      new Set(),
    );

    expect(await getLocalNotebook(scope, "exam")).toBeNull();
    expect(await getLocalNotebook(scope, "law")).toBeNull();
    expect(await getLocalNotebook(scope, "local_new")).not.toBeNull();
    expect((await getLocalNotebook(scope, "games"))?.name).toBe("游戏");
  });

  test("merges memos locally and marks source notes as deleted", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", title: "First", contentMarkdown: "one", tags: ["a"] });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second", contentMarkdown: "two", tags: ["b"] });
    const merged = await mergeLocalMemos(scope, { memoIds: [first.id, second.id], title: "Merged" });
    expect(merged?.title).toBe("Merged");
    expect(merged?.contentMarkdown).toContain("one");
    expect(merged?.contentMarkdown).toContain("two");
    expect(merged?.contentMarkdown).toContain("edgeever:merge-divider");
    expect(merged?.contentJson?.content?.some((node) => node.type === "edgeeverMergeDivider")).toBe(true);
    expect(merged?.sourceMemoIds).toEqual([first.id, second.id]);
    expect((await getLocalMemo(scope, first.id))?.isDeleted).toBe(true);
    expect((await getLocalMemo(scope, second.id))?.mergedIntoMemoId).toBe(merged?.id);
  });

  test("uses a custom source title when the first merged memo is untitled", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const untitled = await createLocalMemo(scope, { notebookId: "inbox", title: "无标题笔记", contentMarkdown: "one" });
    const titled = await createLocalMemo(scope, { notebookId: "inbox", title: "手动设置的标题", contentMarkdown: "two" });

    const merged = await mergeLocalMemos(scope, { memoIds: [untitled.id, titled.id] });

    expect(merged?.title).toBe("手动设置的标题");
  });

  test("recovers rich content when source Markdown copies are empty", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", title: "First" });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second" });
    first.contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "第一篇真实正文" }] }] };
    first.contentText = "第一篇真实正文";
    second.contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "第二篇真实正文" }] }] };
    second.contentText = "第二篇真实正文";
    await putLocalMemo(scope, first);
    await putLocalMemo(scope, second);

    const merged = await mergeLocalMemos(scope, { memoIds: [first.id, second.id] });

    expect(merged?.contentMarkdown).toContain("第一篇真实正文");
    expect(merged?.contentMarkdown).toContain("第二篇真实正文");
    expect(merged?.contentText).toContain("第一篇真实正文");
    expect((await getLocalMemo(scope, first.id))?.isDeleted).toBe(true);
  });

  test("cancels a merge before deleting sources when cached content is inconsistent", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const unsafe = await createLocalMemo(scope, { notebookId: "inbox", title: "Unsafe" });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second", contentMarkdown: "正常正文" });
    unsafe.contentText = "缓存声称这里有正文";
    await putLocalMemo(scope, unsafe);

    await expect(mergeLocalMemos(scope, { memoIds: [unsafe.id, second.id] }))
      .rejects.toThrow("Merge was cancelled");
    expect((await getLocalMemo(scope, unsafe.id))?.isDeleted).toBe(false);
    expect((await getLocalMemo(scope, second.id))?.isDeleted).toBe(false);
  });

  test("caches memo revisions by account scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    const revision = {
      id: "revision-local-1",
      memoId: memo.id,
      revision: 1,
      title: "Old title",
      tags: ["old"],
      contentMarkdown: "old body",
      contentText: "old body",
      contentHash: "hash",
      createdBy: "user-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await putLocalMemoRevisions(scope, [revision]);
    expect((await listLocalMemoRevisions(scope, memo.id)).revisions[0]?.id).toBe(revision.id);
    expect((await getLocalMemoRevision(scope, memo.id, revision.id))?.contentMarkdown).toBe("old body");
  });

  test("caches resource metadata without storing resource bytes", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalResource(scope, {
      id: "resource-1",
      memoId: "memo-1",
      originalMemoId: null,
      kind: "attachment",
      mimeType: "text/plain",
      filename: "readme.txt",
      byteSize: 12,
      sha256: "hash",
      width: null,
      height: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      url: "/api/v1/resources/resource-1/blob",
      memoTitle: "Memo",
      memoExcerpt: "Excerpt",
      memoDeleted: false,
    });
    const result = await listLocalResources(scope);
    expect(result.resources[0]?.filename).toBe("readme.txt");
    expect(result.summary).toEqual({ totalCount: 1, totalBytes: 12, imageCount: 0, attachmentCount: 1 });
  });

  test("stages resource bytes for offline upload", async () => {
    const previousCaches = globalThis.caches;
    const entries = new Map();
    globalThis.caches = {
      open: async () => ({
        put: async (key, response) => entries.set(key, response),
        match: async (key) => entries.get(key) ?? undefined,
        delete: async (key) => entries.delete(key),
      }),
    };
    try {
      const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
      const resource = await createLocalResource(scope, "memo-1", new File(["offline bytes"], "offline.txt", { type: "text/plain" }));
      const cached = await getCachedLocalResourceBytes(resource.url);
      expect(resource.id).toStartWith("local_resource_");
      expect(await cached?.text()).toBe("offline bytes");
      expect((await listLocalResources(scope)).resources[0]?.url).toBe(resource.url);
      await replaceLocalResources(scope, []);
      expect((await listLocalResources(scope)).resources[0]?.id).toBe(resource.id);
    } finally {
      globalThis.caches = previousCaches;
    }
  });

  test("returns isolated memo summary arrays without allowing callers to mutate cached rows", async () => {
    const scope = createLocalDataScope("https://clone-cache.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-cache", title: "Cached summary", tags: ["safe"] });
    const first = await listLocalMemos(scope, {});
    first.memos[0].tags.push("caller mutation");
    first.memos[0].title = "caller mutation";

    const second = await listLocalMemos(scope, {});
    expect(second.memos[0]?.title).toBe(memo.title);
    expect(second.memos[0]?.tags).toEqual(["safe"]);
  });

  test("reuses one cold IndexedDB scan for all pages of ten thousand long-body notes", async () => {
    const startedAt = Date.now();
    const scope = createLocalDataScope("https://large-list.example.org", "user-1");
    const body = "长正文内容".repeat(410);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const memos = Array.from({ length: 10_000 }, (_, index) => ({
      scope,
      id: `memo-${String(index).padStart(5, "0")}`,
      notebookId: "nb-large",
      title: `Note ${index}`,
      excerpt: "A short excerpt",
      tags: [],
      isPinned: false,
      isArchived: false,
      isDeleted: false,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      contentJson: { type: "doc", content: [] },
      contentMarkdown: body,
      contentText: body,
      contentHash: "hash",
      sourceMemoIds: [],
      mergeSourceCount: 0,
      mergedIntoMemoId: null,
    }));
    await localDb.memos.bulkPut(memos);
    console.info(`[local-list-cache-budget] fixture insert ${Date.now() - startedAt}ms`);

    let readCount = 0;
    let bodyCharactersRead = 0;
    const countMemoRead = (memo) => {
      readCount += 1;
      bodyCharactersRead += memo.contentMarkdown.length + memo.contentText.length;
      return memo;
    };
    localDb.memos.hook("reading").subscribe(countMemoRead);
    try {
      const coldStartedAt = Date.now();
      const pages = [];
      for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
        pages.push(await listLocalMemos(scope, {
          sort: "updated-desc",
          offset: pageNumber * 100,
          limit: 100,
          includeTotal: pageNumber === 0,
        }));
        if (pageNumber === 0) {
          console.info(`[local-list-cache-budget] cold list ${Date.now() - coldStartedAt}ms; cache=${JSON.stringify(getLocalListCacheStats())}`);
        }
      }
      console.info(`[local-list-cache-budget] all 100 pages ${Date.now() - coldStartedAt}ms; reads=${readCount}; bodyChars=${bodyCharactersRead}; cache=${JSON.stringify(getLocalListCacheStats())}`);

      expect(pages).toHaveLength(100);
      expect(pages[0]?.memos).toHaveLength(100);
      expect(pages[99]?.memos).toHaveLength(100);
      expect(pages[0]?.totalCount).toBe(10_000);
      expect(pages[1]?.totalCount).toBeUndefined();
      expect(readCount).toBe(10_000);
      expect(readCount).toBeLessThan(10_000 * pages.length);
      expect(readCount).toBeLessThanOrEqual(10_000 + pages.length);
      expect(bodyCharactersRead).toBe(10_000 * body.length * 2);
      expect(getLocalListCacheStats().entryCount).toBe(1);
    } finally {
      localDb.memos.hook("reading").unsubscribe(countMemoRead);
      const cleanupStartedAt = Date.now();
      await localDb.memos.clear();
      console.info(`[local-list-cache-budget] fixture cleanup ${Date.now() - cleanupStartedAt}ms; total=${Date.now() - startedAt}ms`);
    }
  }, 300_000);

  test("keeps cumulative reads bounded when ten thousand long titles exceed the summary cache budget", async () => {
    const scope = createLocalDataScope("https://oversized-list.example.org", "user-1");
    const template = await createLocalMemo(scope, { notebookId: "nb-large" });
    await localDb.memos.delete([scope, template.id]);
    const body = "代表性离线正文".repeat(256);
    const title = "从其他笔记应用导入的长标题".repeat(40);
    await localDb.memos.bulkPut(Array.from({ length: 10_000 }, (_, index) => ({
      ...template,
      scope,
      id: `memo-${String(index).padStart(5, "0")}`,
      title: `${title} ${index}`,
      excerpt: body.slice(0, 160),
      contentMarkdown: body,
      contentText: body,
    })));
    let reads = 0;
    let bodyCharacters = 0;
    const countRead = (memo) => {
      reads += 1;
      bodyCharacters += memo.contentMarkdown.length + memo.contentText.length;
      return memo;
    };
    localDb.memos.hook("reading").subscribe(countRead);
    try {
      const pages = [];
      for (let offset = 0; offset < 300; offset += 100) {
        pages.push(await listLocalMemos(scope, { offset, limit: 100 }));
        console.info(`[oversized-local-list] pages=${pages.length}; reads=${reads}; bodyChars=${bodyCharacters}; cache=${JSON.stringify(getLocalListCacheStats())}`);
      }
      expect(pages.map((page) => page.totalCount)).toEqual([10_000, 10_000, 10_000]);
      expect(new Set(pages.flatMap((page) => page.memos.map((memo) => memo.id))).size).toBe(300);
      expect(reads).toBeLessThanOrEqual(10_000 + 300);
      expect(bodyCharacters).toBeLessThanOrEqual((10_000 + 300) * body.length * 2);
    } finally {
      localDb.memos.hook("reading").unsubscribe(countRead);
    }
  }, 300_000);

  test("invalidates memo summaries after committed writes from another Dexie connection", async () => {
    const scope = createLocalDataScope("https://cache-mutation.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-cache", title: "Before" });
    expect((await listLocalMemos(scope, {})).memos[0]?.title).toBe("Before");

    const Dexie = (await import("dexie")).default;
    const otherConnection = new Dexie(localDb.name);
    otherConnection.version(6).stores({ memos: "[scope+id], scope" });
    try {
      await otherConnection.table("memos").put({ ...memo, scope, title: "After" });
      expect((await listLocalMemos(scope, {})).memos[0]?.title).toBe("After");
    } finally {
      otherConnection.close();
    }
  });

  test("keeps list caches isolated by scope and aggregates only notebook counts and timestamps", async () => {
    const scope = createLocalDataScope("https://scope-cache.example.org", "user-1");
    const otherScope = createLocalDataScope("https://scope-cache.example.org", "user-2");
    await createLocalMemo(scope, { notebookId: "nb-scope", title: "Account one" });
    await createLocalMemo(otherScope, { notebookId: "nb-scope", title: "Account two" });
    await putLocalNotebook(scope, {
      id: "nb-scope",
      parentId: null,
      name: "Scoped notebook",
      slug: null,
      icon: null,
      color: null,
      sortOrder: 0,
      memoCount: 0,
      lastMemoUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const one = await listLocalMemos(scope, {});
    const two = await listLocalMemos(otherScope, {});
    const notebooks = await listLocalNotebooks(scope);

    expect(one.memos.map((memo) => memo.title)).toEqual(["Account one"]);
    expect(two.memos.map((memo) => memo.title)).toEqual(["Account two"]);
    expect(notebooks.notebooks[0]).toMatchObject({ memoCount: 1, lastMemoUpdatedAt: expect.any(String) });
    expect(getLocalListCacheStats().keys.some((key) => key.startsWith("notebook-aggregates:"))).toBe(true);
  });

  test("bypasses cached summaries during transactions and preserves valid cache on rollback", async () => {
    const scope = createLocalDataScope("https://transaction-cache.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-cache", title: "Committed" });
    expect((await listLocalMemos(scope, {})).memos[0]?.title).toBe("Committed");

    await expect(Promise.resolve(localDb.transaction("rw", localDb.memos, async () => {
      await localDb.memos.put({ ...memo, scope, title: "Uncommitted" });
      expect((await listLocalMemos(scope, {})).memos[0]?.title).toBe("Uncommitted");
      throw new Error("rollback");
    }))).rejects.toThrow("rollback");

    expect((await listLocalMemos(scope, {})).memos[0]?.title).toBe("Committed");
    expect(getLocalListCacheStats().entryCount).toBe(1);
  });

  test("bounds the LRU by entry count and declines oversized list entries", async () => {
    const load = (id) => getOrLoadLocalListCache(id, async () => [{ id }]);
    await load("key-0");
    await load("key-1");
    await load("key-0");
    for (let index = 2; index <= LOCAL_LIST_CACHE_LIMITS.maxEntries; index += 1) await load(`key-${index}`);

    expect(getLocalListCacheStats().entryCount).toBe(LOCAL_LIST_CACHE_LIMITS.maxEntries);
    expect(getLocalListCacheStats().keys).toContain("key-0");
    expect(getLocalListCacheStats().keys).not.toContain("key-1");

    const tooLarge = "x".repeat(Math.ceil(LOCAL_LIST_CACHE_LIMITS.maxEntryEstimatedBytes / 2));
    await getOrLoadLocalListCache("too-large", async () => [tooLarge]);
    expect(getLocalListCacheStats().keys).not.toContain("too-large");
    expect(getLocalListCacheStats().oversizedLoads).toBe(1);
  });

  test("retries compact-page hydration after a committed mutation changes the query snapshot", async () => {
    const scope = createLocalDataScope("https://compact-race.example.org", "user-1");
    const template = await createLocalMemo(scope, { notebookId: "nb-cache", tags: ["safe"] });
    await localDb.memos.delete([scope, template.id]);
    const memos = Array.from({ length: 4 }, (_, index) => ({
      ...template,
      scope,
      id: `memo-${index}`,
      title: "x".repeat(1_600_000),
      isPinned: index === 0,
    }));
    await localDb.memos.bulkPut(memos);
    const params = { tag: "SAFE", notebookIds: ["nb-cache"], limit: 1 };
    expect((await listLocalMemos(scope, params)).memos[0]?.id).toBe("memo-0");
    expect(getLocalListCacheStats().oversizedLoads).toBe(1);

    const originalBulkGet = localDb.memos.bulkGet;
    let pageReads = 0;
    localDb.memos.bulkGet = async function (keys) {
      pageReads += 1;
      const rows = await originalBulkGet.call(this, keys);
      if (pageReads === 1) await this.put({ ...memos[3], tags: ["no longer matches"] });
      return rows;
    };
    try {
      const second = await listLocalMemos(scope, { ...params, offset: 1 });
      expect(pageReads).toBe(1);
      expect(second.totalCount).toBe(3);
      expect(second.memos.map((memo) => memo.id)).toEqual(["memo-2"]);
      expect(second.nextCursor).toBe("2");
      second.memos[0].tags.push("caller mutation");
      expect((await listLocalMemos(scope, { ...params, offset: 1 })).memos[0]?.tags).toEqual(["safe"]);
    } finally {
      localDb.memos.bulkGet = originalBulkGet;
    }
  });

  test("compacts more than fifty thousand summaries instead of loading them again on each page", async () => {
    const memos = Array.from({ length: 50_001 }, (_, index) => ({ id: `memo-${index}` }));
    let scans = 0;
    const load = () => getOrLoadLocalListCache("large-item-count", async () => {
      scans += 1;
      return { memos };
    }, {
      getItemCount: (value) => "memos" in value ? value.memos.length : 0,
      compact: (value) => "memos" in value ? { ids: value.memos.map((memo) => memo.id) } : value,
    });
    expect((await load()).memos).toHaveLength(50_001);
    for (const offset of [100, 200, 300]) {
      expect((await load()).ids.slice(offset, offset + 100)).toEqual(memos.slice(offset, offset + 100).map((memo) => memo.id));
    }
    expect(scans).toBe(1);
    expect(getLocalListCacheStats()).toMatchObject({ entryCount: 1, oversizedLoads: 1 });
    expect(getLocalListCacheStats().estimatedBytes).toBeLessThan(2 * 1024 * 1024);
  });

  test("compacts multiple scopes before evicting query indexes under the shared byte budget", async () => {
    const title = "x".repeat(1_500_000);
    const loads = new Map();
    const load = (scope) => getOrLoadLocalListCache(scope, async () => {
      loads.set(scope, (loads.get(scope) ?? 0) + 1);
      return { memos: [{ id: scope, title }] };
    }, { compact: (value) => "memos" in value ? { ids: value.memos.map((memo) => memo.id) } : value });
    for (let scope = 0; scope < 12; scope += 1) await load(`scope-${scope}`);
    for (let scope = 0; scope < 12; scope += 1) {
      const result = await load(`scope-${scope}`);
      expect("ids" in result ? result.ids : result.memos.map((memo) => memo.id)).toEqual([`scope-${scope}`]);
    }
    expect([...loads.values()]).toEqual(Array(12).fill(1));
    expect(getLocalListCacheStats().entryCount).toBe(12);
    expect(getLocalListCacheStats().estimatedBytes).toBeLessThanOrEqual(LOCAL_LIST_CACHE_LIMITS.maxEstimatedBytes);
  });

  test("remembers an explicit capacity error when compact ids also exceed the byte budget", async () => {
    const id = "x".repeat(LOCAL_LIST_CACHE_LIMITS.maxEntryEstimatedBytes / 2);
    let scans = 0;
    const load = () => getOrLoadLocalListCache("oversized-ids", async () => {
      scans += 1;
      return { memos: [{ id }] };
    }, { compact: (value) => "memos" in value ? { ids: value.memos.map((memo) => memo.id) } : value });
    for (let page = 0; page < 3; page += 1) {
      await expect(load()).rejects.toMatchObject({ code: "LOCAL_LIST_CACHE_CAPACITY_EXCEEDED" });
    }
    expect(scans).toBe(1);
    expect(getLocalListCacheStats().estimatedBytes).toBeLessThan(1_000);
    clearLocalListCache();
    await expect(load()).rejects.toMatchObject({ code: "LOCAL_LIST_CACHE_CAPACITY_EXCEEDED" });
    expect(scans).toBe(2);
  });

  test("shares concurrent cold loads and retries stale in-flight work after invalidation", async () => {
    clearLocalListCache();
    let resolveShared;
    const sharedGate = new Promise((resolve) => { resolveShared = resolve; });
    let sharedLoads = 0;
    const loadShared = () => getOrLoadLocalListCache("shared", () => {
      sharedLoads += 1;
      return sharedGate;
    });
    const first = loadShared();
    const second = loadShared();
    await Promise.resolve();
    resolveShared(["shared-result"]);
    expect(await Promise.all([first, second])).toEqual([["shared-result"], ["shared-result"]]);
    expect(sharedLoads).toBe(1);

    clearLocalListCache();
    let resolveStale;
    const staleGate = new Promise((resolve) => { resolveStale = resolve; });
    let loads = 0;
    const staleCall = getOrLoadLocalListCache("generation", () => {
      loads += 1;
      return staleGate;
    });
    await Promise.resolve();
    clearLocalListCache();
    const freshCall = getOrLoadLocalListCache("generation", async () => {
      loads += 1;
      return ["fresh"];
    });
    expect(await freshCall).toEqual(["fresh"]);
    resolveStale(["stale"]);
    expect(await staleCall).toEqual(["fresh"]);
    expect(loads).toBe(2);
  });
});
