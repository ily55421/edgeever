import { expect, test, type Page } from "@playwright/test";

type MemoSummaryRow = { id: string; title: string | null };

const loadMemoList = async (page: Page, scope: string) => page.evaluate(async (dataScope) => {
  const mirrorPath = "/src/lib/local-mirror.ts";
  const { listLocalMemos } = await import(/* @vite-ignore */ mirrorPath) as {
    listLocalMemos: (scope: string, params: Record<string, unknown>) => Promise<{ memos: MemoSummaryRow[] }>;
  };
  return listLocalMemos(dataScope, {});
}, scope);

test("a second same-origin tab invalidates the cached local memo list after a write", async ({ page, context }) => {
  const marker = `local-list-cache-${Date.now()}`;
  const scope = `e2e-cache:${marker}`;
  const memoId = `e2e-cache-memo-${marker}`;
  const secondTab = await context.newPage();
  try {
    await page.goto("/");
    await secondTab.goto("/");

    const initial = await loadMemoList(page, scope);
    expect(initial.memos).toEqual([]);

    await secondTab.evaluate(async ({ dataScope, id }) => {
      const modulePath = "/src/lib/local-db.ts";
      const { localDb } = await import(/* @vite-ignore */ modulePath) as {
        localDb: { memos: { put: (memo: Record<string, unknown>) => Promise<unknown> } };
      };
      const now = new Date().toISOString();
      await localDb.memos.put({
        scope: dataScope,
        id,
        notebookId: "e2e-cache-notebook",
        title: "Written by second tab",
        excerpt: "Second tab fixture",
        tags: [],
        isPinned: false,
        isArchived: false,
        isDeleted: false,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "second tab body",
        contentText: "second tab body",
        contentHash: "e2e",
        sourceMemoIds: [],
        mergeSourceCount: 0,
        mergedIntoMemoId: null,
      });
    }, { dataScope: scope, id: memoId });

    await expect.poll(async () => (await loadMemoList(page, scope)).memos.map((memo) => memo.title))
      .toEqual(["Written by second tab"]);
  } finally {
    await page.evaluate(async (dataScope) => {
      const modulePath = "/src/lib/local-db.ts";
      const { localDb } = await import(/* @vite-ignore */ modulePath) as {
        localDb: { memos: { where: (index: string) => { equals: (value: string) => { delete: () => Promise<number> } } } };
      };
      await localDb.memos.where("scope").equals(dataScope).delete();
    }, scope).catch(() => undefined);
    await secondTab.close();
  }
});

for (const compact of [false, true]) {
test(compact ? "native IndexedDB bounds one hundred pages when long-title summaries exceed the cache limit" : "native IndexedDB reads ten thousand long-body notes once across one hundred pages", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tiptap-ime-test.html");
  const result = await page.evaluate(async (compact) => {
    const mirrorPath = "/src/lib/local-mirror.ts";
    const databasePath = "/src/lib/local-db.ts";
    const mirrorSource = await (await fetch(mirrorPath)).text();
    const cacheModulePath = mirrorSource.match(/from ["']([^"']*\/src\/lib\/local-list-cache\.ts(?:\?[^"']*)?)["']/)?.[1];
    if (!cacheModulePath) throw new Error("Vite-transformed local mirror did not expose its cache module URL");
    const { listLocalMemos } = await import(/* @vite-ignore */ mirrorPath) as typeof import("../../apps/web/src/lib/local-mirror");
    const { localDb } = await import(/* @vite-ignore */ databasePath) as typeof import("../../apps/web/src/lib/local-db");
    const { clearLocalListCache, getLocalListCacheStats } = await import(/* @vite-ignore */ cacheModulePath) as typeof import("../../apps/web/src/lib/local-list-cache");
    const scope = `e2e-native-cache:${crypto.randomUUID()}`;
    const timestamp = "2026-01-01T00:00:00.000Z";
    const body = "长正文内容".repeat(410);
    const started = performance.now();
    let reads = 0;
    let bodyCharactersRead = 0;
    const countRead = (memo: import("../../apps/web/src/lib/local-db").LocalMemo) => {
      reads += 1;
      bodyCharactersRead += memo.contentMarkdown.length + memo.contentText.length;
      return memo;
    };
    try {
      await localDb.memos.bulkPut(Array.from({ length: 10_000 }, (_, index) => ({
        scope, id: `memo-${String(index).padStart(5, "0")}`, notebookId: "nb-large",
        title: compact ? `${"长标题".repeat(180)} ${index}` : `Note ${index}`,
        excerpt: compact ? "长摘要".repeat(54) : "A short excerpt", tags: [], isPinned: false,
        isArchived: false, isDeleted: false, revision: 1, createdAt: timestamp,
        updatedAt: timestamp, deletedAt: null, contentJson: { type: "doc" as const, content: [] },
        contentMarkdown: body, contentText: body, contentHash: "hash", sourceMemoIds: [],
        mergeSourceCount: 0, mergedIntoMemoId: null,
      })));
      clearLocalListCache();
      const insertMs = performance.now() - started;
      localDb.memos.hook("reading").subscribe(countRead);
      const ids = new Set<string>();
      let firstTotal: number | undefined;
      let coldMs = 0;
      for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
        const pageResult = await listLocalMemos(scope, {
          sort: "updated-desc", offset: pageNumber * 100, limit: 100, includeTotal: pageNumber === 0,
        });
        if (pageResult.memos.length !== 100) throw new Error(`Incomplete page ${pageNumber}`);
        if (pageNumber === 0) {
          firstTotal = pageResult.totalCount;
          coldMs = performance.now() - started - insertMs;
        } else if (pageResult.totalCount !== undefined) throw new Error("Unexpected repeated total");
        for (const memo of pageResult.memos) ids.add(memo.id);
      }
      return { reads, bodyCharactersRead, expectedBodyCharacters: body.length * 20_000,
        distinctIds: ids.size, firstTotal, insertMs, coldMs, allPagesMs: performance.now() - started - insertMs,
        stats: getLocalListCacheStats() };
    } finally {
      localDb.memos.hook("reading").unsubscribe(countRead);
      await localDb.memos.where("scope").equals(scope).delete();
      clearLocalListCache();
    }
  }, compact);
  console.info(`[native-local-list-cache-budget] ${JSON.stringify(result)}`);
  await test.info().attach("native-cache-budget.json", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  expect(result.reads).toBe(compact ? 19_900 : 10_000);
  expect(result.bodyCharactersRead).toBe(result.expectedBodyCharacters * (compact ? 1.99 : 1));
  expect(result.distinctIds).toBe(10_000);
  expect(result.firstTotal).toBe(10_000);
  expect(result.stats.entryCount).toBe(1);
  expect(result.stats.oversizedLoads).toBe(compact ? 1 : 0);
  expect(result.stats.estimatedBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
});
}
