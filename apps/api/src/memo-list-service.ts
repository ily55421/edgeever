import {
  createExcerpt,
  DEFAULT_MEMO_TITLE,
  docToText,
  markdownToDoc,
  getDiagramSummary,
  getInfographicSummary,
  getPosterSummary,
  getTableSummary,
  type MemoSummary,
} from "@edgeever/shared";
import { clampNumber, parseJsonArray } from "./entity-utils";
import {
  memoNotebookAccessSql,
  notebookAccessBinds,
  type NotebookAccess,
} from "./token-notebook-access";
import type { DatabaseAdapter } from "./storage-contract";

export type MemoSummaryRow = {
  id: string;
  notebook_id: string;
  title: string | null;
  excerpt: string;
  content_text?: string | null;
  is_poster?: number;
  shared_table_count?: number | null;
  content_markdown?: string | null;
  title_sort_key?: string;
  total_count?: number;
  tags_json: string;
  is_pinned: number;
  is_archived: number;
  is_deleted: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  revision: number;
};

type MemoListSortMode = "updated-desc" | "updated-asc" | "created-desc" | "created-asc" | "title-asc" | "title-desc";
type MemoListFilterMode = "all" | "tagged" | "untagged" | "pinned";

type MemoListCursor = {
  sort: MemoListSortMode;
  id: string;
  pinned?: number;
  updatedAt?: string;
  createdAt?: string;
  deletedAt?: string | null;
  title?: string;
  titleSortKey?: string;
};

export type ListMemosInput = {
  workspaceId: string;
  includeTotal?: boolean;
  notebookId?: string;
  includeNotebookDescendants?: boolean;
  query?: string;
  tag?: string;
  includeTrash?: boolean;
  sort?: string;
  filter?: string;
  limit?: number;
  cursor?: string;
  notebookAccess?: NotebookAccess;
};

export type ListMemosResult = {
  memos: MemoSummary[];
  totalCount?: number;
  nextCursor: string | null;
};

const DEFAULT_MEMO_LIST_LIMIT = 100;
const MAX_MEMO_LIST_LIMIT = 200;

const memoTableSummary = (row: MemoSummaryRow) => {
  const summary = getTableSummary(row.content_markdown);
  if (summary.tablePreview && row.shared_table_count != null) {
    summary.tablePreview.recordCount = row.shared_table_count;
  }
  return summary;
};

export const mapMemoSummary = (row: MemoSummaryRow): MemoSummary => ({
  id: row.id,
  notebookId: row.notebook_id,
  title: row.title,
  excerpt:
    row.excerpt ||
    createExcerpt(row.content_text ?? "") ||
    createExcerpt(docToText(markdownToDoc(row.content_markdown ?? ""))),
  ...getDiagramSummary(row.content_markdown),
  ...getInfographicSummary(row.content_markdown),
  ...getPosterSummary(row.content_markdown),
  ...(row.is_poster !== undefined ? { poster: Boolean(row.is_poster) } : {}),
  ...memoTableSummary(row),
  tags: parseJsonArray(row.tags_json),
  isPinned: Boolean(row.is_pinned),
  isArchived: Boolean(row.is_archived),
  isDeleted: Boolean(row.is_deleted),
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  deletedAt: row.deleted_at,
});

const normalizeMemoTitle = (value: string | null | undefined) => {
  const title = value?.trim();
  return title || DEFAULT_MEMO_TITLE;
};

const normalizeMemoListSort = (value: string | undefined): MemoListSortMode =>
  value === "updated-asc" ||
  value === "created-desc" ||
  value === "created-asc" ||
  value === "title-asc" ||
  value === "title-desc"
    ? value
    : "updated-desc";

const isTitleSort = (sort: MemoListSortMode): sort is "title-asc" | "title-desc" =>
  sort === "title-asc" || sort === "title-desc";

const normalizeMemoListFilter = (value: string | undefined): MemoListFilterMode =>
  value === "tagged" || value === "untagged" || value === "pinned" ? value : "all";


const encodeMemoListCursor = (
  memo: MemoSummaryRow,
  sort: MemoListSortMode,
  includeTrash: boolean,
) => {
  const cursor: MemoListCursor = { sort, id: memo.id };
  if (includeTrash) cursor.deletedAt = memo.deleted_at;
  else cursor.pinned = memo.is_pinned;

  if (sort === "created-desc" || sort === "created-asc") cursor.createdAt = memo.created_at;
  else if (isTitleSort(sort)) {
    cursor.titleSortKey = memo.title_sort_key ?? normalizeMemoTitle(memo.title).toLocaleLowerCase();
    cursor.updatedAt = memo.updated_at;
  } else cursor.updatedAt = memo.updated_at;

  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const decodeMemoListCursor = (
  value: string | undefined,
  sort: MemoListSortMode,
): MemoListCursor | null => {
  if (!value) return null;

  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    const cursor = JSON.parse(new TextDecoder().decode(bytes)) as Partial<MemoListCursor>;
    return cursor.sort === sort && typeof cursor.id === "string"
      ? cursor as MemoListCursor
      : null;
  } catch {
    return null;
  }
};

const ftsTerms = (value: string) => (value.match(/[\p{L}\p{N}_]+/gu) ?? [])
  .slice(0, 8).map((token) => `"${token}"`);
export const toFtsQuery = (value: string) => ftsTerms(value).join(" ");

export const escapeLike = (value: string) =>
  value.replace(/[\\%_]/g, (character) => `\\${character}`);

export const sharedTableSearch = (
  query: string,
  workspaceId?: string,
  eligibleMemosCte?: string,
) => {
  const terms = [...new Set(ftsTerms(query))];
  const scope = workspaceId === undefined ? "(SELECT workspace_id FROM tree LIMIT 1)" : "?";
  const scopeBindings = workspaceId === undefined ? [] : [workspaceId];
  const scopedToEligibleMemos = eligibleMemosCte !== undefined;
  const likeHit = scopedToEligibleMemos
    ? `SELECT em.id AS table_id, r.search_text, -1 AS term
       FROM ${eligibleMemosCte} em CROSS JOIN ee_table_records r
       WHERE em.shared_table_revision IS NOT NULL AND r.workspace_id = em.workspace_id
         AND r.table_id = em.id AND r.search_text LIKE ? ESCAPE '\\'`
    : `SELECT r.table_id, r.search_text, -1 AS term FROM ee_table_records r
       WHERE r.workspace_id = ${scope} AND r.search_text LIKE ? ESCAPE '\\'`;
  const ftsHit = scopedToEligibleMemos
    ? `SELECT em.id AS table_id, r.search_text, term.key
       FROM json_each(?) term CROSS JOIN ee_table_search f ON ee_table_search MATCH term.value
       JOIN ee_table_records r ON r.id = f.rowid
       JOIN ${eligibleMemosCte} em ON em.id = r.table_id AND em.workspace_id = r.workspace_id
         AND em.shared_table_revision IS NOT NULL`
    : `SELECT r.table_id, r.search_text, term.key
       FROM json_each(?) term CROSS JOIN ee_table_search f ON ee_table_search MATCH term.value
       JOIN ee_table_records r ON r.id = f.rowid WHERE r.workspace_id = ${scope}`;
  const sql = `SELECT hits.table_id,
    COALESCE(MIN(CASE WHEN hits.term = -1 THEN hits.search_text END), MIN(hits.search_text)) AS search_text
    FROM (
      ${likeHit}
      ${terms.length ? `UNION ALL ${ftsHit}` : ""}
    ) hits
    ${scopedToEligibleMemos ? "" : "JOIN memo_contents tc ON tc.memo_id = hits.table_id AND tc.shared_table_revision IS NOT NULL"}
    GROUP BY hits.table_id HAVING MIN(hits.term) = -1${terms.length ? ` OR COUNT(DISTINCT hits.term) = ${terms.length}` : ""}`;
  const bindings = [
    ...(scopedToEligibleMemos ? [] : scopeBindings),
    `%${escapeLike(query)}%`,
    ...(terms.length ? [JSON.stringify(terms), ...(scopedToEligibleMemos ? [] : scopeBindings)] : []),
  ];
  return { sql, bindings };
};

// Probe the existing external-content FTS indexes by rowid. Building a global
// hit list here would repeat all matching documents/records on every page.
const memoListSearch = (query: string) => {
  const like = `%${escapeLike(query)}%`;
  const fts = toFtsQuery(query);
  const terms = [...new Set(ftsTerms(query))];
  const conditions = ["m.title LIKE ? ESCAPE '\\'", "m.tags_json LIKE ? ESCAPE '\\'"];
  const bindings: unknown[] = [like, like];
  if (fts) {
    conditions.push(`EXISTS (
      SELECT 1 FROM memo_search_documents sd CROSS JOIN memos_fts
      WHERE sd.memo_id = m.id AND memos_fts.rowid = sd.id AND memos_fts MATCH ?
    )`);
    bindings.push(fts);
  }
  conditions.push(`EXISTS (
    SELECT 1 FROM memo_contents search_contents
    WHERE search_contents.memo_id = m.id AND search_contents.content_text LIKE ? ESCAPE '\\'
  )`);
  bindings.push(like);
  conditions.push(`EXISTS (
    SELECT 1 FROM memo_contents table_contents
    WHERE table_contents.memo_id = m.id AND table_contents.shared_table_revision IS NOT NULL
      AND (EXISTS (
        SELECT 1 FROM ee_table_records r
        WHERE r.workspace_id = m.workspace_id AND r.table_id = m.id AND r.search_text LIKE ? ESCAPE '\\'
      )${terms.length ? ` OR NOT EXISTS (
        SELECT 1 FROM json_each(?) term WHERE NOT EXISTS (
          SELECT 1 FROM ee_table_records r CROSS JOIN ee_table_search
          WHERE r.workspace_id = m.workspace_id AND r.table_id = m.id
            AND ee_table_search.rowid = r.id AND ee_table_search MATCH term.value
        )
      )` : ""})
  )`);
  bindings.push(like, ...(terms.length ? [JSON.stringify(terms)] : []));
  return { sql: `(${conditions.join(" OR ")})`, bindings };
};

export const listMemos = async (
  database: DatabaseAdapter,
  input: ListMemosInput,
): Promise<ListMemosResult> => {
  const notebookId = input.notebookId;
  const query = input.query?.trim();
  const tag = input.tag?.trim();
  const includeTrash = input.includeTrash === true;
  const sort = normalizeMemoListSort(input.sort);
  const filter = normalizeMemoListFilter(input.filter);
  const limit = clampNumber(input.limit ?? DEFAULT_MEMO_LIST_LIMIT, 1, MAX_MEMO_LIST_LIMIT);
  const cursor = decodeMemoListCursor(input.cursor, sort);
  const deletedClause = includeTrash ? "m.is_deleted = 1" : "m.is_deleted = 0";
  const titleSortExpression = (alias: string) =>
    `LOWER(COALESCE(NULLIF(${alias}.title, ''), '${DEFAULT_MEMO_TITLE}'))`;
  const baseConditions = ["m.workspace_id = ?", deletedClause];
  const baseBinds: unknown[] = [input.workspaceId];

  if (notebookId) {
    if (input.includeNotebookDescendants) {
      baseConditions.push(
        `m.notebook_id IN (
           WITH RECURSIVE descendants(id) AS (
             SELECT id FROM notebooks
             WHERE workspace_id = ? AND id = ? AND is_deleted = 0
             UNION
             SELECT n.id FROM notebooks n
             INNER JOIN descendants d ON n.parent_id = d.id
             WHERE n.workspace_id = ? AND n.is_deleted = 0
           )
           SELECT id FROM descendants
         )`,
      );
      baseBinds.push(input.workspaceId, notebookId, input.workspaceId);
    } else {
      baseConditions.push("m.notebook_id = ?");
      baseBinds.push(notebookId);
    }
  }
  if (input.notebookAccess?.restricted) {
    baseConditions.push(memoNotebookAccessSql("m.notebook_id", input.notebookAccess, "read"));
    baseBinds.push(...notebookAccessBinds(input.notebookAccess, "read"));
  }
  if (tag) {
    baseConditions.push(
      "EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.workspace_id = ? AND mt.normalized_name = LOWER(?))",
    );
    baseBinds.push(input.workspaceId, tag);
  }
  if (filter === "tagged") baseConditions.push("m.tags_json <> '[]'");
  else if (filter === "untagged") baseConditions.push("m.tags_json = '[]'");
  else if (filter === "pinned") baseConditions.push("m.is_pinned = 1");

  const getOrderBy = (alias: string, storedTitleKey = true) => {
    if (includeTrash) return `${alias}.deleted_at DESC, ${alias}.id DESC`;
    if (sort === "created-desc") return `${alias}.is_pinned DESC, ${alias}.created_at DESC, ${alias}.id DESC`;
    if (sort === "created-asc") return `${alias}.is_pinned DESC, ${alias}.created_at ASC, ${alias}.id ASC`;
    if (sort === "updated-asc") return `${alias}.is_pinned DESC, ${alias}.updated_at ASC, ${alias}.id ASC`;
    if (isTitleSort(sort)) {
      const direction = sort === "title-desc" ? "DESC" : "ASC";
      const key = storedTitleKey ? `${alias}.title_sort_key` : titleSortExpression(alias);
      return `${alias}.is_pinned DESC, ${key} ${direction}, ${alias}.updated_at DESC, ${alias}.id DESC`;
    }
    return `${alias}.is_pinned DESC, ${alias}.updated_at DESC, ${alias}.id DESC`;
  };

  const includeTotal = input.includeTotal !== false;
  const search = query ? memoListSearch(query) : null;
  // SQLite can reorder tag EXISTS into a late semijoin. A lazy CASE keeps all
  // expensive search probes behind the current scope even under that plan.
  const scopedSearch = search
    ? { sql: `CASE WHEN ${baseConditions.join(" AND ")} THEN ${search.sql} ELSE 0 END`,
      bindings: [...baseBinds, ...search.bindings] }
    : null;
  const columns = `m.id, m.workspace_id, m.notebook_id, m.title, m.excerpt, m.tags_json, m.is_pinned,
    m.is_archived, m.is_deleted, m.created_at, m.updated_at, m.deleted_at,
    ${titleSortExpression("m")} AS title_sort_key`;
  const hasContents = "EXISTS (SELECT 1 FROM memo_contents contents WHERE contents.memo_id = m.id)";
  const ranges: { sql: string; bindings: unknown[]; orderBy?: string }[] = [];
  let cursorPositionCte: string | null = null;
  let cursorPositionBinds: unknown[] = [];
  if (cursor) {
    if (includeTrash) {
      ranges.push({ sql: "(m.deleted_at, m.id) < (?, ?)", bindings: [cursor.deletedAt ?? "", cursor.id] });
    } else if (sort === "created-asc") {
      ranges.push({ sql: "(m.is_pinned < ? OR (m.is_pinned = ? AND (m.created_at > ? OR (m.created_at = ? AND m.id > ?))))",
        bindings: [cursor.pinned ?? 0, cursor.pinned ?? 0, cursor.createdAt ?? "", cursor.createdAt ?? "", cursor.id] });
    } else if (sort === "updated-asc") {
      ranges.push({ sql: "(m.is_pinned < ? OR (m.is_pinned = ? AND (m.updated_at > ? OR (m.updated_at = ? AND m.id > ?))))",
        bindings: [cursor.pinned ?? 0, cursor.pinned ?? 0, cursor.updatedAt ?? "", cursor.updatedAt ?? "", cursor.id] });
    } else if (isTitleSort(sort)) {
      if (typeof cursor.titleSortKey === "string") {
        cursorPositionCte = "cursor_position AS MATERIALIZED (SELECT ? AS title_sort_key)";
        cursorPositionBinds = [cursor.titleSortKey];
      } else {
        cursorPositionCte = `cursor_position AS MATERIALIZED (SELECT COALESCE(
          (SELECT ${titleSortExpression("cm")} FROM memos cm WHERE cm.id = ? AND cm.workspace_id = ?),
          ?
        ) AS title_sort_key)`;
        cursorPositionBinds = [cursor.id, input.workspaceId, cursor.title ?? ""];
      }
      const position = "(SELECT title_sort_key FROM cursor_position)";
      const key = titleSortExpression("m");
      // Mixed title/time directions cannot share a simple tuple comparison.
      // These disjoint, ordered ranges seek every index prefix. Later ranges
      // have a zero LIMIT when an earlier range already filled the page.
      ranges.push(
        { sql: `m.is_pinned = ? AND ${key} = ${position} AND (m.updated_at, m.id) < (?, ?)`,
          bindings: [cursor.pinned ?? 0, cursor.updatedAt ?? "", cursor.id],
          // SQLite otherwise re-sorts the entire equal-title group: it does
          // not eliminate a constant expression-index key from ORDER BY.
          orderBy: "m.updated_at DESC, m.id DESC" },
        { sql: `m.is_pinned = ? AND ${key} ${sort === "title-desc" ? "<" : ">"} ${position}`,
          bindings: [cursor.pinned ?? 0] },
        { sql: "m.is_pinned < ?", bindings: [cursor.pinned ?? 0] },
      );
    } else {
      const timestamp = sort === "created-desc" ? "created_at" : "updated_at";
      ranges.push({ sql: `(m.is_pinned, m.${timestamp}, m.id) < (?, ?, ?)`,
        bindings: [cursor.pinned ?? 0, (sort === "created-desc" ? cursor.createdAt : cursor.updatedAt) ?? "", cursor.id] });
    }
  }
  if (!ranges.length) ranges.push({ sql: "1 = 1", bindings: [] });

  const ctes: string[] = [];
  const bindings: unknown[] = [];
  if (includeTotal) {
    if (scopedSearch) {
      // An explicitly requested exact total must visit the full scope once.
      // Reuse those matches for this request's page, never for continuations.
      ctes.push(`candidates AS MATERIALIZED (
        SELECT ${columns} FROM memos m
        WHERE ${baseConditions.join(" AND ")} AND ${hasContents} AND ${scopedSearch.sql}
      )`);
      bindings.push(...baseBinds, ...scopedSearch.bindings);
      ctes.push("total AS MATERIALIZED (SELECT COUNT(*) AS count FROM candidates)");
    } else {
      ctes.push(`total AS MATERIALIZED (
        SELECT COUNT(*) AS count FROM memos m WHERE ${baseConditions.join(" AND ")}
      )`);
      bindings.push(...baseBinds);
    }
  }
  if (cursorPositionCte) {
    ctes.push(cursorPositionCte);
    bindings.push(...cursorPositionBinds);
  }
  if (includeTotal && scopedSearch) {
    ctes.push(`page AS MATERIALIZED (
      SELECT m.* FROM candidates m WHERE ${ranges.map(range => `(${range.sql})`).join(" OR ")}
      ORDER BY ${getOrderBy("m")} LIMIT ?
    )`);
    bindings.push(...ranges.flatMap(range => range.bindings), limit + 1);
  } else {
    const index = includeTrash ? "trash" : sort === "created-desc" || sort === "created-asc" ? "created"
      : sort === "title-asc" ? "title_asc" : sort === "title-desc" ? "title_desc" : "updated";
    for (const [indexInPage, range] of ranges.entries()) {
      const priorCounts = ranges.slice(0, indexInPage)
        .map((_, previous) => `(SELECT COUNT(*) FROM page_${previous})`);
      const remaining = priorCounts.length ? `MAX(0, ? - ${priorCounts.join(" - ")})` : "?";
      ctes.push(`page_${indexInPage} AS MATERIALIZED (
        SELECT ${columns} FROM memos m INDEXED BY idx_memos_workspace_list_${index}
        WHERE ${baseConditions.join(" AND ")} AND (${range.sql}) AND ${hasContents}${scopedSearch ? ` AND ${scopedSearch.sql}` : ""}
        ORDER BY ${range.orderBy ?? getOrderBy("m", false)} LIMIT ${remaining}
      )`);
      bindings.push(...baseBinds, ...range.bindings, ...(scopedSearch?.bindings ?? []), limit + 1);
    }
    ctes.push(`page AS MATERIALIZED (${ranges.map((_, indexInPage) => `SELECT * FROM page_${indexInPage}`).join(" UNION ALL ")})`);
  }
  const finalColumns = `page.id, page.notebook_id, page.title, page.excerpt, page.tags_json, page.is_pinned,
    page.is_archived, page.is_deleted, page.created_at, page.updated_at, page.deleted_at, mc.revision,
    mc.content_text, mc.content_markdown, page.title_sort_key,
    CASE WHEN mc.shared_table_revision IS NOT NULL THEN (
      SELECT row_count FROM ee_table_heads WHERE workspace_id = page.workspace_id AND table_id = page.id
    ) END AS shared_table_count`;
  const sql = includeTotal
    ? `WITH ${ctes.join(",\n")}\nSELECT ${finalColumns}, total.count AS total_count
       FROM total LEFT JOIN page ON 1 = 1
       LEFT JOIN memo_contents mc ON mc.memo_id = page.id
       ORDER BY ${getOrderBy("page")}`
    : `WITH ${ctes.join(",\n")}\nSELECT ${finalColumns}
       FROM page INNER JOIN memo_contents mc ON mc.memo_id = page.id
       ORDER BY ${getOrderBy("page")}`;
  const result = await database.prepare(sql).bind(...bindings).all<MemoSummaryRow>();
  const rows = result.results.filter((row) => row.id != null);
  return {
    memos: rows.slice(0, limit).map(mapMemoSummary),
    ...(includeTotal ? { totalCount: result.results[0]?.total_count ?? rows.length } : {}),
    nextCursor: rows.length > limit ? encodeMemoListCursor(rows[limit - 1], sort, includeTrash) : null,
  };
};
