# Saving Markdown into a Wiki

This is the integration guide for **external applications** (scripts, CLI tools, sync daemons, AI agents, other note apps) that need to keep Markdown files inside an EdgeEver **Wiki**. It defines the data model, the naming standard, the HTTP contract, the reference implementation, and the acceptance checks.

> 💡 **Scope**: this document is about *programmatic* publishing. Importing an exported archive through **Settings → Backup & Import → Import from Other Apps** is covered by the [Third-Party Notes Import Guide](note-migration-guide.en-US.md).

---

## 1. Prerequisites

| Requirement | Detail |
| --- | --- |
| Server version | Must include migration `0110_notebook_section.sql` (Wiki section support). Older instances silently ignore `section`; see [§8](#8-limitations-and-compatibility). |
| Authentication | A user session token (`POST /api/v1/auth/login`) or an API token created in **Settings → API Tokens**. |
| Scopes | `write:notebooks`, `write:memos`, `read:memos`, `read:notebooks`, `read:resources`. |
| Network | The instance must be reachable over HTTP(S). Local desktop instances also expose the same API on their loopback port. |

Create a scoped token for a publishing job (requires a user session, not another token):

```bash
curl -sS -X POST "$BASE/api/v1/api-tokens" \
  -H "Authorization: Bearer $SESSION" -H "Content-Type: application/json" \
  -d '{"name":"wiki-publisher","scopes":["read:notebooks","write:notebooks","read:memos","write:memos","read:resources"]}'
# => { "token": "eev_<64 hex>", "apiToken": { ... } }
```

The token value is returned **once**. Store it as a secret.

---

## 2. Data model: what a Wiki actually is

A Wiki is not a separate table. It is a **root notebook marked with `section = 'wiki'`**, and everything below it is an ordinary notebook subtree:

```text
Wiki root (notebook, section = "wiki", parentId = null)
├── Chapter (notebook, section = "wiki", parentId = <root>)
│   └── Note (memo)                 ← one Markdown document
└── Another chapter
    └── Note (memo)
```

Consequences that drive the whole standard:

- **Chapter = notebook, document = memo.** Publishing a file means creating a memo inside the target notebook.
- **Section is inherited.** A notebook created with a `parentId` always takes its parent's `section`, so you only set `section` on the Wiki root. Moving a notebook to another section (`PATCH /api/v1/notebooks/:id` with a different `parentId`) moves its whole subtree.
- Wikis get the full notebook feature set for free: search, tags, sharing, export, backups, and offline/desktop sync.

---

## 3. Directory → structure mapping (the standard)

Treat the local directory layout as the contract:

| Local | Server |
| --- | --- |
| `--wiki "Team Wiki"` | Root notebook named `Team Wiki`, `section = "wiki"`, `parentId = null` |
| `--path "Handbook/Network"` | Two nested notebooks `Handbook` → `Network` under the root |
| `docs/setup/dns.md` | Memo in the innermost notebook, `externalId = "setup/dns.md"` |
| `docs/setup/img/flow.png` | Resource attached to `dns.md` (after upload), referenced by `/api/v1/resources/<id>/blob` |

Rules:

1. **One `--dir` (or one API `notebookId`) maps to exactly one notebook.** To publish several chapters in one run, run once per chapter — or recurse with direct sub-directory mirroring (see next point).
2. `--mirror-dirs` collects `*.md` / `*.markdown` from sub-directories but **still imports all of them into the same notebook**; the sub-path only survives inside `externalId`. Publishing per-directory chapters requires one call per directory.
3. Hidden entries (names starting with `.`) are skipped.
4. Files are processed in a deterministic order (locale-aware name sort), so a re-run produces the same batch composition.

---

## 4. Markdown conventions (the standard)

### 4.1 Title

Resolution order, first match wins:

1. front matter `title:`
2. the first ATX H1 (`# ...`) in the body
3. the file name without extension

The title is truncated to **160 characters** (server limit). When the title came from the H1 or the front matter, the H1 line is removed from the body so the note does not render a duplicate heading — pass `--keep-h1` to keep it.

### 4.2 Front matter

Only these keys are mapped; everything else is ignored:

| Key | Maps to | Notes |
| --- | --- | --- |
| `title` | memo title | ≤ 160 chars |
| `tags` | memo tags | YAML list or comma-separated string, ≤ 100 tags |
| `createdAt` | memo `created_at` | ISO 8601 |
| `updatedAt` | memo `updated_at` / import `source_updated_at` | ISO 8601 |
| `date` | fallback for `createdAt` | ISO 8601 |

Front matter is **not** kept in the stored body by the reference publisher: its values become real API fields instead. (Files imported through the desktop UI keep their front matter as note properties; that is a different code path.)

### 4.3 Images

- Reference images with a **path relative to the Markdown file**: `![alt](./img/flow.png)`. Absolute URLs (`http:`, `https:`, `data:`) and anchors are left untouched.
- Supported extensions: `.png .jpg .jpeg .gif .webp .svg .bmp .avif`.
- **≤ 100 MiB per file** through `POST /api/v1/memos/:id/resources`. Larger files must use the resumable API (`POST /api/v1/memos/:id/resource-uploads` + part uploads + `/api/v1/resource-uploads/:id/complete`).
- The **alt text is the reuse key.** On a re-run the publisher looks for an image with the same alt text that the memo already renders from a resource, compares the resource byte size with the local file, and reuses the existing URL when they match. Keep alt text meaningful and stable; avoid generic duplicates such as `![](img.png)`.
- Images cannot be uploaded before the memo exists — the flow is always *import text → upload → rewrite body* ([§5.4](#54-two-phase-write-back-sequence)).

### 4.4 Links

| Goal | Markdown |
| --- | --- |
| Link to another note | `[text](#memo=<memoId>)` |
| Link to an uploaded file | `[text](/api/v1/resources/<resourceId>/blob)` |
| External link | ordinary `[text](https://…)` |

Do not hand-write `/api/v1/resources/...` URLs for local files; let the upload step produce them. A relative link to another local `.md` file is stored verbatim and will not resolve — convert it to `#memo=` after the target note exists.

### 4.5 Supported Markdown dialect

CommonMark plus:

- GFM tables, task lists, strikethrough
- Fenced code blocks with a language tag (` ```sql `) and syntax highlighting
- Math: `$inline$` and `$$block$$` (KaTeX)
- YAML front matter
- Consecutive image paragraphs merge into an image gallery in the renderer
- 3+ consecutive blank lines are preserved as an empty paragraph

### 4.6 Do not write these by hand

- `<!-- edgeever-table-v1:… -->` structured table markers — they are generated by the structured-table feature and will not survive round-trips when hand-written.
- Placeholder tokens such as `EDGEVERRESOURCEID` — they belong to the single-image note endpoint (`POST /api/v1/memos/with-image`), not to bulk import.

### 4.7 Encoding

UTF-8, with or without BOM (the publisher strips BOM). `LF` and `CRLF` are both accepted; content is normalised to `\n` before it is sent.

---

## 5. HTTP contract

All endpoints are under `/api/v1` and require `Authorization: Bearer <session or api token>`.

### 5.1 Authentication

```bash
curl -sS -X POST "$BASE/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"owner","password":"<password>","deviceId":"wiki-publisher-v1","locale":"en"}'
# => { "sessionToken": "...", "user": { ... } }
```

`deviceId` must be **at least 16 characters** — shorter values fail schema validation. Prefer an API token for unattended jobs: sessions expire, tokens do not (unless you set `expiresAt`).

### 5.2 Note identity (idempotency key)

The server stores an import source per note: `third-party-<format>-<importId>` plus the item's `externalId`.

- **`importId`** identifies one publishing job. Re-derive it deterministically (the reference implementation hashes `wiki + path + dir`) so retries hit the same source instead of duplicating notes.
- **`externalId`** identifies one document inside that job (the file's relative path, ≤ 512 chars).

A repeated `(importId, externalId)` pair returns `status: "skipped"`, `reason: "already_imported"`, plus the **existing memo**. That is the hook the publisher uses to attach images to an already-imported note.

Keep the relative path stable: renaming a file changes `externalId` and therefore creates a **new** note, leaving the old one behind.

### 5.3 Endpoints

| Purpose | Request | Key response |
| --- | --- | --- |
| Capabilities | `GET /api/v1/imports/capabilities` | `{ protocolVersion: 1, maxBatchSize: 25, formats: [...], importContext, accountId }` |
| List notebooks | `GET /api/v1/notebooks` | `{ notebooks: [{ id, name, parentId, section, … }] }` |
| Create notebook | `POST /api/v1/notebooks` `{ name, parentId, section }` | `{ notebook: { id, name, parentId, section } }` |
| Move / rename | `PATCH /api/v1/notebooks/:id` `{ name?, parentId? }` | `{ notebook }` |
| Import Markdown | `POST /api/v1/imports/memos` | per-item results |
| Upload an image | `POST /api/v1/memos/:id/resources` (multipart `file`) | `{ resource: { id, … } }` |
| Resource metadata | `GET /api/v1/resources/:id/metadata` | `{ byteSize, updatedAt }` |
| Resource bytes | `GET /api/v1/resources/:id/blob` | binary, `Content-Type` = MIME |
| Read a note | `GET /api/v1/memos/:id` | `{ memo: { id, title, contentMarkdown, revision, contentHash, tags } }` |
| Open an edit session | `POST /api/v1/memos/:id/edit-sessions` | `{ editSession: { id } }` |
| Save a note body | `PATCH /api/v1/memos/:id` | `{ memo }` |

Constraints worth remembering: notebook `name` 1–80 chars; `section ∈ {notebook, wiki}`; import batch 1–25 items; memo title ≤ 160; tags ≤ 100; `externalId` ≤ 512.

#### Import body

```jsonc
{
  "importId": "3f7c1f5e-9b1f-4b3e-8b0a-6f2f0a9d4c11", // stable UUID per job
  "format": "markdown",
  "notebookId": "nb_...",
  "dryRun": false,
  "items": [
    {
      "externalId": "setup/dns.md",
      "title": "DNS setup",
      "contentMarkdown": "# DNS setup\n\n...",
      "tags": ["network"],
      "createdAt": "2024-05-01T09:00:00.000Z",
      "updatedAt": "2024-06-01T09:00:00.000Z"
    }
  ]
}
```

Per-item results come back in the **same order as the batch**:

| `status` | Meaning |
| --- | --- |
| `created` | Newly created; `memo` is the created note |
| `skipped` | Already imported; `reason: "already_imported"` (or `notebook_access_denied` for restricted tokens), `memo` is the existing note |
| `would_create` | `dryRun: true`, nothing written |
| `failed` | `error` explains why; the rest of the batch still runs |

Optional guard: send the `importContext` string from `/imports/capabilities` back as the `x-edgeever-import-context` header. If the account or workspace changed mid-job the server answers `409 import_identity_changed` instead of writing into the wrong workspace.

#### Saving the body after images

`PATCH /api/v1/memos/:id` requires a full optimistic-lock triple whenever the body changes:

```jsonc
{
  "expectedRevision": 1,
  "expectedContentHash": "…",   // memo.contentHash from the read
  "editSessionId": "es_…",      // from POST /edit-sessions
  "contentMarkdown": "…"
}
```

| Failure | Status | Code |
| --- | --- | --- |
| Missing `editSessionId` / `expectedContentHash` / `expectedRevision` | 428 | `edit_session_required` |
| `expectedContentHash` no longer matches | 409 | `content_conflict` |
| `expectedRevision` no longer matches | 409 | `revision_conflict` |

On a conflict: re-read the memo and retry once with fresh values. Never blindly retry with the stale triple.

### 5.4 Two-phase write-back sequence

```text
for each batch of ≤ 25 documents:
  POST /imports/memos {importId, notebookId, dryRun, items}
  ├─ created | skipped  → memo
  └─ for each local image in the document:
        reuse? GET /resources/<id>/metadata → compare byteSize
        otherwise POST /memos/<memoId>/resources (multipart)
     if rewritten body != memo.contentMarkdown:
        POST /memos/<memoId>/edit-sessions
        PATCH /memos/<memoId> {expectedRevision, expectedContentHash, editSessionId, contentMarkdown}
```

Why this shape: a resource must belong to a memo, so the note has to exist first; and rewriting the body is a normal user-visible edit, so it goes through the same edit-session lock the editor uses.

### 5.5 Error codes

| Code | Status | Typical cause |
| --- | --- | --- |
| `unauthorized` | 401 | Missing/expired token, wrong password |
| `forbidden` / `notebook_access_denied` | 403 | Token whitelist does not cover the target notebook |
| `not_found` | 404 | Unknown notebook, memo, or resource |
| `invalid_import_items` | 400 | Empty batch, more than 25 items, malformed item |
| `import_identity_changed` | 409 | `x-edgeever-import-context` no longer matches |
| `edit_session_required` | 428 | Body update without the lock triple |
| `content_conflict` / `revision_conflict` | 409 | Note changed after it was read |
| `multipart_upload_required` | 413 | File > 100 MiB on the simple upload endpoint |

---

## 6. Reference implementation

`scripts/publish-wiki-markdown.mjs` is a zero-dependency publisher (Node/Bun built-ins + `fetch`) that implements everything above. Copy the single file into an external application, or call it as-is.

```bash
bun scripts/publish-wiki-markdown.mjs \
  --base-url http://127.0.0.1:8787 \
  --token "$EDGE_EVER_TOKEN" \
  --wiki "Team Wiki" --path "Handbook/Network" --dir ./docs --mirror-dirs
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--base-url` | `http://127.0.0.1:8787` | Instance origin |
| `--token` | — | API token (preferred) |
| `--username` / `--password` | — | Session login when no token is given |
| `--wiki` | `团队知识库` | Root notebook name (`section = "wiki"`) |
| `--path` | — | Chapter path under the root, `/`-separated |
| `--dir` | `.` | Directory containing the Markdown files |
| `--mirror-dirs` | off | Recurse into sub-directories |
| `--import-id` | derived | Stable UUID from `wiki + path + dir` |
| `--dry-run` | off | Report only, write nothing |
| `--keep-h1` | off | Keep the H1 even when it became the title |

A run performs: ensure the Wiki root (verifying `section === "wiki"` on the created notebook) → ensure each chapter → import in batches of 25 → upload/rewrite images → PATCH the body when it changed → print a JSON summary:

```jsonc
{
  "notebookId": "nb_…",
  "total": 48, "created": 48, "skipped": 0, "updated": 0, "failed": 0,
  "results": [{ "file": "01-intro.md", "status": "created", "memoId": "memo_…", "revision": 1 }],
  "importId": "…"
}
```

Exit code is `1` when any item failed, so cron jobs and CI can gate on it.

### 6.1 Idempotency

Three independent layers keep a re-run quiet:

1. `importId + externalId` → the import returns `skipped` with the existing memo.
2. An image the memo already renders with the same alt text **and** the same byte size is reused, not re-uploaded.
3. The body is only PATCHed when the resolved Markdown differs from `memo.contentMarkdown`; otherwise the item stays `skipped` and the revision does not move.

Consequences: a no-op re-run reports `skipped` for every file and leaves every `revision` untouched; an edited file reports `updated` and exactly one new revision; a replaced image with identical size and alt text is **not** detected (documented trade-off, see [§8](#8-limitations-and-compatibility)).

### 6.2 Failure handling

- A per-item failure is recorded in `results[]` with `status: "failed"` and the message; the batch keeps going.
- A whole-request failure (auth, unknown notebook, schema) aborts with a message on stderr and exit code `1` — fix the input, then re-run: already-published notes are skipped.
- If the created root notebook comes back with a different `section`, the run aborts immediately rather than dumping files into the ordinary notebook tree.

---

## 7. Acceptance checklist

Run these before trusting a new integration:

| # | Check | Expected |
| --- | --- | --- |
| 1 | Publish into a fresh Wiki | Root notebook has `section = "wiki"`, `parentId = null` |
| 2 | Chapters | Each chapter notebook inherits `section = "wiki"` |
| 3 | Note count/titles | One memo per file, titles from front matter > H1 > file name |
| 4 | Body | H1 removed when it became the title (unless `--keep-h1`) |
| 5 | Tables and code | GFM tables and fenced code with language survive round-trip |
| 6 | Images | `![alt](/api/v1/resources/<id>/blob)` and `GET …/blob` returns `200` with the original bytes |
| 7 | Tags | `tags` from front matter appear on the memo |
| 8 | Re-run | All items `skipped`; revisions unchanged |
| 9 | Edited file | Exactly one `updated`; new revision; other files still `skipped` |
| 10 | `--dry-run` | Reports `would_create` / `skipped`, writes nothing |
| 11 | Cleanup | No duplicate notebooks after several runs of the same job |

The reference implementation was verified end-to-end against an isolated instance created from an empty data directory (migrations `0001`–`0110` applied by the server on first start): 18/18 checks passed, covering checks 1–10 plus `GET /api/v1/resources/<id>/metadata` reuse on the second run.

---

## 8. Limitations and compatibility

- **Older instances.** Without migration `0110_notebook_section.sql`, `section` is not part of the notebook schema. The reference publisher detects this (the created notebook does not report `section = "wiki"`) and aborts instead of publishing into the ordinary notebook tree.
- **No remote deletion or move.** The publisher only creates and updates. Deleting a local file leaves the note; renaming it creates a second note unless `externalId` is preserved.
- **Content, not history.** Updates overwrite the body through the edit-session lock; they do not merge.
- **Image change detection** is alt text + byte size. A same-size replacement of an image is not re-uploaded.
- **`--mirror-dirs` flattens.** Sub-directory names live only in `externalId`; create one chapter per call if you need per-directory notebooks.
- **100 MiB simple-upload ceiling.** Larger assets need the resumable upload endpoints, which the reference script does not implement.

---

## 9. Related docs

- [Third-Party Notes Import Guide](note-migration-guide.en-US.md) — one-click import of Evernote / Obsidian / Joplin / Notion / SiYuan / flomo exports.
- [Third-party import design](third-party-import-plan.md) — how the import pipeline and deduplication work internally.
- [Best practices](best-practices.md) — workspace, capture, and publishing workflows.
