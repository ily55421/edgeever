# Wiki Summary Analysis Workflow

This document records the reusable workflow for turning every note under a selected Wiki directory into one offline HTML summary, then showing that summary both under the left-side **Summary Analysis** root and under the original Wiki directory. The workflow has been completed and verified on the 《MySQL实战45讲》 and 《软件测试52讲》 courses. When applying it to another course, replace only the course configuration (directory, dynamically loaded baseline, template data, filenames and verification expectations); do not copy historical course numbers or resource IDs. Prefer a reusable script chain for building and publishing instead of rewriting one-off drivers for every course.

## 1. Outcome and data model

```text
Selected Wiki root (notebook, section = "wiki")
├── Chapter directories (notebook, section inherited as "wiki")
│   ├── Original note 1
│   ├── Original note 2
│   └── ...
└── Summary note (memo, still in the original Wiki root)
    ├── Readable Markdown summary
    ├── HTML attachment: /api/v1/resources/<id>/blob
    └── Tag: summary-analysis

Left-side "Summary Analysis" root
└── Shows the same summary note through the summary-analysis tag
```

The important point is that **one summary note appears in two places; it is not duplicated**:

| Display location | How it works |
| --- | --- |
| Original Wiki directory | The summary note's `notebookId` points to the target Wiki root, so it sits alongside the original course notes |
| Left-side "Summary Analysis" root | `SummaryAnalysisSection.tsx` queries notes by the reserved `summary-analysis` tag; it is not a physical folder |
| Original course notes | Remain in their chapter directories unchanged and are never copied or moved |

After creating the summary, add the `summary-analysis` association to the summary note. In the editor, the same operation is available through the “关联到总结分析” checkbox in the note's more menu. A script can include the tag directly when creating or updating the note.

## 2. Prerequisites

| Requirement | Detail |
| --- | --- |
| Running instance | EdgeEver local or Offline instance is running and `/api/health` returns `ok: true`; Wiki support including migration `0110_notebook_section.sql` is installed |
| Target directory | Already exists in the Wiki. The root or target node has `section = "wiki"`; the root and any child chapter IDs can be confirmed |
| Authentication | Log in as `owner` through `POST /api/v1/auth/login`, or use an API token with note read/create, resource upload and note update access |
| Source and manifest | The current Wiki notes can be read. If a local prepared directory or manifest exists, every referenced source path must exist |
| Tools | Node, Bun, the project's Playwright dependency and the current project's `apps/web` build environment. Prefer the existing project Playwright browser; do not automatically install extra browsers |
| File locations | Keep the final HTML in the user-selected course directory. Keep helper scripts, verification reports and screenshots in the session scratch directory or project `Temp/` |

Never write the login password or session token into reports, logs or repository files.

### 2.1 Local offline account and password files

The EdgeEver Offline desktop app on Windows has no fixed default password; the account and password live in the current user's data directory and are not committed to the repository:

| File | Location | Purpose |
| --- | --- | --- |
| `offline-instance.json` | `%APPDATA%\EdgeEver Offline\local-server\offline-instance.json` | `port` and `password` (64 hex characters) of the running instance |
| `edgeever-secrets.json` | `%APPDATA%\EdgeEver Offline\local-server\edgeever-secrets.json` | persisted `authPassword`, matching the login password above |

- Log in as `owner` with the `password` field of `offline-instance.json`; use its `port` as well instead of guessing ports.
- The password is generated once when `offline-instance.json` is missing and reused across restarts; deleting that file or recreating the user data directory rotates it.
- Read-only example (never write the password into scripts or the repository):

```powershell
$cfg = Get-Content (Join-Path $env:APPDATA 'EdgeEver Offline\local-server\offline-instance.json') -Raw | ConvertFrom-Json
# use $cfg.port and $cfg.password to call http://127.0.0.1:$($cfg.port)/api/v1/auth/login
```

## 3. Confirm the target Wiki directory and scope

1. Read `GET /api/v1/notebooks` and locate the target Wiki root by name or known ID. Verify `section === "wiki"` and record the ID. If the target is a chapter, record its actual `notebookId`.
2. List all notes in the target scope through `GET /api/v1/memos`. Hierarchical Wikis must pass `includeDescendants=1` and loop over `nextCursor` until there is no next page. Guard against a repeated cursor.
3. Confirm the child notebook structure and record each source note's directory, ID, title, tags, revision and content hash. Do not substitute the number of folders for the actual note scope.
4. Do not pass the string `"true"` for `includeDescendants`; the current client serializes the flag as query value `1`.
5. Exclude or separately identify the summary note itself so the source count stays accurate. All original notes retain their original ID, directory, tags and body.

Recommended pagination shape:

```javascript
const notes = [];
let cursor;
const seen = new Set();
do {
  const query = new URLSearchParams({
    notebookId: targetNotebookId,
    includeDescendants: "1",
    limit: "100",
  });
  if (cursor) query.set("cursor", cursor);
  const page = await api(`/api/v1/memos?${query}`);
  notes.push(...page.memos);
  cursor = page.nextCursor;
  if (cursor) {
    assert(!seen.has(cursor), "repeated pagination cursor");
    seen.add(cursor);
  }
} while (cursor);
```

## 4. Read every source and build independent data

Do not count only cards or titles; read the full body of every source:

1. For every note in scope call `GET /api/v1/memos/:id` and record the complete Markdown, title, source directory and resource references.
2. If a prepared directory or manifest is available, compare each note with its source file. Only newline normalization and mapped resource URLs may be normalized; never remove paragraphs to manufacture a match.
3. Record actual coverage: total sources, numbered lessons, supplementary items, per-directory distribution and whether each source was read.
4. Build an independent summary structure for each source with at least a stable ID, title, directory, source path, one-sentence conclusion, mechanism, practice guidance and pitfall or boundary.
5. Distinguish source facts, historical version notes, curator-added guidance and teaching simulations. Do not describe an HTML simulation as a real database experiment.
6. When there are many sources or long bodies (for example more than 30 notes or 300 KB), read in chapter or topic groups; keep each group at no more than 8 notes or about 80 KB to avoid truncated summary reports. Each source may first be split into its own file, with ID, chapter, title and byte size recorded in the manifest.
7. Write grouped summaries to structured JSON files (for example `{ group, readSourceIds, notes: [{ id, title, conclusion, mechanism, practice, caveat, keywords }] }`) instead of only pasting large JSON into a subagent's final report. If a subagent cannot write files or its report is truncated, the parent session writes the file and fills only the missing memo IDs; do not rerun the whole group or rewrite already verified output.
8. Validate before building: all source ID sets match, with no duplicates/missing/unknown IDs; `conclusion`, `mechanism`, `practice`, `caveat` and `keywords` are non-empty and reasonably sized; report manifest count vs. notes count per group.
9. Use a course-level controlled topic vocabulary (mapped by chapter or lesson number) instead of letting each note invent its own topic. In practice, an initial 51 fine-grained topics made filtering useless; consolidating to 16 capability domains fixed it. Optionally extract the source date from `> 作者：… · 日期：YYYY-MM-DD` for version caveats.

## 5. Build the offline HTML summary

1. First organize cross-source knowledge: core threads, dependencies, troubleshooting entry points, comparison tables, version differences and a review checklist. Store the knowledge threads, task entry table, comparison table, cross-source insight panels and review checklist as structured configuration (for example meta JSON), then add per-source summaries instead of only splicing excerpts.
2. Build from a template: keep only placeholders (such as `__DATA_JSON__`) in the template; a build script merges the baseline, per-note summaries and meta into one HTML and writes a build report (source count, numbered lessons, chapter/topic counts, byte size, SHA-256, and `missing`/`unknown`/`duplicate` checks). HTML-escape all text placeholders; escape `<`, U+2028 and U+2029 in embedded JSON.
3. Produce one **single-file HTML**. Inline all CSS, JavaScript and source data. Do not depend on external fonts, images, scripts or styles. Local source paths are only optional provenance links; the complete summary must remain readable inside the HTML.
4. Implement and test the interactions appropriate for the content, such as keyword search with multiple terms and a no-result state, combined directory/topic filters, expand/collapse current results, chapter/source anchors or deep links, light/dark theme, a locally saved review checklist and print layout.
5. Keep stable source IDs so provenance checks, anchors and deep-link tests are deterministic; use the controlled topic vocabulary defined in section 4 for topic filtering.
6. Optional usability improvements: turn lesson numbers in the task entry table into deep links or filter links; show source dates and keywords on cards; highlight search hits or show excerpts; record generation/read time in the footer.
7. Save with a predictable course filename:

```text
<course directory>/<course name>-总结分析.html
```

Verified samples from this workflow:

- Local file: `MySQL实战45讲/MySQL实战45讲-总结分析.html`
- Coverage: 48 sources (45 numbered lessons and 3 supplementary items)
- Single file roughly 105 KiB with CSS, JavaScript and per-lesson data embedded
- 软件测试52讲: 63 sources (52 numbered lessons plus 11 opening/special/quiz/closing items), 13 chapters, 16 topics; `examples/wiki-testing52/软件测试52讲-总结分析.html`, 171,008 bytes, SHA-256 `f8fa9b6743cf6eeee69f1a75471c63a9c98be33be2351515274eff157580c11d`

### 5.1 Page style template (current)

New offline summary HTML should use the [《设计模式之美》 offline summary HTML](../examples/wiki-design-pattern/设计模式之美-总结分析.html) as the visual and interaction style template (238,061 bytes, SHA-256 `a7f04a4409bb39978cdcd3b4d607b930825fae770395d3b4365e3d451f18c472`). Reuse its single-file page structure, cards and tables, theme palette, responsive layout, sidebar filters, search, expand/collapse controls, deep links, local review checklist and print styles; when building another course, replace only the title, content data, controlled topics, statistics and resource IDs. Do not reuse the template course's copy, counts or acceptance constants.

## 6. Publish the HTML to the Wiki and associate it with Summary Analysis

### 6.1 Check for an existing summary note first

Search by exact title in the target Wiki root, or the confirmed target node:

- One matching note: reuse it, check its existing HTML attachment and update only the script-owned content when safe.
- Two or more matching notes: stop and resolve the duplicate manually.
- No matching note: create one summary note.
- Never create the summary in an ordinary notebook and never move or copy the original course notes.

Use a stable title, for example:

```text
<course name>｜总结分析与实战笔记（HTML）
```

### 6.2 Create the note and upload the HTML

Save through the HTTP API rather than editing SQLite or blob files. A resource must belong to a note, so the order is: create the note, upload the attachment, then write the attachment link back to the note body.

1. `POST /api/v1/memos` creates the summary note in the target Wiki root. The initial body is a standalone Markdown summary covering scope, core conclusions, knowledge threads, version caveats and source coverage. Initial tags should include the source tags such as `wiki`, course tags and `summary-analysis`.
2. Upload the attachment:

```javascript
const form = new FormData();
form.set("file", new File([htmlBytes], filename, { type: "text/html" }));
const uploaded = await api(`/api/v1/memos/${memoId}/resources`, {
  method: "POST",
  body: form,
});
const resourceId = uploaded.resource.id;
```

3. Fix the attachment link as a canonical block at the end of the body: the summary prefix `BASE` ends with `## 附件`, and the final body is `BASE + "\n\n" + link line + "\n"`:

```markdown
## 附件

[打开或下载：MySQL实战45讲-总结分析.html](/api/v1/resources/<resourceId>/blob)
```

When parsing the link, only take `contentMarkdown.slice(BASE.length)`, strip leading newlines (for example `replace(/^\n+/, "")`), then match a literal, anchored regular expression. Do not match the whole body and do not build an escaped `new RegExp` at runtime. In practice, when there were two newlines between `BASE` and the link, skipping normalization falsely reported a link mismatch.

4. A body update requires an edit session and the optimistic-lock triple:

```javascript
const { editSession } = await api(`/api/v1/memos/${memoId}/edit-sessions`, {
  method: "POST",
  body: JSON.stringify({}),
});
await api(`/api/v1/memos/${memoId}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    expectedRevision: memo.revision,
    expectedContentHash: memo.contentHash,
    editSessionId: editSession.id,
    contentMarkdown: expectedMarkdown,
  }),
});
```

5. Preserve or merge the summary tag when updating. If an existing summary is not associated yet, create an edit session and PATCH `tags: [...existingTags, "summary-analysis"]`; keep the tag-only update independent of body changes when possible so the revision is not raised unnecessarily.
6. The publisher needs a phase-based state file and run report: distinguish at least `lookup`, `created`, `upload_attempted`, `uploaded`, `linked` and `verified`; persist state and a run report immediately after every write (including failed stages and errors) and support `verify-only` or resume from an interruption. Never report “write succeeded but final verification failed” as a publish failure that triggers duplicate creation/upload.

### 6.3 How the same note appears in both locations

The summary note must satisfy all of the following:

- `notebookId` is the original Wiki root or target node ID;
- `tags` contains the fixed tag `summary-analysis`;
- Markdown contains a link to the uploaded HTML resource;
- HTML attachment bytes match the local file.

The first condition keeps it in the original Wiki directory. The second makes the left-side “Summary Analysis” collection return it. Do not create another note for the second location.

The editor's “关联到总结分析” menu uses the same tag logic. For script publishing, pass the tag directly in `tags`. Removing the association deletes only the `summary-analysis` tag; it does not move the summary note, delete its attachment or change original notes.

## 7. Idempotency and conflict handling

A publisher should handle repeated runs and partial failures:

1. **Before creation**, search the target directory by exact title. Reuse one match and stop on multiple matches.
2. **Body already links an attachment and the attachment exists**: reuse the resource and do not upload it again.
3. **Upload timeout or lost response**: re-read the note and resource records before retrying. Never upload blindly.
4. **Existing body differs from generated content**: do not overwrite manual edits. Report the difference and require confirmation.
5. **Existing body matches script output and only the attachment link is missing**: create an edit session and PATCH with the revision/content-hash/session triple.
6. **Association tag is missing**: PATCH `tags` through an edit session, or use the editor menu. Deduplicate existing tags so a rerun does not add repeated values.
7. **Tag already exists**: do not add it again or raise the revision for no reason.
8. **Original course notes changed**: re-check their pre-publish revisions, body hashes and directories before reporting success. Stop and report any change.
9. **Do not rely on a full resource inventory for attachment existence**: `GET /api/v1/memos/:id` does not return `resources`, and `GET /api/v1/resources?limit=500` only returns the newest 500 rows; when a workspace has more than 500 resources (37,543 observed), the inventory is never complete. Prefer the body link and the fact that this run created the note (or recovery state `created`) as authorization: a fresh note may upload once after confirming no existing attachment; recovery or older notes must not guess when the inventory is incomplete. Prefer a memo-scoped resource endpoint when available.
10. **Finish local build and verification before publishing**: the build/verify reports must bind the same HTML SHA-256 with zero failures; run `node --check` on every publish/verification script before execution so they cannot fail after writing.
11. **Make failed phases recoverable**: persist `state.json` and a run report immediately after each write, including phase, error, memoId, resourceId, revision and action flags. Distinguish “write succeeded but verification failed” from “write failed”; re-read real server state on later runs, and after fixing the verifier run verify-only or resume with existing resources instead of creating or uploading again.
12. **Pass parsed values from verified output downstream**: the in-app verification script must read resource IDs, expected source/theme counts and similar constants from publish-report/state or baseline/build-report instead of hard-coding historical course values.

Use a stable title and fixed tag for recovery; never use timestamps or random titles as the idempotency key.

## 8. Verification checklist

### 8.1 API and Wiki data

- [ ] Exactly one summary note exists, with the expected title and `notebookId`.
- [ ] The HTML link in its Markdown resolves to a resource ID.
- [ ] Downloading `/api/v1/resources/:id/blob` matches the local HTML byte length and SHA-256.
- [ ] `GET /api/v1/resources/:id/metadata` reports the same `byteSize`.
- [ ] Re-reading `GET /api/v1/memos/:id` returns the expected Markdown, tags, directory and revision.
- [ ] `GET /api/v1/memos?tag=summary-analysis` includes the summary note.
- [ ] Every original course note keeps its revision, body and directory.
- [ ] Rerunning the publisher creates no new note or duplicate attachment and keeps the same attachment ID/revision. Record any intentional tag-only update separately.
- [ ] The publisher state file and run report record every phase (create, upload, link, verify) and failure details; a failed run can recover from real server state or `verify-only` without duplicate writes.

### 8.2 Offline HTML and interactions

- [ ] Every source ID is unique and directory counts match the source scope.
- [ ] Embedded source data and source paths are traceable and every fragment target exists.
- [ ] No external script, stylesheet, font or required network image remains.
- [ ] Multi-term search, no-result state, combined filters, expand/collapse and deep links all work.
- [ ] Theme switching, saved checklist progress and print layout work. Printing shows all bodies on white, hides filter/empty state and restores the previous open state afterwards.
- [ ] Fixed viewports such as 1440×900, 768×1024, 390×844 and 375×812 have no horizontal overflow.
- [ ] The browser has no script errors or external network requests, and the report binds to the current HTML SHA-256.
- [ ] Expected source/chapter/topic counts and resource IDs come from baseline/build-report/publish-report instead of hard-coded historical values.
- [ ] Client-rendered structures such as cards and chapter anchors are verified through the browser DOM; do not assert `id="chapter-..."` with a raw HTML source regex.
- [ ] External-link checks only inspect `<style>` content for CSS `url(...)` so `new URL(` in page scripts is not a false positive; check `<script src>`, `<link>` and `<img>` separately.
- [ ] Multi-term search checks use terms that co-occur in the same note; avoid a zero result from a cross-note combination being treated as a search failure.

### 8.3 In-app Summary Analysis and HTML preview

- [ ] The left sidebar shows the “总结分析” root and expands to the associated summary note.
- [ ] Clicking the root or the note opens the expected note; empty or no-result states do not error.
- [ ] Opening the summary note exposes the HTML preview entry, inline expansion and full-screen dialog, and page scripts run inside both.
- [ ] Preview scripts cannot access parent DOM, app storage or desktop bridge. External images, `fetch`, nested frames and top-level navigation are blocked with zero outbound requests.
- [ ] Selecting the ordinary course directory still shows both original notes and the summary note. Creating a note from “总结分析” automatically includes the association tag.
- [ ] Removing the association removes the note from the left collection only; the original note, directory and HTML attachment remain.
- [ ] Preview network monitoring only counts requests whose `request.frame()` ancestor is `about:srcdoc` or `blob:`; never count the app's main-frame requests as preview outbound traffic.
- [ ] Run isolation probes inside the preview frame: reading `window.parent.document` / `window.top.document` and writing `localStorage` must throw `SecurityError`, and the desktop bridge object must be absent. For Web verification, report “no bridge on Web” rather than claiming a desktop-runtime check.

Current HTML preview boundaries:

- Only supported local resources can be previewed. The source helper accepts `.html`/`.htm` filenames or `text/html` MIME and rejects external URLs, traversal and forged paths.
- The size limit is 10 MiB. Larger resources show a download message and keep the download action.
- The inner iframe receives only `allow-scripts`; same-origin, forms and popups are not granted. The outer CSP limits `frame-src` to `blob:`; the inner CSP denies connections, nested documents, objects, external scripts/styles and base URL changes, and rewrites links to same-document fragments.
- The published HTML is a normal Wiki attachment and can be downloaded from the summary note. Preview isolation does not grant arbitrary page scripts access to the app.

## 9. Verified record for 《MySQL实战45讲》

| Item | Result |
| --- | --- |
| Source coverage | 48 sources: 45 numbered lessons and 3 supplementary items; original directories and bodies checked |
| Local HTML | `MySQL实战45讲/MySQL实战45讲-总结分析.html`, about 105 KiB with embedded CSS, JS and data |
| Summary note | Title `MySQL实战45讲｜总结分析与实战笔记（HTML）`, Wiki root `nb_wiki_mysql45` |
| Wiki association | Tag `summary-analysis`; API readback returned it from the collection while preserving `notebookId` |
| HTML attachment | 105,228 bytes; downloaded SHA-256 matched the local file |
| Original notes | 48 notes kept their revisions, bodies and directories |
| Idempotent rerun | No new note, no duplicate upload; existing attachment ID and summary content remained stable |
| Sidebar and preview | Summary Analysis expands and opens the note; HTML search and expand/collapse run with no page errors |
| Preview isolation | Parent DOM, storage and bridge inaccessible; external images, fetch and top-level navigation blocked; zero outbound requests |
| Packaging and installed build | Offline build passed, overwrite installation matched built resources, installed health check passed |

### 9.1 Additional verified record for 《软件测试52讲》

| Item | Result |
| --- | --- |
| Source coverage | 63 sources: 52 numbered lessons plus 11 opening/special/quiz/closing items; 13 chapters, 16 topic domains; missing/unknown/duplicate all zero |
| Local files | `examples/wiki-testing52/软件测试52讲-总结分析.html`, 171,008 bytes, SHA-256 `f8fa9b6743cf6eeee69f1a75471c63a9c98be33be2351515274eff157580c11d`; sibling Markdown summary 5,957 bytes |
| Summary note | Title `软件测试52讲｜总结分析与实战笔记（HTML）`, root `nb_d847bfa6e5174358916b6c2ef82913eb`, attachment `res_35b52d26d62b4b05a152431385b6d3ea` |
| Verification | Playwright 41/41 locally and 20/20 in-app; four viewports, print, preview isolation and zero outbound requests passed; all 63 originals kept revision/body/directory/tags; target directory holds 64 notes |
| Idempotent reruns | Two later runs reported `createdMemo/uploaded/linkedThisRun/tagsPatched` all false; revision stayed 1 and attachment ID stayed unchanged |

## 10. Troubleshooting and limits

- **Summary missing from the Summary Analysis root**: check for the exact `summary-analysis` tag and that the note is not in trash. Do not create a duplicate note as a workaround.
- **Summary disappeared from the Wiki directory**: check whether `notebookId` was changed or the note was moved. The collection only changes tags.
- **Attachment uploaded but no link in the body**: inspect the existing summary note and resource instead of creating another note; then write the link through the edit-session lock.
- **Rerun creates a second summary**: the previous create/upload response was lost and the idempotency lookup was unstable. Check title, directory and body, then reconcile manually.
- **External images or scripts in the HTML**: remove or block network-dependent resources; network access cannot be a prerequisite for offline interaction.
- **Treating teaching simulation as a real experiment**: unless there is real execution evidence, describe it only as a concept simulation.
- **Editing SQLite or blobs directly**: bypasses auth, revisions, resource ownership and sync. Always save and verify through the HTTP API.
- **Version differences**: separate the source article's original version, the current runtime version and curator-added caveats. Do not turn obsolete historical behavior into a universal current rule.
- **Subagent summary write rejected or report truncated**: keep groups within 8 notes / 80 KB and prefer writing summaries to fixed scratch JSON files. If the host rejects the subagent write, the parent writes the file; if a report is truncated, fill only the missing memo IDs instead of rerunning the group or rewriting verified output.
- **Overly fragmented topic filter**: do not let each note invent its own topic; map lessons or chapters to a course-level controlled vocabulary, validate topics during build, and expose the expected topic count through the build report.
- **Publish writes succeeded but final verification failed**: first inspect `state.json`, the run report, the body link and server resources; do not recreate or re-upload. Fix the verifier, then run verify-only or reuse the existing resource, and write phase reports on every run.
- **Link verification false negative or incomplete resource inventory**: before parsing the attachment link, strip leading newlines from `slice(BASE.length)`. Do not rely on `GET /api/v1/resources?limit=500` to prove no attachment exists (it is never complete in a workspace with 37,543 resources), and `GET /api/v1/memos/:id` does not return resources either.
- **Static verification false positive**: inspect CSS `url(...)` only inside `<style>` so `new URL(` in scripts is not treated as an external link; cards and chapter anchors are client-rendered and must be verified in the browser DOM.

## 11. Related code and documents

- [Summary Analysis and Wiki entry implementation](../apps/web/src/lib/summary-analysis.ts)
- [Summary Analysis sidebar component](../apps/web/src/components/SummaryAnalysisSection.tsx)
- [Sidebar mount point](../apps/web/src/components/NotebookPane.tsx)
- [Association checkbox in the note more menu](../apps/web/src/components/EditorPane.tsx)
- [HTML preview isolation policy](../apps/web/src/components/attachments/html-preview-document.ts)
- [HTML preview resource loader](../apps/web/src/components/attachments/html-preview-source.ts)
- [Offline course HTML summary skill](../.agents/skills/offline-course-html-summary/SKILL.md)
- [Wiki Markdown publishing specification](wiki-markdown-integration.md)
