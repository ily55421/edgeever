import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDefaultDiagramDocument, serializeDiagramDocument } from "@edgeever/shared";
import { escapeLike, listMemos, mapMemoSummary, sharedTableSearch, toFtsQuery } from "./memo-list-service.ts";
import { resolveNotebookAccess } from "./token-notebook-access.ts";

const liveDatabases = new Set();
afterEach(() => {
  for (const sqlite of liveDatabases) sqlite.close();
  liveDatabases.clear();
});

const migrationsDirectory = new URL("../../../migrations/", import.meta.url);
const seekMigration = readFileSync(new URL("0109_memo_list_seek_indexes.sql", migrationsDirectory), "utf8");

const createSqliteDatabase = () => {
  const sqlite = new Database(":memory:");
  liveDatabases.add(sqlite);
  sqlite.exec(`
    CREATE TABLE notebooks (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, parent_id TEXT, is_deleted INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_notebooks_parent ON notebooks(parent_id, is_deleted, sort_order, name);
    CREATE INDEX idx_notebooks_workspace_parent ON notebooks(workspace_id, parent_id, is_deleted, sort_order, name);
    CREATE TABLE memos (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, notebook_id TEXT NOT NULL, title TEXT, excerpt TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]', is_pinned INTEGER NOT NULL DEFAULT 0, is_archived INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    );
    -- Existing production access paths (0001, 0003, 0012, 0085, 0086), without an invented sort index.
    CREATE INDEX idx_memos_notebook_feed ON memos(notebook_id, is_deleted, updated_at DESC);
    CREATE INDEX idx_memos_archive_feed ON memos(is_archived, is_deleted, updated_at DESC);
    CREATE INDEX idx_memos_trash_feed ON memos(is_deleted, deleted_at DESC, updated_at DESC);
    CREATE INDEX idx_memos_workspace_notebook_feed ON memos(workspace_id, notebook_id, is_deleted, updated_at DESC);
    CREATE INDEX idx_memos_workspace_archive_feed ON memos(workspace_id, is_archived, is_deleted, updated_at DESC);
    CREATE INDEX idx_memos_workspace_created_export ON memos(workspace_id, is_deleted, created_at, id);
    CREATE INDEX idx_memos_workspace_id ON memos(workspace_id, id);
    CREATE TABLE memo_contents (
      memo_id TEXT PRIMARY KEY, content_text TEXT NOT NULL DEFAULT '', content_markdown TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1, shared_table_revision INTEGER
    );
    CREATE TABLE memo_tags (memo_id TEXT NOT NULL, workspace_id TEXT NOT NULL, name TEXT NOT NULL, normalized_name TEXT NOT NULL);
    CREATE INDEX idx_memo_tags_workspace_name ON memo_tags(workspace_id, normalized_name, memo_id);
    -- Production has used this UNIQUE memo-to-FTS-row mapping since 0034.
    CREATE TABLE memo_search_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, memo_id TEXT NOT NULL UNIQUE, title TEXT,
      content_text TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT ''
    );
    CREATE VIRTUAL TABLE memos_fts USING fts5(memo_id UNINDEXED, title, content_text, tags,
      content='memo_search_documents', content_rowid='id');
    CREATE TRIGGER memo_search_insert AFTER INSERT ON memo_search_documents BEGIN
      INSERT INTO memos_fts(rowid, memo_id, title, content_text, tags)
        VALUES (NEW.id, NEW.memo_id, NEW.title, NEW.content_text, NEW.tags);
    END;
    CREATE TRIGGER memo_search_update AFTER UPDATE ON memo_search_documents BEGIN
      INSERT INTO memos_fts(memos_fts, rowid, memo_id, title, content_text, tags)
        VALUES ('delete', OLD.id, OLD.memo_id, OLD.title, OLD.content_text, OLD.tags);
      INSERT INTO memos_fts(rowid, memo_id, title, content_text, tags)
        VALUES (NEW.id, NEW.memo_id, NEW.title, NEW.content_text, NEW.tags);
    END;
    CREATE TABLE ee_table_heads (
      workspace_id TEXT NOT NULL, table_id TEXT NOT NULL UNIQUE, row_count INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, table_id)
    );
    CREATE TABLE ee_table_records (
      id INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, table_id TEXT NOT NULL, search_text TEXT NOT NULL
    );
    CREATE UNIQUE INDEX ee_table_records_workspace_table ON ee_table_records(workspace_id, table_id, id);
    CREATE VIRTUAL TABLE ee_table_search USING fts5(search_text, content='ee_table_records', content_rowid='id');
    CREATE TRIGGER ee_table_search_insert AFTER INSERT ON ee_table_records BEGIN
      INSERT INTO ee_table_search(rowid, search_text) VALUES (NEW.id, NEW.search_text);
    END;
    CREATE TRIGGER ee_table_search_update AFTER UPDATE OF search_text ON ee_table_records BEGIN
      INSERT INTO ee_table_search(ee_table_search, rowid, search_text) VALUES ('delete', OLD.id, OLD.search_text);
      INSERT INTO ee_table_search(rowid, search_text) VALUES (NEW.id, NEW.search_text);
    END;
  `);
  sqlite.exec(seekMigration);
  return sqlite;
};

class SqliteD1PreparedStatement {
  constructor(sqlite, sql, bindings = [], calls = [], measureMetadata = false) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.bindings = bindings;
    this.calls = calls;
    this.measureMetadata = measureMetadata;
  }
  bind(...bindings) { return new SqliteD1PreparedStatement(this.sqlite, this.sql, bindings, this.calls, this.measureMetadata); }
  async all() {
    const executedSql = this.measureMetadata
      ? this.sql.replaceAll("WHERE m.workspace_id = ?", "WHERE test_metadata(m.id) AND m.workspace_id = ?")
      : this.sql;
    this.calls.push({ sql: this.sql, bindings: this.bindings, executedSql });
    return { results: this.sqlite.query(executedSql).all(...this.bindings) };
  }
  async first() {
    this.calls.push({ sql: this.sql, bindings: this.bindings });
    return this.sqlite.query(this.sql).get(...this.bindings) ?? null;
  }
}
const sqliteAdapter = (sqlite, calls = [], { metadata = false } = {}) => ({
  prepare: (sql) => new SqliteD1PreparedStatement(sqlite, sql, [], calls, metadata),
});

const explainSqliteCall = (sqlite, { sql, bindings }) => sqlite.query(`EXPLAIN QUERY PLAN ${sql}`)
  .all(...bindings).map(row => row.detail);

const expectUnchangedProbePlan = (sqlite, call) => {
  const plan = explainSqliteCall(sqlite, call);
  expect(explainSqliteCall(sqlite, { ...call, sql: call.executedSql })).toEqual(plan);
  return plan;
};

const expectBoundedPagePlan = (plan) => {
  expect(plan.join("\n")).toContain("SEARCH m USING INDEX idx_memos_workspace_list_");
  // This single final sort is over page rows only, after the materialized LIMIT.
  // No per-range sorter may evaluate predicates over the remaining workspace.
  expect(plan.filter(detail => /USE TEMP B-TREE FOR .*ORDER BY/.test(detail))).toHaveLength(1);
  expect(plan.join("\n")).not.toMatch(/MATERIALIZE (?:total|candidates|eligible_memos)/);
};

// These non-deterministic test UDFs count SQL expression evaluations, not physical
// reads, sqlite3_stmt_status VM steps, or Cloudflare D1 meta.rows_read. Views keep
// the backing primary keys/indexes available; no production data/schema changes.
// Install only after seeding. Metadata probes are injected before residual WHERE
// filters by the adapter; compare its plan to the unmodified service SQL. FTS
// counters measure rowid probes, not inverted-index leaf reads or D1 rows_read.
const instrumentSqliteContents = (sqlite) => {
  const events = [];
  sqlite.function("test_touch", (field, id, value) => {
    events.push({ field, id });
    return value;
  });
  sqlite.function("test_metadata", (id) => {
    events.push({ field: "metadata", id });
    return 1;
  });
  sqlite.exec(`
    ALTER TABLE memo_contents RENAME TO test_memo_contents;
    CREATE VIEW memo_contents AS SELECT memo_id, content_hash, revision,
      test_touch('content_text', memo_id, content_text) AS content_text,
      test_touch('content_markdown', memo_id, content_markdown) AS content_markdown,
      test_touch('eligible', memo_id, shared_table_revision) AS shared_table_revision
      FROM test_memo_contents;
    ALTER TABLE ee_table_records RENAME TO test_table_records;
    CREATE VIEW ee_table_records AS SELECT test_touch('shared_fts', table_id, id) AS id, workspace_id, table_id,
      test_touch('shared_search', table_id, search_text) AS search_text FROM test_table_records;
    ALTER TABLE memo_search_documents RENAME TO test_search_documents;
    CREATE VIEW memo_search_documents AS SELECT test_touch('memo_fts', memo_id, id) AS id,
      memo_id, title, content_text, tags FROM test_search_documents;
  `);
  return {
    events,
    reset: () => { events.length = 0; },
    count: (field) => events.filter(event => event.field === field).length,
    ids: (field) => [...new Set(events.filter(event => event.field === field).map(event => event.id))].sort(),
  };
};

// Real client protocol: one exact total on the first page, lookahead-only later.
const collectSqlitePages = async (database, { expectedTotal, firstPageTotal = true, onPage, ...input }) => {
  const pages = [];
  let cursor;
  do {
    const includeTotal = firstPageTotal && pages.length === 0;
    const page = await listMemos(database, { ...input, includeTotal, cursor });
    expect(page.totalCount).toBe(includeTotal ? expectedTotal : undefined);
    pages.push(page);
    onPage?.(page, pages.length);
    cursor = page.nextCursor;
    if (pages.length > 100) throw new Error("memo pagination did not terminate");
  } while (cursor);
  const ids = pages.flatMap(page => page.memos.map(memo => memo.id));
  expect(new Set(ids).size).toBe(ids.length);
  return { pages, ids };
};

const insertSqliteMemo = (sqlite, {
  id,
  title,
  workspaceId = "ws_1",
  notebookId = "nb_1",
  updatedAt = "2026-11-01T00:00:00.000Z",
  createdAt = "2026-10-01T00:00:00.000Z",
  pinned = 0,
  deleted = 0,
  deletedAt = null,
  contentText = "",
  markdown = "",
  tags = [],
  sharedTable = false,
}) => {
  sqlite.query(`INSERT INTO memos
    (id, workspace_id, notebook_id, title, tags_json, is_pinned, is_deleted, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, workspaceId, notebookId, title, JSON.stringify(tags), pinned, deleted, createdAt, updatedAt, deletedAt);
  sqlite.query(`INSERT INTO memo_contents
    (memo_id, content_text, content_markdown, content_hash, revision, shared_table_revision)
    VALUES (?, ?, ?, ?, 1, ?)`)
    .run(id, contentText, markdown, id, sharedTable ? 1 : null);
  for (const tag of tags) sqlite.query("INSERT INTO memo_tags(memo_id, workspace_id, name, normalized_name) VALUES (?, ?, ?, ?)")
    .run(id, workspaceId, tag, tag.toLowerCase());
  if (!deleted) sqlite.query("INSERT INTO memo_search_documents(memo_id, title, content_text, tags) VALUES (?, ?, ?, ?)")
    .run(id, title ?? "", contentText, tags.join(" "));
  if (sharedTable) {
    sqlite.query("INSERT INTO ee_table_heads(workspace_id, table_id, row_count) VALUES (?, ?, 1)").run(workspaceId, id);
    sqlite.query("INSERT INTO ee_table_records(workspace_id, table_id, search_text) VALUES (?, ?, ?)")
      .run(workspaceId, id, contentText);
  }
};

const memoRow = (id, overrides = {}) => ({
  id,
  notebook_id: "nb_1",
  title: `Memo ${id}`,
  excerpt: `Excerpt ${id}`,
  content_text: `Body ${id}`,
  content_markdown: `Body ${id}`,
  tags_json: "[]",
  is_pinned: 0,
  is_archived: 0,
  is_deleted: 0,
  created_at: `2026-08-0${id.slice(-1)}T00:00:00.000Z`,
  updated_at: `2026-08-0${id.slice(-1)}T01:00:00.000Z`,
  deleted_at: null,
  revision: 1,
  ...overrides,
});

const createDatabase = ({ rows = [], totalCount = rows.length } = {}) => {
  const calls = [];
  return {
    calls,
    prepare: (sql) => ({
      bind: (...parameters) => {
        const call = { sql, parameters };
        calls.push(call);
        return {
          all: async () => ({
            results: rows.length
              ? rows.map((row) => ({ ...row, ...(totalCount === undefined ? {} : { total_count: totalCount }) }))
              : totalCount === undefined ? [] : [{ id: null, total_count: totalCount }],
          }),
        };
      },
    }),
  };
};

describe("memo list service", () => {
  for (const query of [undefined, "hello", "hello world", "%"]) test(`skips exact counts for opted-in ${query ?? "unfiltered"} result pages, while retaining lookahead cursors`, async () => {
    const database = createDatabase({ rows: [memoRow("memo_1"), memoRow("memo_2"), memoRow("memo_3")] });
    const result = await listMemos(database, { workspaceId: "ws_1", query, limit: 2, includeTotal: false });
    expect(result.memos.map((memo) => memo.id)).toEqual(["memo_1", "memo_2"]);
    expect(result.totalCount).toBeUndefined();
    expect(result.nextCursor).toBeString();
    expect(database.calls).toHaveLength(1);
    expect(database.calls[0].sql).not.toMatch(/SELECT COUNT\s*\(\*\) AS count/i);
    const end = await listMemos(createDatabase({ rows: [memoRow("memo_3")] }), { workspaceId: "ws_1", query, limit: 2, includeTotal: false, cursor: result.nextCursor });
    expect(end.memos.map((memo) => memo.id)).toEqual(["memo_3"]);
    expect(end.nextCursor).toBeNull();
  });

  test("identifies diagram notes without exposing their source as the note type", () => {
    const content_markdown = serializeDiagramDocument(createDefaultDiagramDocument("architecture"));

    expect(mapMemoSummary(memoRow("memo_1", { content_markdown })).diagramKind).toBe("architecture");
    expect(mapMemoSummary(memoRow("memo_2")).diagramKind).toBeNull();
  });

  test("paginates with an opaque cursor and reuses its sort position", async () => {
    const firstDatabase = createDatabase({
      rows: [memoRow("memo_1"), memoRow("memo_2"), memoRow("memo_3")],
      totalCount: 3,
    });
    const first = await listMemos(firstDatabase, {
      workspaceId: "ws_1",
      limit: 2,
    });

    expect(first.memos.map((memo) => memo.id)).toEqual(["memo_1", "memo_2"]);
    expect(first.totalCount).toBe(3);
    expect(first.nextCursor).toBeString();

    const secondDatabase = createDatabase({ rows: [memoRow("memo_3")] });
    await listMemos(secondDatabase, {
      workspaceId: "ws_1",
      limit: 2,
      cursor: first.nextCursor,
    });
    const pageQuery = secondDatabase.calls[0];
    expect(pageQuery.sql).toContain("(m.is_pinned, m.updated_at, m.id) < (?, ?, ?)");
    expect(pageQuery.parameters).toContain("memo_2");
    expect(pageQuery.parameters.at(-1)).toBe(3);
  });

  test("applies descendant, trash, and tag filters to page and count queries", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      notebookId: "nb_parent",
      includeNotebookDescendants: true,
      includeTrash: true,
      filter: "tagged",
      sort: "title-asc",
    });

    expect(database.calls).toHaveLength(1);
    const call = database.calls[0];
    expect(call.sql).toContain("WITH RECURSIVE descendants");
    expect(call.sql).toContain("m.is_deleted = 1");
    expect(call.sql).toContain("m.tags_json <> '[]'");
    expect(call.parameters.slice(0, 4)).toEqual(["ws_1", "ws_1", "nb_parent", "ws_1"]);
  });

  test("paginates title Z-A by reverse title and keeps the update-time tie break", async () => {
    const firstDatabase = createDatabase({
      rows: [memoRow("memo_1", { title: "Zulu" }), memoRow("memo_2", { title: "Alpha" })],
      totalCount: 2,
    });
    const first = await listMemos(firstDatabase, {
      workspaceId: "ws_1",
      sort: "title-desc",
      limit: 1,
    });
    const orderQuery = firstDatabase.calls[0];

    expect(orderQuery.sql).toContain("ORDER BY m.is_pinned DESC, LOWER(COALESCE(NULLIF(m.title, ''), '无标题笔记')) DESC, m.updated_at DESC, m.id DESC");
    expect(orderQuery.sql).not.toContain(" m.title_sort_key ASC");

    const secondDatabase = createDatabase({ rows: [] });
    await listMemos(secondDatabase, {
      workspaceId: "ws_1",
      sort: "title-desc",
      limit: 1,
      cursor: first.nextCursor,
    });
    const pageQuery = secondDatabase.calls[0];

    expect(pageQuery.sql).toContain("LOWER(COALESCE(NULLIF(m.title, ''), '无标题笔记')) < (SELECT title_sort_key FROM cursor_position)");
    expect(pageQuery.sql).not.toContain("m.title_sort_key > (SELECT title_sort_key FROM cursor_position)");
    expect(pageQuery.sql).toContain("(m.updated_at, m.id) < (?, ?)");
    expect(pageQuery.parameters).toContain("zulu");
    expect(pageQuery.parameters).toContain("2026-08-01T01:00:00.000Z");
  });

  test("keeps trash ordered by deletion time when the title sort is reversed", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      includeTrash: true,
      sort: "title-desc",
    });
    const pageQuery = database.calls[0];

    expect(pageQuery.sql).toContain("ORDER BY m.deleted_at DESC, m.id DESC");
    expect(pageQuery.sql).not.toContain("title_sort_key ASC");
  });

  test("filters by one exact tag in page and count queries", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      tag: "Demo",
    });

    expect(database.calls).toHaveLength(1);
    const call = database.calls[0];
    expect(call.sql).toContain("FROM memo_tags mt");
    expect(call.sql).toContain("mt.normalized_name = LOWER(?)");
    expect(call.parameters.filter((value) => value === "ws_1").length).toBeGreaterThanOrEqual(2);
    expect(call.parameters).toContain("Demo");
    expect(call.sql).not.toContain("m.tags_json LIKE");
  });

  test("combines FTS and escaped LIKE search for normal text", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      query: "hello 100%",
    });

    expect(toFtsQuery("hello 100%")).toBe('"hello" "100"');
    expect(database.calls[0].sql).toContain("memos_fts MATCH ?");
    expect(database.calls[0].parameters).toContain('"hello" "100"');
    expect(database.calls[0].parameters.filter((value) => value === "%hello 100\\%%")).toHaveLength(4);
  });

  test("falls back to LIKE when a query has no FTS tokens", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      query: "---",
    });

    expect(database.calls[0].sql).not.toContain("memos_fts MATCH");
    expect(database.calls[0].sql).toContain("m.title LIKE ?");
    expect(database.calls[0].parameters).toContain("%---%");
  });

  test("supports oldest-first updated and created sorts with ascending cursor bounds", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      sort: "updated-asc",
    });
    expect(database.calls[0].sql).toContain("ORDER BY m.is_pinned DESC, m.updated_at ASC, m.id ASC");

    const updatedCursor = Buffer.from(
      JSON.stringify({ sort: "updated-asc", id: "m_1", pinned: 0, updatedAt: "2026-01-01T00:00:00.000Z" }),
    ).toString("base64url");
    await listMemos(database, {
      workspaceId: "ws_1",
      sort: "updated-asc",
      cursor: updatedCursor,
    });
    expect(database.calls[2].sql).toContain("m.updated_at > ? OR (m.updated_at = ? AND m.id > ?)");

    await listMemos(database, {
      workspaceId: "ws_1",
      sort: "created-asc",
    });
    expect(database.calls[4].sql).toContain("ORDER BY m.is_pinned DESC, m.created_at ASC, m.id ASC");

    const createdCursor = Buffer.from(
      JSON.stringify({ sort: "created-asc", id: "m_1", pinned: 0, createdAt: "2026-01-01T00:00:00.000Z" }),
    ).toString("base64url");
    await listMemos(database, {
      workspaceId: "ws_1",
      sort: "created-asc",
      cursor: createdCursor,
    });
    expect(database.calls[6].sql).toContain("m.created_at > ? OR (m.created_at = ? AND m.id > ?)");
  });
});

describe("memo list real SQLite pagination", () => {
  for (const sort of ["title-asc", "title-desc"]) {
    for (const includeTotal of [true, false]) {
      for (const query of [undefined, "needle"]) {
        test(`${sort}, total=${includeTotal}, query=${query ?? "none"} preserves SQL title keys across every page`, async () => {
          const sqlite = createSqliteDatabase();
          const titles = ["Ä", "ä", "İ", "i", "I", "", null, " ", " Alpha ", "Alpha", "alpha", "中文", "Ω", "ω"];
          titles.forEach((title, index) => insertSqliteMemo(sqlite, {
            id: `memo_${String(index).padStart(2, "0")}`, title, pinned: index % 5 === 0 ? 1 : 0,
            contentText: "needle body", updatedAt: `2026-11-${String(index % 3 + 1).padStart(2, "0")}T00:00:00.000Z`,
          }));
          insertSqliteMemo(sqlite, { id: "foreign", title: "needle", workspaceId: "other" });
          const expected = sqlite.query(`SELECT id FROM memos WHERE workspace_id = 'ws_1' AND is_deleted = 0
            ORDER BY is_pinned DESC, LOWER(COALESCE(NULLIF(title, ''), '无标题笔记')) ${sort === "title-asc" ? "ASC" : "DESC"}, updated_at DESC, id DESC`).all().map(row => row.id);
          const actual = [];
          let cursor;
          for (let page = 0; page < 20; page++) {
            const result = await listMemos(sqliteAdapter(sqlite), { workspaceId: "ws_1", sort, query, includeTotal, limit: 2, cursor });
            expect(result.totalCount).toBe(includeTotal ? titles.length : undefined);
            actual.push(...result.memos.map(memo => memo.id));
            if (!result.nextCursor) break;
            cursor = result.nextCursor;
          }
          expect(actual).toEqual(expected);
          expect(new Set(actual).size).toBe(titles.length);
        });
      }
    }
  }

  test("search retains escaped substrings, shared rows, scope filters and an empty page's total", async () => {
    const sqlite = createSqliteDatabase();
    insertSqliteMemo(sqlite, { id: "body", title: "Body", contentText: "prefix中文100%_suffix", tags: ["Demo"] });
    insertSqliteMemo(sqlite, { id: "table", title: "Table", sharedTable: true, tags: ["Demo"] });
    sqlite.query("UPDATE ee_table_records SET search_text = ? WHERE table_id = ?").run("prefix中文100%_suffix", "table");
    insertSqliteMemo(sqlite, { id: "wildcard-decoy", title: "中文100abc", tags: ["Demo"] });
    insertSqliteMemo(sqlite, { id: "foreign", title: "中文100%_", workspaceId: "other", tags: ["Demo"] });
    insertSqliteMemo(sqlite, { id: "wrong-notebook", title: "中文100%_", notebookId: "nb_other", tags: ["Demo"] });
    insertSqliteMemo(sqlite, { id: "deleted", title: "中文100%_", deleted: 1, tags: ["Demo"] });
    insertSqliteMemo(sqlite, { id: "wrong-tag", title: "中文100%_" });
    const input = { workspaceId: "ws_1", notebookId: "nb_1", tag: "Demo", query: "中文100%_", limit: 1 };
    const first = await listMemos(sqliteAdapter(sqlite), input);
    expect(first.totalCount).toBe(2);
    const second = await listMemos(sqliteAdapter(sqlite), { ...input, cursor: first.nextCursor });
    expect(second.totalCount).toBe(2);
    expect([...first.memos, ...second.memos].map(memo => memo.id).sort()).toEqual(["body", "table"]);
    const emptyCursor = btoa(JSON.stringify({ sort: "updated-desc", id: "", pinned: 0, updatedAt: "" }));
    const empty = await listMemos(sqliteAdapter(sqlite), { ...input, cursor: emptyCursor });
    expect(empty.memos).toEqual([]);
    expect(empty.totalCount).toBe(2);
  });

  test("legacy title cursors resolve their position using the same SQLite key", async () => {
    const sqlite = createSqliteDatabase();
    insertSqliteMemo(sqlite, { id: "a", title: "Ä" });
    insertSqliteMemo(sqlite, { id: "b", title: "ä" });
    const cursorJson = JSON.stringify({ sort: "title-asc", id: "a", pinned: 0, updatedAt: "2026-11-01T00:00:00.000Z", title: "ä" });
    const cursor = btoa(Array.from(new TextEncoder().encode(cursorJson), byte => String.fromCharCode(byte)).join(""));
    const result = await listMemos(sqliteAdapter(sqlite), { workspaceId: "ws_1", sort: "title-asc", includeTotal: false, cursor });
    expect(result.memos.map(memo => memo.id)).toEqual(["b"]);
  });
});

describe("memo list real 0108 to 0109 SQLite upgrade", () => {
  test("additive seek indexes preserve historical data, search results and notebook permissions", async () => {
    const sqlite = new Database(":memory:");
    liveDatabases.add(sqlite);
    const history = readdirSync(fileURLToPath(migrationsDirectory))
      .filter(name => /^\d{4}_.*\.sql$/.test(name) && name < "0109_").sort();
    expect(history.at(-1)).toStartWith("0108_");
    for (const name of history) sqlite.exec(readFileSync(new URL(name, migrationsDirectory), "utf8"));
    expect(sqlite.query("SELECT name FROM sqlite_master WHERE name LIKE 'idx_memos_workspace_list_%'").all()).toEqual([]);
    sqlite.query("INSERT INTO workspaces(id, name) VALUES ('ws_upgrade_other', 'Other')").run();
    for (const [id, parent, workspace] of [
      ["upgrade_root", null, "ws_default"], ["upgrade_child", "upgrade_root", "ws_default"],
      ["upgrade_grand", "upgrade_child", "ws_default"], ["upgrade_denied", "upgrade_root", "ws_default"],
      ["upgrade_outside", null, "ws_default"], ["upgrade_foreign", null, "ws_upgrade_other"],
    ]) sqlite.query("INSERT INTO notebooks(id, parent_id, workspace_id, name) VALUES (?, ?, ?, ?)").run(id, parent, workspace, id);
    const searchDocuments = [];
    for (const deleted of [0, 1]) {
      const notes = [
        { suffix: "pinned", title: "Alpha", text: "alpha beta --- 中文100%_", pinned: 1 },
        { suffix: "body", title: "Ä", text: "alpha distant beta --- 中文100%_" },
        { suffix: "title", title: "alpha beta --- 中文100%_", text: "" },
        { suffix: "tags", title: "ä", text: "", tags: ["Demo", "alpha beta", "---", "中文100%_"] },
        { suffix: "table", title: "", text: "", shared: true },
        { suffix: "nonmatch", title: "Other", text: "unrelated" },
        ...["upgrade_denied", "upgrade_outside", "upgrade_foreign"].map(notebook => ({ suffix: notebook,
          notebook, title: "alpha beta --- 中文100%_", text: "alpha beta --- 中文100%_", shared: true })),
        { suffix: "wrong_tag", title: "alpha beta --- 中文100%_", text: "", tags: ["Demo-extra"] },
      ];
      for (const [index, note] of notes.entries()) {
        const id = `upgrade_${deleted}_${note.suffix}`;
        const notebook = note.notebook ?? (index % 2 ? "upgrade_child" : "upgrade_grand");
        const workspace = notebook === "upgrade_foreign" ? "ws_upgrade_other" : "ws_default";
        const tags = note.tags ?? ["Demo"];
        sqlite.query(`INSERT INTO memos(id, workspace_id, notebook_id, title, tags_json, is_pinned, is_deleted,
          created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, workspace, notebook, note.title, JSON.stringify(tags), note.pinned ?? 0, deleted,
            `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
            `2026-11-${String(index % 3 + 1).padStart(2, "0")}T00:00:00.000Z`, deleted ? "2026-11-20T00:00:00.000Z" : null);
        sqlite.query(`INSERT INTO memo_contents(memo_id, content_json, content_hash, content_text, content_markdown, shared_table_revision)
          VALUES (?, '{"type":"doc","content":[]}', ?, ?, ?, ?)`)
          .run(id, id, note.text, `markdown ${id}`, note.shared ? 1 : null);
        // 0035's real triggers populate normalized tags from tags_json.
        if (!deleted) searchDocuments.push([id, note.title, note.text, tags.join(" ")]);
        if (note.shared) {
          sqlite.query(`INSERT INTO ee_table_heads(workspace_id, table_id, revision, schema_revision, row_count, max_position, header_json)
            VALUES (?, ?, 1, 1, 3, 3, '{}')`).run(workspace, id);
          for (const [position, text] of ["alpha distant", "separate beta", "prefix中文100%_---suffix"].entries()) {
            sqlite.query(`INSERT INTO ee_table_records(workspace_id, table_id, record_id, position, created_revision, cells_json, normalized_json, search_text)
              VALUES (?, ?, ?, ?, 1, '[]', '[]', ?)`).run(workspace, id, `row_${position}`, position, text);
          }
        }
      }
    }
    // Deliberately make document rowids unrelated to memo rowids.
    for (const row of searchDocuments.reverse()) sqlite.query("INSERT INTO memo_search_documents(memo_id, title, content_text, tags) VALUES (?, ?, ?, ?)").run(...row);
    const database = sqliteAdapter(sqlite);
    const access = await resolveNotebookAccess(database, "ws_default", [{ notebookId: "upgrade_child", read: true, write: false }]);
    expect(access.readableNotebookIds.sort()).toEqual(["upgrade_child", "upgrade_grand"]);
    const legacyIds = ({ query, sort, includeTrash }) => {
      const predicates = ["m.workspace_id = ?", "m.is_deleted = ?", `m.notebook_id IN (
        WITH RECURSIVE tree(id) AS (
          SELECT id FROM notebooks WHERE id = 'upgrade_root' AND workspace_id = 'ws_default' AND is_deleted = 0
          UNION SELECT n.id FROM notebooks n JOIN tree t ON n.parent_id = t.id
            WHERE n.workspace_id = 'ws_default' AND n.is_deleted = 0
        ) SELECT id FROM tree
      )`, "m.notebook_id IN (SELECT value FROM json_each(?))",
      "EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.workspace_id = m.workspace_id AND mt.normalized_name = 'demo')"];
      const binds = ["ws_default", includeTrash ? 1 : 0, JSON.stringify(access.readableNotebookIds)];
      if (query) {
        const like = `%${escapeLike(query)}%`;
        const fts = toFtsQuery(query);
        const shared = sharedTableSearch(query, "ws_default");
        predicates.push(`(m.title LIKE ? ESCAPE '\\' OR c.content_text LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\'
          ${fts ? "OR m.id IN (SELECT memo_id FROM memos_fts WHERE memos_fts MATCH ?)" : ""}
          OR m.id IN (SELECT table_id FROM (${shared.sql})))`);
        binds.push(like, like, like, ...(fts ? [fts] : []), ...shared.bindings);
      }
      const order = includeTrash ? "m.deleted_at DESC, m.id DESC" : sort === "created-desc"
        ? "m.is_pinned DESC, m.created_at DESC, m.id DESC" : sort.startsWith("title-")
          ? `m.is_pinned DESC, LOWER(COALESCE(NULLIF(m.title, ''), '无标题笔记')) ${sort === "title-asc" ? "ASC" : "DESC"}, m.updated_at DESC, m.id DESC`
          : "m.is_pinned DESC, m.updated_at DESC, m.id DESC";
      return sqlite.query(`SELECT m.id FROM memos m JOIN memo_contents c ON c.memo_id = m.id
        WHERE ${predicates.join(" AND ")} ORDER BY ${order}`).all(...binds).map(row => row.id);
    };
    const cases = [];
    for (const sort of ["updated-desc", "created-desc", "title-asc", "title-desc"]) {
      for (const query of [undefined, "alpha beta", "---", "中文100%_"]) for (const includeTrash of [false, true]) {
        const input = { workspaceId: "ws_default", notebookId: "upgrade_root", includeNotebookDescendants: true,
          notebookAccess: access, tag: "dEmO", sort, query, includeTrash, limit: 2 };
        const expected = legacyIds(input);
        expect(expected.length).toBeGreaterThan(0);
        cases.push({ input, expected });
      }
    }
    const snapshot = () => Object.fromEntries(["memos", "memo_contents", "memo_tags", "memo_search_documents", "ee_table_heads", "ee_table_records"]
      .map(table => [table, sqlite.query(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    const before = snapshot();
    sqlite.exec(seekMigration);
    expect(snapshot()).toEqual(before);
    expect(sqlite.query("SELECT name FROM sqlite_master WHERE name LIKE 'idx_memos_workspace_list_%'").all()).toHaveLength(5);
    expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
    for (const { input, expected } of cases) {
      expect(legacyIds(input)).toEqual(expected);
      const { ids } = await collectSqlitePages(database, { ...input, expectedTotal: expected.length });
      expect(ids).toEqual(expected);
    }
    const revoked = await listMemos(database, { ...cases[0].input,
      notebookAccess: { ...access, readableNotebookIds: [] }, includeTotal: false });
    expect(revoked.memos).toEqual([]);
    expect(revoked.nextCursor).toBeNull();
    sqlite.exec("INSERT INTO memos_fts(memos_fts, rank) VALUES ('integrity-check', 1)");
    sqlite.exec("INSERT INTO ee_table_search(ee_table_search, rank) VALUES ('integrity-check', 1)");
    console.info("[memo-list-sqlite-upgrade]", JSON.stringify({ from: history.at(-1), to: "0109", historyMigrations: history.length,
      cases: cases.length, unchangedTables: Object.keys(before), indexes: 5 }));
  });
});

describe("memo list SQLite seek budgets for every order", () => {
  const modes = [
    { sort: "updated-desc", order: "is_pinned DESC, updated_at DESC, id DESC" },
    { sort: "created-desc", order: "is_pinned DESC, created_at DESC, id DESC" },
    ...["asc", "desc"].map(direction => ({ sort: `title-${direction}`,
      order: `is_pinned DESC, LOWER(COALESCE(NULLIF(title, ''), '无标题笔记')) ${direction}, updated_at DESC, id DESC` })),
    { sort: "title-asc", includeTrash: true, order: "deleted_at DESC, id DESC" },
  ];
  for (const mode of modes) for (const size of [120, 480]) for (const pageSize of [6, 20]) {
    for (const query of [undefined, "alpha beta"]) {
      test(`linear traversal ${mode.includeTrash ? "trash" : mode.sort}, N=${size}, limit=${pageSize}, query=${query ?? "none"}`, async () => {
        const sqlite = createSqliteDatabase();
        const matches = new Set();
        sqlite.transaction(() => {
          for (let index = 0; index < size; index++) {
            const id = `memo_${String(index).padStart(4, "0")}`;
            const sharedTable = index % 4 === 1;
            const directMatch = index % 4 === 0;
            if (directMatch || sharedTable) matches.add(id);
            insertSqliteMemo(sqlite, { id, title: `Group ${index % 9}`, pinned: index % 7 === 0 ? 1 : 0,
              updatedAt: new Date(Date.UTC(2026, 10, 1, 0, 0, Math.floor(index / 3))).toISOString(),
              createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, size - Math.floor(index / 2))).toISOString(),
              deleted: mode.includeTrash ? 1 : 0,
              deletedAt: mode.includeTrash ? new Date(Date.UTC(2026, 10, 20, 0, 0, Math.floor(index / 4))).toISOString() : null,
              contentText: directMatch ? (mode.includeTrash ? "alpha beta" : "alpha distant beta") : "unrelated",
              sharedTable, markdown: "body ".repeat(256) });
            if (sharedTable) {
              sqlite.query("UPDATE ee_table_records SET search_text = 'alpha distant' WHERE table_id = ?").run(id);
              sqlite.query("INSERT INTO ee_table_records(workspace_id, table_id, search_text) VALUES ('ws_1', ?, 'separate beta')").run(id);
            }
          }
        })();
        const expected = sqlite.query(`SELECT id FROM memos ORDER BY ${mode.order}`).all()
          .map(row => row.id).filter(id => !query || matches.has(id));
        const touches = instrumentSqliteContents(sqlite);
        const measurements = [];
        for (const firstPageTotal of [true, false]) {
          touches.reset();
          const calls = [];
          const visits = [];
          let previousMetadata = 0;
          const { pages, ids } = await collectSqlitePages(sqliteAdapter(sqlite, calls, { metadata: true }), {
            workspaceId: "ws_1", ...mode, query, limit: pageSize, expectedTotal: expected.length, firstPageTotal,
            onPage: () => {
              visits.push(touches.count("metadata") - previousMetadata);
              previousMetadata = touches.count("metadata");
            },
          });
          expect(ids).toEqual(expected);
          if (touches.count("metadata") > (firstPageTotal ? 3 : 2) * size + pages.length) {
            console.info("[memo-list-seek-diagnostic]", JSON.stringify({ mode, firstPageTotal, visits,
              plan: explainSqliteCall(sqlite, calls[1]) }));
          }
          expect(touches.count("metadata")).toBeLessThanOrEqual((firstPageTotal ? 3 : 2) * size + pages.length);
          expect(touches.count("content_markdown")).toBe(ids.length + pages.length - 1);
          expect(touches.count("memo_fts")).toBeLessThanOrEqual(3 * size + pages.length);
          expect(touches.count("shared_fts")).toBeLessThanOrEqual(12 * size + 8 * pages.length);
          expect(calls.filter(call => /SELECT COUNT\(\*\) AS count/i.test(call.sql))).toHaveLength(firstPageTotal ? 1 : 0);
          for (const call of calls.slice(firstPageTotal ? 1 : 0)) {
            expectBoundedPagePlan(expectUnchangedProbePlan(sqlite, call));
          }
          if (query && !mode.includeTrash) {
            const plan = explainSqliteCall(sqlite, calls.at(-1)).join("\n");
            expect(plan).toMatch(/SCAN memos_fts VIRTUAL TABLE INDEX .*=/);
            expect(plan).toMatch(/SCAN ee_table_search VIRTUAL TABLE INDEX .*=/);
            expect(touches.count("shared_fts")).toBeGreaterThan(0);
          }
          measurements.push({ firstPageTotal, pages: pages.length, metadata: touches.count("metadata"),
            memoFtsProbes: touches.count("memo_fts"), sharedFtsProbes: touches.count("shared_fts") });
        }
        if (size === 480 && pageSize === 6) console.info("[memo-list-sqlite-seek]", JSON.stringify({
          sort: mode.includeTrash ? "trash" : mode.sort, size, pageSize, query: query ?? "none", measurements,
        }));
      });
    }
  }
});

describe("memo list SQLite scope and permissions", () => {
  for (const query of [undefined, "needle", "---"]) {
    for (const includeTrash of [false, true]) {
      test(`descendants intersect read grants, workspace, tag and trash: query=${query ?? "none"}, trash=${includeTrash}`, async () => {
        const sqlite = createSqliteDatabase();
        const notebookRows = [
          ["nb_root", "ws_1", null, 0],
          ["nb_child", "ws_1", "nb_root", 0],
          ["nb_grand", "ws_1", "nb_child", 0],
          ["nb_denied", "ws_1", "nb_root", 0],
          ["nb_outside", "ws_1", null, 0],
          ["nb_gone", "ws_1", "nb_child", 1],
          ["nb_under_gone", "ws_1", "nb_gone", 0],
          ["nb_foreign", "ws_other", "nb_child", 0],
        ];
        for (const row of notebookRows) sqlite.query("INSERT INTO notebooks(id, workspace_id, parent_id, is_deleted) VALUES (?, ?, ?, ?)").run(...row);
        const database = sqliteAdapter(sqlite);
        const access = await resolveNotebookAccess(database, "ws_1", [{ notebookId: "nb_child", read: true, write: false }]);
        expect(access.readableNotebookIds.sort()).toEqual(["nb_child", "nb_grand"]);
        expect(access.writableNotebookIds).toEqual([]);
        for (const deleted of [0, 1]) {
          const suffix = deleted ? "trash" : "live";
          const defaults = { deleted, deletedAt: deleted ? "2026-11-20T00:00:00.000Z" : null, tags: ["extra", "Demo"] };
          insertSqliteMemo(sqlite, { ...defaults, id: `child_${suffix}`, notebookId: "nb_child", title: "needle --- title", pinned: 1 });
          insertSqliteMemo(sqlite, { ...defaults, id: `grand_body_${suffix}`, notebookId: "nb_grand", title: "Body", contentText: "needle --- body" });
          insertSqliteMemo(sqlite, { ...defaults, id: `grand_tags_${suffix}`, notebookId: "nb_grand", title: "Tags", tags: ["needle ---", "Demo"] });
          insertSqliteMemo(sqlite, { ...defaults, id: `grand_table_${suffix}`, notebookId: "nb_grand", title: "Table", sharedTable: true });
          sqlite.query("UPDATE ee_table_records SET search_text = 'needle --- row' WHERE table_id = ?").run(`grand_table_${suffix}`);
          insertSqliteMemo(sqlite, { ...defaults, id: `nonmatch_${suffix}`, notebookId: "nb_grand", title: "No match" });
          for (const notebookId of ["nb_root", "nb_denied", "nb_outside", "nb_gone", "nb_under_gone", "nb_foreign"]) {
            insertSqliteMemo(sqlite, { ...defaults, id: `${notebookId}_${suffix}`, notebookId, title: "needle --- denied", sharedTable: true, contentText: "needle --- denied body" });
          }
          insertSqliteMemo(sqlite, { ...defaults, id: `foreign_workspace_${suffix}`, workspaceId: "ws_other", notebookId: "nb_grand", title: "needle --- foreign", sharedTable: true, contentText: "needle --- foreign body" });
          insertSqliteMemo(sqlite, { ...defaults, id: `wrong_tag_${suffix}`, notebookId: "nb_grand", title: "needle --- wrong tag", tags: ["Demo-extra"] });
        }
        const suffix = includeTrash ? "trash" : "live";
        const members = ["child", "grand_body", "grand_tags", "grand_table", ...(!query ? ["nonmatch"] : [])].map(id => `${id}_${suffix}`);
        // Same timestamps force the id tie-break across every page; trash ignores pinned/title sort.
        const expected = includeTrash ? [...members].sort().reverse()
          : [`child_${suffix}`, ...members.filter(id => id !== `child_${suffix}`).sort().reverse()];
        const input = { workspaceId: "ws_1", notebookId: "nb_root", includeNotebookDescendants: true,
          notebookAccess: access, includeTrash, query, tag: "dEmO", sort: includeTrash ? "title-desc" : "updated-desc", limit: 1 };
        const { pages, ids } = await collectSqlitePages(database, { ...input, expectedTotal: members.length });
        expect(ids).toEqual(expected);
        expect(pages.at(-1).nextCursor).toBeNull();
        expect(pages.every(page => page.memos.every(memo => memo.isDeleted === includeTrash))).toBe(true);
        const direct = await listMemos(database, { ...input, notebookId: "nb_child", includeNotebookDescendants: false });
        expect(direct.memos.map(memo => memo.id)).toEqual([`child_${suffix}`]);
        expect(direct.totalCount).toBe(1);
        const denied = await listMemos(database, { ...input, notebookId: "nb_denied" });
        expect(denied.memos).toEqual([]);
        expect(denied.totalCount).toBe(0);
        expect(denied.nextCursor).toBeNull();
        for (const includeTotal of [true, false]) {
          const empty = await listMemos(database, { ...input, includeTotal,
            notebookAccess: { restricted: true, readableNotebookIds: [], writableNotebookIds: ["nb_child", "nb_grand"], defaultWrite: true } });
          expect(empty.memos).toEqual([]);
          expect(empty.totalCount).toBe(includeTotal ? 0 : undefined);
          expect(empty.nextCursor).toBeNull();
        }
      });
    }
  }

  for (const query of [undefined, "needle", "---"]) {
    test(`trash uses deleted-at and id rather than pinned/update/title across pages: query=${query ?? "none"}`, async () => {
      const sqlite = createSqliteDatabase();
      for (const [id, deletedAt, pinned, updatedAt] of [
        ["a", "2026-11-25T00:00:00.000Z", 0, "2026-11-01T00:00:00.000Z"],
        ["b", "2026-11-24T00:00:00.000Z", 1, "2026-11-29T00:00:00.000Z"],
        ["c", "2026-11-24T00:00:00.000Z", 0, "2026-11-02T00:00:00.000Z"],
        ["d", "2026-11-20T00:00:00.000Z", 1, "2026-11-30T00:00:00.000Z"],
      ]) insertSqliteMemo(sqlite, { id, title: `needle --- ${id}`, deleted: 1, deletedAt, pinned, updatedAt });
      insertSqliteMemo(sqlite, { id: "live", title: "needle ---", deletedAt: "2026-11-30T00:00:00.000Z" });
      for (const sort of ["updated-desc", "created-desc", "title-asc", "title-desc"]) {
        const { ids } = await collectSqlitePages(sqliteAdapter(sqlite), { workspaceId: "ws_1", query, includeTrash: true, sort, limit: 2, expectedTotal: 4 });
        expect(ids).toEqual(["a", "c", "b", "d"]);
      }
    });
  }
});

describe("memo list SQLite search regressions", () => {
  test("shared-table FTS combines terms across rows, deduplicates repeated terms/hits, and excludes non-shared bodies", async () => {
    const sqlite = createSqliteDatabase();
    const addRows = (id, searchRows, options = {}) => {
      insertSqliteMemo(sqlite, { id, title: id, sharedTable: true, ...options });
      for (const searchText of searchRows) sqlite.query("INSERT INTO ee_table_records(workspace_id, table_id, search_text) VALUES (?, ?, ?)")
        .run(options.workspaceId ?? "ws_1", id, searchText);
    };
    addRows("split", ["alpha distant", "separate beta", "alpha extra", "beta extra"]);
    addRows("one_term", ["alpha one", "alpha two", "alpha three"]);
    addRows("both", ["alpha beta", "alpha beta"], { contentText: "alpha distant beta" });
    addRows("not_shared", ["alpha beta"]);
    sqlite.query("UPDATE memo_contents SET shared_table_revision = NULL WHERE memo_id = 'not_shared'").run();
    addRows("foreign", ["alpha beta"], { workspaceId: "ws_other" });
    addRows("deleted", ["alpha beta"], { deleted: 1, deletedAt: "2026-11-01T00:00:00.000Z" });
    for (const query of ["alpha beta", "alpha alpha beta"]) {
      const { ids } = await collectSqlitePages(sqliteAdapter(sqlite), { workspaceId: "ws_1", query, limit: 1, expectedTotal: 2 });
      expect(ids).toEqual(["split", "both"]);
    }
    // A deleted shared table is searchable only in trash, never via a live-row union.
    const trash = await listMemos(sqliteAdapter(sqlite), { workspaceId: "ws_1", query: "alpha beta", includeTrash: true });
    expect(trash.memos.map(memo => memo.id)).toEqual(["deleted"]);
    expect(trash.totalCount).toBe(1);
  });

  for (const query of ["%_---", "%_\\---"]) {
    test(`LIKE arms escape literal wildcard characters in direct text fields: query=${query}`, async () => {
      const sqlite = createSqliteDatabase();
      expect(toFtsQuery(query)).toBe('"_"');
      insertSqliteMemo(sqlite, { id: "body", title: "Body", contentText: `prefix${query}suffix` });
      insertSqliteMemo(sqlite, { id: "title", title: `prefix${query}suffix` });
      insertSqliteMemo(sqlite, { id: "table", title: "Table", sharedTable: true });
      sqlite.query("UPDATE ee_table_records SET search_text = ? WHERE table_id = 'table'").run(`prefix${query}suffix`);
      insertSqliteMemo(sqlite, { id: "wildcards", title: "anything---", contentText: "prefixXX---suffix", tags: ["something---"] });
      insertSqliteMemo(sqlite, { id: "foreign_literal", title: query, workspaceId: "ws_other", sharedTable: true, contentText: query });
      // Raw tags_json search has a pre-existing JSON-escaping boundary for '\\';
      // report it separately rather than silently asserting decoded-tag support.
      if (!query.includes("\\")) insertSqliteMemo(sqlite, { id: "tags", title: "Tags", tags: [`prefix${query}suffix`] });
      else insertSqliteMemo(sqlite, { id: "missing_slash", title: "%_---" });
      const expected = query.includes("\\") ? ["title", "table", "body"] : ["title", "tags", "table", "body"];
      const { ids } = await collectSqlitePages(sqliteAdapter(sqlite), { workspaceId: "ws_1", query, limit: 2, expectedTotal: expected.length });
      expect(ids).toEqual(expected);
    });
  }

  for (const query of [undefined, "needle", "---"]) {
    test(`continuation cursor cannot restore a moved subtree or revoked read grant: query=${query ?? "none"}`, async () => {
      const sqlite = createSqliteDatabase();
      for (const [id, parent] of [["root", null], ["child", "root"], ["outside", null]]) {
        sqlite.query("INSERT INTO notebooks(id, workspace_id, parent_id) VALUES (?, 'ws_1', ?)").run(id, parent);
      }
      insertSqliteMemo(sqlite, { id: "first", notebookId: "root", title: "needle --- first", pinned: 1 });
      insertSqliteMemo(sqlite, { id: "moved", notebookId: "child", title: "needle --- moved" });
      const database = sqliteAdapter(sqlite);
      const resolve = () => resolveNotebookAccess(database, "ws_1", [{ notebookId: "root", read: true, write: false }]);
      const notebookAccess = await resolve();
      const input = { workspaceId: "ws_1", notebookId: "root", includeNotebookDescendants: true, notebookAccess, query, limit: 1 };
      const first = await listMemos(database, input);
      expect(first.totalCount).toBe(2);
      expect(first.memos.map(memo => memo.id)).toEqual(["first"]);
      expect(first.nextCursor).toBeString();
      sqlite.query("UPDATE notebooks SET parent_id = 'outside' WHERE id = 'child'").run();
      // Descendant scope is re-evaluated in SQL, even before replacing the access snapshot.
      const moved = await listMemos(database, { ...input, cursor: first.nextCursor, includeTotal: false });
      expect(moved.memos).toEqual([]);
      expect(moved.nextCursor).toBeNull();
      const refreshed = await listMemos(database, { ...input, notebookId: undefined, notebookAccess: await resolve(), cursor: first.nextCursor, includeTotal: false });
      expect(refreshed.memos).toEqual([]);
      const revoked = await listMemos(database, { ...input, notebookAccess: { ...notebookAccess, readableNotebookIds: [] }, cursor: first.nextCursor, includeTotal: false });
      expect(revoked.memos).toEqual([]);
      expect(revoked.totalCount).toBeUndefined();
      expect(revoked.nextCursor).toBeNull();
    });
  }
});

describe("memo list SQLite cumulative work evidence", () => {
  for (const size of [120, 480]) {
    for (const pageSize of [20, 60]) {
      test(`plain pagination projects page bodies and counts once: N=${size}, limit=${pageSize}`, async () => {
        const sqlite = createSqliteDatabase();
        sqlite.transaction(() => {
          for (let index = 0; index < size; index++) insertSqliteMemo(sqlite, {
            id: `memo_${String(index).padStart(4, "0")}`, title: `Memo ${index}`,
            // Reverse physical/id order makes each later row competitive for a top-K sorter.
            updatedAt: new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString(),
            contentText: `body ${"x".repeat(2048)}`, markdown: `markdown ${"y".repeat(2048)}`,
          });
        })();
        const touches = instrumentSqliteContents(sqlite);
        const calls = [];
        const { pages, ids } = await collectSqlitePages(sqliteAdapter(sqlite, calls, { metadata: true }), {
          workspaceId: "ws_1", limit: pageSize, expectedTotal: size,
        });
        const firstPlan = expectUnchangedProbePlan(sqlite, calls[0]);
        const laterPlan = expectUnchangedProbePlan(sqlite, calls[1]);
        expectBoundedPagePlan(laterPlan);
        expect(laterPlan.join("\n")).toContain("(is_pinned,updated_at,id)<(?,?,?)");
        // A seek may also evaluate its exclusive boundary row once per page.
        expect(touches.count("metadata")).toBeLessThanOrEqual(2 * size + 2 * (pages.length - 1));
        const evidence = { kind: "plain", size, pageSize, pages: pages.length,
          metadataEvaluations: touches.count("metadata"),
          bodyTextEvaluations: touches.count("content_text"), markdownEvaluations: touches.count("content_markdown"),
          exactCountStatements: calls.filter(call => /SELECT COUNT\(\*\) AS count/i.test(call.sql)).length,
          ...(size === 120 && pageSize === 20 ? { firstPlan, laterPlan } : {}) };
        console.info("[memo-list-sqlite-work]", JSON.stringify(evidence));
        expect(ids).toEqual(Array.from({ length: size }, (_, index) => `memo_${String(size - index - 1).padStart(4, "0")}`));
        expect(calls).toHaveLength(pages.length);
        expect(evidence.exactCountStatements).toBe(1);
        expect(firstPlan.join("\n")).toContain("MATERIALIZE total");
        expect(laterPlan.join("\n")).not.toMatch(/MATERIALIZE (?:total|eligible_memos|candidates)/);
        for (const call of calls) expect(call.sql).not.toMatch(/(?:eligible_memos|candidates) AS MATERIALIZED|COUNT\(\*\) OVER/i);
        // One lookahead body per non-final page is allowed, never N bodies per page.
        expect(touches.count("content_markdown")).toBeLessThanOrEqual(size + pages.length - 1);
        expect(touches.count("content_text")).toBeLessThanOrEqual(size + pages.length - 1);
      });
    }
  }

  for (const query of ["needle", "---"]) {
    for (const size of [24, 72]) {
      for (const pageSize of [6, 18]) {
        test(`search bounds cumulative metadata, FTS probes and bodies across pages: query=${query}, N=${size}, limit=${pageSize}`, async () => {
          const evidence = [];
          for (const unrelated of [40, 400]) {
            const sqlite = createSqliteDatabase();
            for (const [id, parentId] of [["nb_root", null], ["nb_allowed", "nb_root"], ["nb_denied", "nb_root"], ["nb_outside", null]]) {
              sqlite.query("INSERT INTO notebooks(id, workspace_id, parent_id) VALUES (?, 'ws_1', ?)").run(id, parentId);
            }
            const access = { restricted: true, readableNotebookIds: ["nb_allowed", "nb_outside"], writableNotebookIds: [], defaultWrite: false };
            sqlite.transaction(() => {
              for (let index = 0; index < size; index++) {
                const id = `eligible_${String(index).padStart(4, "0")}`;
                const sharedTable = index % 2 === 1;
                insertSqliteMemo(sqlite, { id, notebookId: "nb_allowed", title: index % 6 === 0 ? "needle ---" : `Item ${index}`,
                  contentText: sharedTable ? "nonmatching body" : `prefixneedle---suffix ${"x".repeat(2048)}`,
                  markdown: "m".repeat(2048), sharedTable, tags: ["Demo"] });
                if (sharedTable) {
                  sqlite.query("UPDATE ee_table_records SET search_text = 'prefixneedle---suffix' WHERE table_id = ?").run(id);
                  // Multiple matching rows must still produce one memo and one exact total.
                  sqlite.query("INSERT INTO ee_table_records(workspace_id, table_id, search_text) VALUES ('ws_1', ?, 'needle --- repeated row')").run(id);
                }
              }
              for (let index = 0; index < unrelated; index++) {
                const group = index % 5;
                const id = `excluded_${String(index).padStart(4, "0")}`;
                insertSqliteMemo(sqlite, { id, workspaceId: group === 0 ? "ws_other" : "ws_1",
                  notebookId: group === 1 ? "nb_denied" : group === 2 ? "nb_outside" : "nb_allowed",
                  deleted: group === 3 ? 1 : 0, tags: [group === 4 ? "Demo-extra" : "Demo"],
                  title: "Excluded without a title hit", contentText: `needle --- ${"x".repeat(2048)}`, sharedTable: true });
              }
            })();
            const calls = [];
            const database = sqliteAdapter(sqlite, calls, { metadata: true });
            const touches = instrumentSqliteContents(sqlite);
            const input = { workspaceId: "ws_1", notebookId: "nb_root", includeNotebookDescendants: true,
              notebookAccess: access, query, tag: "demo", limit: pageSize };
            const { pages, ids } = await collectSqlitePages(database, { ...input, expectedTotal: size });
            expect(ids).toEqual(Array.from({ length: size }, (_, index) => `eligible_${String(size - index - 1).padStart(4, "0")}`));
            expect(touches.ids("eligible")).toEqual([...ids].sort());
            expect(touches.ids("content_text").every(id => id.startsWith("eligible_"))).toBe(true);
            expect(touches.ids("shared_search").every(id => id.startsWith("eligible_"))).toBe(true);
            expect(touches.count("shared_search")).toBeGreaterThan(0);
            // One full exact-total pass plus a forward traversal, with bounded
            // lookahead. Excluded metadata can be visited by workspace indexes;
            // excluded bodies/shared rows must never be evaluated.
            const workspaceSize = sqlite.query("SELECT COUNT(*) AS count FROM memos WHERE workspace_id = 'ws_1' AND is_deleted = 0").get().count;
            expect(touches.count("metadata")).toBeLessThanOrEqual(3 * workspaceSize + pages.length);
            expect(touches.count("eligible")).toBeLessThanOrEqual(3 * size + 2 * pages.length);
            expect(touches.count("memo_fts")).toBeLessThanOrEqual(2 * size + pages.length);
            expect(touches.count("content_text")).toBeLessThanOrEqual(3 * size + 2 * pages.length);
            expect(touches.count("shared_search")).toBeLessThanOrEqual(2 * size + 2 * pages.length);
            expect(touches.count("content_markdown")).toBe(size + pages.length - 1);
            expect(calls).toHaveLength(pages.length);
            expect(calls.filter(call => /SELECT COUNT\(\*\) AS count/i.test(call.sql))).toHaveLength(1);
            const firstPlan = expectUnchangedProbePlan(sqlite, calls[0]);
            const laterPlan = expectUnchangedProbePlan(sqlite, calls[1]);
            expect(firstPlan.filter(detail => detail === "MATERIALIZE candidates")).toHaveLength(1);
            expectBoundedPagePlan(laterPlan);
            for (const plan of [firstPlan, laterPlan]) {
              expect(plan.join("\n")).toMatch(/SEARCH test_table_records USING INDEX .*\(workspace_id=\? AND table_id=\?\)/);
              if (toFtsQuery(query)) expect(plan.join("\n")).toMatch(/SCAN memos_fts VIRTUAL TABLE INDEX .*=/);
              else expect(plan.join("\n")).not.toContain("memos_fts");
            }
            const measured = { unrelated, pages: pages.length, metadataEvaluations: touches.count("metadata"),
              eligibleEvaluations: touches.count("eligible"), memoFtsProbes: touches.count("memo_fts"),
              bodyTextEvaluations: touches.count("content_text"), markdownEvaluations: touches.count("content_markdown"),
              sharedSearchEvaluations: touches.count("shared_search") };
            evidence.push(measured);
            const firstPageWork = [];
            for (const includeTotal of [true, false]) {
              touches.reset();
              const page = await listMemos(database, { ...input, includeTotal });
              expect(page.totalCount).toBe(includeTotal ? size : undefined);
              firstPageWork.push({ ids: page.memos.map(memo => memo.id), cursor: page.nextCursor,
                metadata: touches.count("metadata"), body: touches.count("content_text"),
                markdown: touches.count("content_markdown"), shared: touches.count("shared_search") });
            }
            expect(firstPageWork[0].ids).toEqual(firstPageWork[1].ids);
            expect(firstPageWork[0].cursor).toBe(firstPageWork[1].cursor);
            expect(firstPageWork[1].body).toBeLessThan(firstPageWork[0].body);
            expect(firstPageWork[1].shared).toBeLessThan(firstPageWork[0].shared);
            if (query === "needle" && size === 24 && pageSize === 6 && unrelated === 40) {
              console.info("[memo-list-sqlite-explain]", JSON.stringify({ kind: "search", firstPlan, laterPlan }));
            }
          }
          console.info("[memo-list-sqlite-work]", JSON.stringify({ kind: "search", query, size, pageSize, measurements: evidence }));
          // Adding 10x excluded bodies/rows may increase metadata traversal but
          // must not increase scoped body/shared/FTS probes.
          expect({ ...evidence[0], unrelated: 0, metadataEvaluations: 0 })
            .toEqual({ ...evidence[1], unrelated: 0, metadataEvaluations: 0 });
        });
      }
    }
  }
});
