# Upstream Intake Review (Offline Desktop Edition)

> **Target**: this repository's `feat/offline-desktop-edition` branch
> **Upstream**: `origin` (`tianma-if/edgeever`) `main`
> **Branch baseline**: `23fa4b47` (2026-11-29, `fix(notes): prioritize pinned notes in every list sort`)
> **Upstream head**: `3f41c22e` (2026-12-12, after v2.52.0)
> **Reviewed**: 2026-12-12
> **Method**: static review, git file-level overlap statistics, and cherry-pick feasibility runs in a detached worktree. No build or installer acceptance was executed.

## 1. Summary

- Upstream added **200 non-merge commits** touching **773 files** (+63123 / -8845) after the branch baseline; this branch owns **142 changed files** across 11 commits.
- **109 commits** share no file path with this branch's changes. Zero path overlap still does not mean a clean landing: of 18 representative commits tested with `git cherry-pick -n`, only 3 applied cleanly (`bcfee7e7`, `11e559a4`, `aca6adca`).
- **Do not chase upstream one commit at a time.** Use a single merge of `origin/main` and resolve conflicts along the offline boundary, or absorb in time-ordered themed batches (section 5).
- Two hard conflicts must be resolved first: the **`0109` migration number collision** and the **`self-hosted-server.mjs` structural rewrite**.
- Real value concentrates in four areas: **editor/outline interaction and performance**, **import and image pipelines**, **list/sort/preferences**, and **desktop-local capabilities**. Connectors, internal sharing, AI, plugin marketplace, and mobile/extension/site are out of scope for the offline edition.

## 2. Scope and Method

### 2.1 Branch and upstream state

```text
branch  23fa4b47 ──●──●──●──●──●──●──●──●──●──●──●  62656929  feat/offline-desktop-edition (11 commits)
                  │
upstream ─────────┴──────────────────────────────────  3f41c22e  origin/main (200 commits, 773 files)
```

| Item | Value |
|---|---|
| Upstream commits (non-merge) | 200 |
| Upstream changed files | 773 (+63123 / -8845) |
| Branch-only commits | 11 |
| Branch-only changed files | 142 |
| Commits with zero path overlap | 109 |

Commit type distribution (title prefix):

| Type | Count |
|---|---|
| fix | 61 |
| feat | 56 |
| chore | 30 |
| docs | 27 |
| perf | 8 |
| refactor / test / ci / style | 14 |
| unprefixed | 4 |

### 2.2 Hard constraints of the offline edition

Applicability is derived from the branch implementation, not assumed:

| Constraint | Where implemented | Meaning |
|---|---|---|
| Loopback-only requests | `scripts/offline-fetch-guard.mjs` | Every `fetch` outside `data:` and same-origin `http://127.0.0.1:<port>` is rejected, redirects included |
| Backend is the full self-hosted server | `scripts/offline-server.mjs` → `startSelfHostedServer()` | Reuses all `apps/api` routes, but the environment is sanitized, binds `127.0.0.1`, `EDGE_EVER_STORAGE_BACKEND=local`, single owner account, anonymous access forbidden |
| Separate renderer build | `scripts/build-desktop-offline.mjs` → `dist-offline` | Renderer artifacts are isolated from the standard Web build while reusing `apps/web` sources |
| Packaged resources | `apps/desktop/electron-builder.offline.cjs` | Must bundle `offline-server.exe`, `sidecar/`, `mcp-bridge/`, `migrations/`, `web/` |
| Dual storage paths | root `migrations/*.sql` plus `crates/desktop-sidecar` | The sidecar and the local server share one SQL migration directory (`--migrations-dir`) |
| Feature trimming | `apps/web/src/lib/network-status.ts`, `SettingsPane.tsx` | Offline mode hides user management/password/2FA/login devices, disables PicGo/ImgBed bridges, and pins `networkMode` to `always` |

Resulting applicability boundary:

- **Available**: note editing and Markdown, tables, attachments (local files), templates, todos, import/export, themes, local MCP (stdio bridge).
- **Not in this branch yet**: whiteboard (introduced by `cc194404` upstream, see B1).
- **Not applicable**: direct model API calls (including local Ollama on a non-loopback port), connectors (Notion/Feishu/IMAP), internal sharing and public links, community plugin marketplace, multi-member accounts, mobile/iOS/extension/site, demo mode.

### 2.3 Judging criteria

| Dimension | Description |
|---|---|
| External network dependency | Whether the change requires a destination the offline edition blocks |
| Feature surface | Whether it falls inside capabilities the offline edition keeps |
| Conflict surface | Whether changed files overlap the branch's 142 changed paths (0–10) |
| Landing cost | Measured cherry-pick cleanliness; conflicting file count when dirty |

### 2.4 Cherry-pick feasibility evidence

In a detached worktree at `62656929`, each representative commit was applied with `git cherry-pick -n`, then discarded with `reset --hard`:

| Result | Commit | Note |
|---|---|---|
| Clean | `bcfee7e7` | Bun 1.3.x `reader.releaseLock()` compatibility, +40/-2 |
| Clean | `11e559a4` | Offline notebook delete/save, +199 |
| Clean | `aca6adca` | Cross-platform image compression and long screenshots, 30 files +1160/-179 |
| Conflict | `05e653e9` | Conflicts despite zero overlap: `code-block.test.mjs` |
| Conflict | `aeefa543` | Conflicts despite zero overlap: `apps/mobile/*` |
| Conflict | `512495ab` | `MermaidCodeBlock.tsx`, `globals.css` |
| Conflict | `331af639` | `EditorPane.tsx` |
| Conflict | `714d79d8` | 16 files (`EditorPane.tsx`, note-link extensions, 9 i18n files) |
| Conflict | `caf9dd93` | 5 files (`desktop/main/index.mjs`, `EditorPane`, `WorkspaceApp`, ...) |
| Conflict | `dc994cdc` | 7 files (`api/index.ts`, `self-hosted-server.mjs`, `sidecar/memo.rs`, ...) |
| Conflict | `9c227de1` | 4 files (`memo-list-service`, `self-hosted-server.mjs`) |
| Conflict | `cc194404` | `mcp-tool-service.ts`, `MemoCard.tsx`, `WorkspaceApp.tsx` |
| Conflict | `e076091c` | `EditorOutline.tsx`, `editor-outline.ts` |
| Conflict | `e237e0e0` | `AssetsPane.tsx` |
| Conflict | `2d4a9174` | `WorkspaceApp.tsx`, `todo-index.ts`, `sidecar/memo.rs` |
| Conflict | `3c8bee1a` | modify/delete: `SpreadsheetPreview.tsx` is deleted on this branch |
| Conflict | `15333a5d` | 7 files (`NotebookPane`, `SettingsPane`, `PreferenceCard`, ...) |
| Conflict | `fcf7e52d` | 5 files (`EditorPane`, `repository.ts`, `packages/client`) |

**Conclusion**: about 17% land cleanly. Upstream commits provide context for each other, and this branch rewrote high-traffic shared files, so isolated per-commit cherry-picking is not viable.

## 3. Conflicts to Resolve First

### 3.1 Migration number collision (blocking)

| Source | Files |
|---|---|
| This branch | `migrations/0109_memo_list_seek_indexes.sql` |
| Upstream | `migrations/0109_search_segmentation.sql`, `0110_internal_shares.sql`, `0111_connectors.sql`, `0112_connector_bidirectional_sync.sql`, `0113_memo_title_keys.sql`, `0114_memo_title_feed.sql` |

The impact goes beyond the server: `crates/desktop-sidecar/src/database.rs` applies every file found under `--migrations-dir`, and `scripts/verify-desktop-offline.mjs` validates the packaged `migrations/` directory. A shared numeric prefix corrupts migration bookkeeping for both the sidecar and the local server.

**Resolution**: before absorbing any upstream migration, rename this branch's `0109` to `0115` (or renumber the upstream `0109` to `0116`). `_edgeever_migrations` keys on the file name, so a rename keeps new and old databases consistent, but confirm the index creation in the renamed file is idempotent so an existing data directory does not fail the upgrade.

### 3.2 `self-hosted-server.mjs` structural rewrite

This branch converted the file from a top-level script into a module exporting `startSelfHostedServer()`, because the offline server must install the network guard before importing the API graph. Upstream modified this file in 5 commits:

`9c227de1`, `dc994cdc`, `df26aa66`, `75eee98e`, `f4b7eb4d`

Any absorption of these commits (or their themes) must place new environment validation and migration logic inside `startSelfHostedServer()` without breaking the offline module entrypoint.

### 3.3 High-traffic shared files already rewritten here

| File | Upstream commits touching it |
|---|---|
| `apps/web/src/components/WorkspaceApp.tsx` | 20 |
| `apps/web/src/components/EditorPane.tsx` | 17 |
| `apps/api/src/index.ts` | 9 |
| `apps/desktop/src/main/index.mjs` | 8 |
| `apps/web/src/lib/repository.ts` | 8 |
| `apps/desktop/src/preload/index.cjs` | 5 |
| `apps/web/src/lib/api.ts` | 1 |

### 3.4 Upstream fix already covered by this branch

`11e559a4` (offline notebook deletion) adds per-call `networkMode: "always"` so React Query does not pause saves and deletes while offline. This branch's `apps/web/src/lib/query-client.ts` already pins `networkMode` globally in offline mode, so **the fix's core purpose is covered**. Only its sidecar test approach is worth reusing.

## 4. Graded Inventory

"Overlap" counts files shared with this branch's 142 changed paths; 0 means no path overlap.

### A Absorb (offline-compatible, clear value) — 63

#### A1 Editor and reading experience (23)

| Commit | Change | Overlap |
|---|---|---|
| `05e653e9` | Preserve leading indentation on Enter inside code blocks | 0 |
| `21893f0c` | Scroll slash/mention suggestion lists on keyboard navigation | 0 |
| `3f41c22e` | Anchor EditorTagPicker below the trigger without animation | 0 |
| `512495ab` | Faster multi-table Markdown parsing/layout; lazy Mermaid | 1 |
| `b523696c` | Lazy-load TodoSchedulePopover/ExternalLinkDialog/MathFormulaDialog | 1 |
| `ce172406` | Lazy-load note-link picker, note search bar, resource dialogs, WeChat copy progress | 2 |
| `d6177602` | Stop large tables from blocking layout | 1 |
| `e076091c` | Faster scrolling and outline scroll tracking | 3 |
| `01e828aa` | Table of contents scrolls with the content area | 1 |
| `01fb296d` | Keep collapsed outline rail hit box clear of code block actions | 2 |
| `828cba23` | Widen collapsed outline rail spacing and hover trigger | 2 |
| `66784278` | Refine collapsed outline hover trigger and transitions | 2 |
| `cd4d4ff8` | Outline hover preview popover and mini-rail | 3 |
| `d73b6fcf` | Show H1–H6 gutter indicator only on the active heading | 2 |
| `fc6381c9` | Subtle H1–H6 level indicators in rich-text edit mode | 1 |
| `9284a718` | Replace rounded title input inset bar with an inset ring | 0 |
| `331af639` | Render standalone note links as reference cards with validity checks | 4 |
| `714d79d8` | Heading anchors in internal note links | 6 |
| `7529a24c` | `Array.from` in `note-link-validation` | 0 |
| `f5038832` | Normalize code block language aliases and sync note-wide | 1 |
| `7ab02789` | Default MCP `create_memo`/`update_memo` to Markdown | 0 |
| `1ee0dc30` | Toggle descriptions in compact note lists | 2 |
| `7f1a3fdb` | Remove redundant items from the memo list menu | 4 |

**Note**: all are local rendering/interaction changes with no external dependency; `7ab02789` uses the local stdio MCP bridge, which the offline edition ships.

#### A2 Import (9)

| Commit | Change | Overlap |
|---|---|---|
| `3c8bee1a` | File source icons, streamlined import UI, skip invalid attachments by default | 0 |
| `3d775e6a` | Note import entry in the create menu | 3 |
| `aaedb836` | Import CSV/XLSX worksheets as table notes | 2 |
| `d7c7333e` | Recognize code blocks from older Evernote clients | 0 |
| `eadee6c0` | Keep strikethrough from imported notes | 0 |
| `f19c023f` | Preserve URL underscores in WeChat transcript imports | 0 |
| `5d1a2798` | Rename the file import source group to "Local files" | 0 |
| `399529cc` | Clarify spreadsheet import wording | 2 |
| `f614a145` | Isolate lucide dynamic icons and split note-import i18n per locale | 0 |

**Caveat**: `3c8bee1a` touches `SpreadsheetPreview.tsx`, which this branch deleted (modify/delete conflict); decide explicitly whether to restore that component.

#### A3 Images and attachments (7)

| Commit | Change | Overlap |
|---|---|---|
| `aca6adca` | Preserve long-screenshot clarity; unify cross-platform image compression | 1 |
| `6b46c52e` | Bundle minimal pdfjs wasm (CCITT/JBIG2); warn on decode failure | 0 |
| `abc05306` | Release the upload preview when an image fails to load | 1 |
| `e237e0e0` | Multi-select and batch delete in the attachment manager | 0 |
| `1e060924` | Save high-resolution bounded poster previews | 3 |
| `b06c1d2a` | Preserve the server-wide attachment summary and refresh the UI | 3 |
| `1a7c7f76` | Remove the floating attachment writeback button | 0 |

**Note**: the offline image paste/localization pipeline (`offline-image-paste.ts`, `resource-integrity.ts`) is this branch's core asset, so compression and decoder fixes pay off directly. `aca6adca` landed cleanly in the test run.

#### A4 Lists, sorting, preferences (6)

| Commit | Change | Overlap | Note |
|---|---|---|---|
| `ca8081e3` | Oldest-first sort options for updated/created | 3 | Pure front-end preference |
| `dc994cdc` | Remember notebook sort preferences; natural ordering for numbered titles | 5 | **Requires migrations `0113`/`0114` (recursive `memo_title_keys` view) and sidecar `memo.rs`** |
| `15333a5d` | Configurable startup default notebook | 4 | Adapt `SettingsPane`/`NotebookPane` offline trimming |
| `83d33082` | Date/title variables in template default titles | 4 | Local template logic |
| `fcdbd123` | Copy notebook IDs from the notebook tree | 3 | Small change |
| `11e559a4` | Offline notebook deletion and open-note save | 3 | Core problem already covered by `query-client.ts` |

#### A5 Themes and visuals (6)

| Commit | Change | Overlap |
|---|---|---|
| `cf4248bd` | Theme customization API, semantic runtime, multi-window sync | 3 |
| `d1524f82` | Themes can style rich-text code blocks independently | 1 |
| `0bdf94f6` | Todos use inverted theme tokens | 3 |
| `489c56da` | Restore light body text contrast in the dark mobile editor | 1 |
| `79fd69ee` | Shared bilingual locale helper in the sponsor link | 0 |
| `ca8476eb` | Buy-the-author-a-coffee sponsor link | 3 |

**Note**: the theme path runs locally. The offline edition has its own GUI polish recorded in `docs/gui-polish.md`, so theme changes must be merged with those visual adjustments. `ca8476eb` is optional.

#### A6 Desktop-local capabilities (8)

| Commit | Change | Overlap | Note |
|---|---|---|---|
| `889fc1ef` | Auto-hide the window menu bar with a preference toggle | 3 | Window behavior; unrelated to the NSIS installer |
| `1b029ae7` | Configurable shortcut to reveal the menu bar | 2 | Same area |
| `d0a82da4` | Remove macOS icon padding on Windows and Linux | 0 | Asset change |
| `adeabf26` | Allow HTML fullscreen for trusted app main frames | 1 | Whiteboard/editor fullscreen |
| `2d4a9174` | Scan desktop SQLite todo notes instead of the stale IndexedDB cache | 3 | Direct benefit for the offline desktop chain |
| `caf9dd93` | Task due times, reminders, local notifications | 8 | Electron native Notification; no external network |
| `7bf6b0e0` | Keep WeChat setup clear of workspace controls | 1 | Confirm the offline edition still ships the WeChat import UI |
| `c4c7e7be` | Guard missing `window.location` in `communityRegistryInstanceKey` | 0 | Generic guard, low risk; skip if plugin UI is dropped |

#### A7 Platform correctness (3)

| Commit | Change | Overlap | Note |
|---|---|---|---|
| `bcfee7e7` | Tolerate Bun 1.3.x `reader.releaseLock()` throwing | 0 | **Must absorb**: the offline server is compiled with `bun --compile`, so the PUT upload path is affected; landed cleanly |
| `7f869d36` | Preserve Content-Length and validators on self-hosted 206 blob responses | 1 | Strip the `share-routes` part; offline attachment Range requests benefit |
| `04c884c1` | Non-secure HTTP UUID generation and narrower CORS error classification | 1 | Offline runs on `http://127.0.0.1`, a trustworthy origin, so not required; the CORS part does not apply |

#### A8 Packaging size (1)

| Commit | Change | Overlap | Note |
|---|---|---|---|
| `aeefa543` | Reduce desktop, web, Android, and iOS bundle sizes | 0 | The offline installer benefits; it conflicted on `apps/mobile` context, so take only the desktop/web/sidecar parts |

### B Evaluate or rework (9)

| Commit | Change | Overlap | Assessment |
|---|---|---|---|
| `cc194404` | Native Excalidraw whiteboard note type | 7 | Needs API, shared, sidecar, and scene storage; local scene files are simpler than cloud, but this is the largest item |
| `b4c54e69` | Whiteboard trailing edits, sync base, desktop scene cache | 3 | Depends on the whiteboard itself |
| `b63e8feb` | Whiteboard upload dedupe, hide internal snapshots, prune history | 2 | Partly cloud-storage specific |
| `805e7c85` | Drop whiteboard Beta badge, add Beta badge to connectors | 3 | Decide together with the whiteboard |
| `9c227de1` | Server-side Chinese segmentation and relaxed matching (FTS5) | 4 | **Migration `0109` collision**; local FTS works fully and Chinese search improves a lot; requires renumbering and sidecar validation |
| `d9feb21b` | Chinese segmentation in client mirrors | 4 | Pairs with the previous commit; touches `memo-search-index` plus web/sidecar mirrors |
| `33c68523` | Bookkeeping write failures no longer fail requests | 0 | Targeted D1 row-write quotas; limited gain on local SQLite, but a robustness improvement |
| `a623bb14` | Expose template origin on note creation | 2 | Plugin API contract extension; templates exist offline but the plugin ecosystem is constrained |
| `fcf7e52d` | Resumable multipart upload status, 5 MB parts, desktop progress UI | 10 | Offline writes local files, so multipart is unnecessary; only the desktop progress UI is worth reading |

### C Not applicable (outside the offline boundary, 54)

| Category | Count | Commits |
|---|---|---|
| Connectors (Notion/Feishu/IMAP/bidirectional sync/badges) | 14 | `fdd222b3` `1a7f8ee1` `75eee98e` `f4b7eb4d` `3f556b79` `9ece28aa` `52735dd0` `d05324ca` `36f00fd5` `be135135` `f69cc025` `00bc2f1f` `e3e4bea2` `cd5c9d4e` |
| Sharing and multi-member accounts | 4 | `42cc295d` `23bdd89e` `2ad4a484` `df26aa66` |
| Plugin marketplace and community registry | 12 | `17673915` `27952163` `18b46d14` `108f24f4` `28a14351` `33a4c1d9` `83849d7f` `8628a2aa` `58af1b3d` `dbc3e5b1` `017c5ad7` `0b04f0e6` |
| AI and ACP agents | 6 | `048bca67` `27326c31` `5d558bf3` `63b1deda` `c58524ba` `98793711` |
| Mobile/iOS/extension/site | 16 | `0011de14` `0278af2a` `0c8cb849` `179acc61` `219746da` `278b49f0` `5a2543cb` `71a1c400` `7c0c1b4a` `a9136b4c` `a953f4b9` `ccbc3b53` `d5d5cd0a` `d645e8b5` `636185da` `f64a01c0` |
| Demo mode | 1 | `b3d0daf9` |
| Cloudflare R2 object reads | 1 | `43528293` |

**Note**: `0b04f0e6` (plugin public requests through system proxies) directly conflicts with the offline egress guard and should not be absorbed even if local plugins are supported. `017c5ad7` (scrollable toolbar plugin menu) only matters if the offline edition keeps plugin UI.

### D Ignore (74)

| Category | Count | Note |
|---|---|---|
| `chore: release v2.x` | 19 | Version bumps and release records; the offline edition has its own packaging flow |
| Documentation | 29 | Localized READMEs, patrol rules, trademark policy, plugin docs, issue templates |
| Build/CI/store/test/formatting | 26 | iOS screenshot scripts, App Store/Play flows, Web Clipper version sync, Docker images, rustfmt, test fixtures, update-dialog copy (no auto-update offline) |

Full D list: `43093c7f` `43e97b86` `57e940bf` `63f582c3` `73196cdf` `762dbc46` `881445c1` `8fedb021` `90ea78a5` `a9cabf37` `af1ea858` `aff2b6ee` `c64169af` `c9bc5174` `d97d41e0` `e2ae5ce7` `e88b99c3` `f89a05c7` `fb2f94ab` `038a606f` `1dad5c08` `2005abe4` `3ac84a42` `4557a940` `45939d35` `5ebbdf32` `631de34b` `665dd3f2` `6ed018e5` `75acf3cd` `766b3a1e` `780b76a4` `84c0e82a` `89ce3a2e` `91f00477` `9a999430` `a02c7a8c` `aac96339` `af4d874e` `b1e37e4b` `c2524325` `c4ebfc7a` `09bd12ae` `2459e495` `5c136341` `6b8d3be7` `d4709e61` `4860c0d1` `3bc31dca` `40f5c673` `5f8f93ac` `7c21fe28` `bed86e82` `c3da3665` `c660159a` `db18f8f9` `df4fcd9f` `e6655ec1` `51858626` `f5b9baba` `722baaad` `f6792b3b` `b3aad120` `0c5439ce` `21f31cc2` `e143d966` `45b7c4f2` `59aafb17` `d2b205a5` `5c83add2` `2a226ec2` `86cffae0` `3fddeb86` `0fbae265`

### Totals

| Category | Count |
|---|---|
| A Absorb | 63 |
| B Evaluate | 9 |
| C Not applicable | 54 |
| D Ignore | 74 |
| **Total** | **200** |

## 5. Suggested Landing Order

### Route options

| Route | Approach | When |
|---|---|---|
| **Recommended** | `git merge origin/main` once, resolve conflicts in one pass, then revert surfaces the offline boundary does not need | You want to track mainline and accept hands-on conflict work |
| Alternative | Themed batches of time-contiguous cherry-picks, one small release per batch | You need to bound risk per release |

Isolated single-commit cherry-picks are not recommended: the measured clean rate is 17%, and leftovers still need the same manual judgment.

### Batches (merge route)

1. **Precondition**: de-duplicate migration numbers (`0109` → `0115`) and align the `self-hosted-server.mjs` structure (sections 3.1, 3.2).
2. **Merge and resolve**: keep this branch's offline work (egress guard, offline server, `query-client`, image localization, account policy) and layer upstream features on top.
3. **Revert out-of-scope surfaces**: connectors, internal sharing, plugin marketplace, AI settings entries, mobile/extension artifacts, so builds and packaging pull in no external network dependency.
4. **Enable features in order**: A7 platform correctness (`bcfee7e7`, `7f869d36`) → A3 images/attachments → A1 editor → A2 import → A4 list preferences → A6 desktop capabilities → themes (A5).
5. **Evaluate separately**: Chinese segmentation search (B2) and whiteboard (B1), since both touch migrations or introduce a note type.

### Per-batch verification

```sh
bun run typecheck
bun run typecheck:mobile
bun run build:web
bun run build:web --outDir apps/web/dist-offline
node scripts/offline-fetch-guard.test.mjs
node scripts/offline-server.test.mjs
node scripts/build-desktop-offline.test.mjs
node scripts/windows-offline-ci.mjs
```

After packaging, run `scripts/verify-desktop-offline.mjs` (Windows x64 required; prefer `--seed-executable` to cover the old-to-new data upgrade path).

## 6. Risks and Unverified Items

- **No build or packaging was run**: this is a static review plus cherry-pick drills. "Absorb" reflects conflict and boundary judgment, not functional verification.
- **Migration rename upgrade path unverified**: confirm on a real old package that renaming `0109` leaves existing data directories intact.
- **Whiteboard and Chinese segmentation side effects unverified**: both touch `crates/desktop-sidecar` and need Rust tests plus real SQLite migration drills.
- **Plugin support in offline mode unconfirmed**: `WorkspaceApp.tsx` skips parts of plugin host initialization when offline; verify local plugin loading before deciding on `a623bb14`, `017c5ad7`, or `c4c7e7be`.
- **Theme changes may collide with GUI polish**: visual adjustments recorded in `docs/gui-polish.md` overlap this branch's style changes and need manual comparison.
- **Merge scale**: 773 files and +63123 lines; conflicts are expected to concentrate in `EditorPane.tsx`, `WorkspaceApp.tsx`, `api/index.ts`, `desktop/main/index.mjs`, and `self-hosted-server.mjs`.

## Appendix: Reproduction Commands

```sh
# Commit volume and distribution
git rev-list --count 23fa4b47..origin/main
git log --no-merges --format="%s" 23fa4b47..origin/main | cut -d'(' -f1 | cut -d':' -f1 | sort | uniq -c | sort -rn

# File-level overlap against this branch's changed set
git diff --name-only 23fa4b47..HEAD
git show --name-only --format="" <commit>

# Landing drills in a detached worktree
git worktree add --detach /tmp/wt HEAD
git -C /tmp/wt cherry-pick -n <commit>
git -C /tmp/wt cherry-pick --abort
git worktree remove --force /tmp/wt
```

## 7. Landing Result (executed 2026-12-12)

The A1–A4 list was applied on `feat/offline-desktop-edition`, from `62656929` to `ef450378` — 39 commits.

| Result | Count | Commits |
|---|---|---|
| Landed as-is | 20 | The commits that cherry-picked cleanly during the probe |
| Landed after conflict resolution | 18 | `1ee0dc30` `7f1a3fdb` `83d33082` `ca8081e3` `fcdbd123` `aaedb836` `abc05306` `b06c1d2a` `f5038832` `f614a145` `3d775e6a` `1e060924` `e237e0e0` `512495ab` `5d1a2798` `399529cc` `3c8bee1a` `05e653e9` |
| Skipped | 7 | See below |

Skipped commits and reasons:

| Commit | Reason |
|---|---|
| `dc994cdc` | A second title-ordering design that conflicts with this branch's existing `title_sort_key` + SQL expression approach; it also needs migrations `0113`/`0114` and sidecar sync, which would rewrite the query layer |
| `b523696c` | Its lazy targets (`TodoSchedulePopover`/`ExternalLinkDialog`/`MathFormulaDialog`) do not exist on this branch |
| `15333a5d` | Rewrites notebook data flow (query moved to `WorkspaceApp`, passed down as props), which is coupled to this branch's offline repository and cache architecture |
| `331af639` | Note reference cards restructure the editor core and depend on many unabsorbed hooks and extensions |
| `7529a24c` | Depends on `note-link-validation`, introduced by `331af639` |
| `ce172406` | Some lazy targets (`ExternalLinkDialog`/`MathFormulaDialog`) do not exist on this branch |
| `714d79d8` | Heading anchors depend on the reference-card extension from `331af639` |

Verification:

| Check | Result |
|---|---|
| `bun run typecheck` | Passed |
| `bun run typecheck:mobile` | Passed |
| List/notebook/sorting tests (223) | All passed |
| Import, editor, and desktop repository tests (36) | All passed |
| `apps/web/src/components` (475) | 466 passed, 9 failed; all 9 pre-exist on this branch (sharing trimmed, `networkMode` assertions), and none of their files were touched by this landing |
| `bun run build:web` | Failed in `prepare-poster-thumbnails` while loading fonts (`NOTE_IMAGE_FONT_UNAVAILABLE`); this landing changed neither that script, the `vite` config, nor any font asset, so the failure is a local font CDN limitation |

One test-alignment commit was added (`ef450378`): cursor assertion indexes for the single-query CTE, removal of an assertion whose source change was not absorbed, and CRLF normalization for multi-line source matching on Windows checkouts.

## 8. Local Sync State and Commit Mapping

As of `bdf39f34`:

| Item | Value |
|---|---|
| Branch | `feat/offline-desktop-edition` |
| Branch baseline | `62656929` |
| Source list | 45 upstream commits (A1–A4) |
| Absorbed | 38 (20 as-is + 18 after conflict resolution) |
| Skipped | 7 |
| vs `upstream/feat/offline-desktop-edition` | ahead 40 |
| vs `origin/main` | ahead 51 |

### 8.1 Commit mapping

"`—（跳过）`" marks an upstream commit that did not land on this branch.

| Upstream | Local | Subject |
|---|---|---|
| `1ee0dc30` | `60e083ba` | feat(web): toggle descriptions in compact note lists (#927) |
| `7f1a3fdb` | `735c60e8` | refactor(ui): remove redundant navigation items from memo list menu |
| `cd4d4ff8` | `5892094a` | feat(web): add hover preview popover and mini-rail for editor outline (#904) |
| `fc6381c9` | `4994288f` | feat(editor): show subtle H1-H6 level indicators in rich-text edit mode |
| `11e559a4` | `90d5bd92` | fix(notebooks): allow offline notebook deletion and open-note save |
| `83d33082` | `32814574` | feat(templates): support date and title variables in template default titles |
| `ca8081e3` | `a40b9e56` | feat(memo-list): add oldest-first updated and created sort options |
| `7ab02789` | `6d7dd23f` | feat(mcp): default create_memo and update_memo to Markdown |
| `1a7c7f76` | `cda09707` | refactor(desktop): remove floating attachment writeback button |
| `66784278` | `e63e0ee9` | feat(web): refine collapsed editor outline hover trigger and transitions |
| `d73b6fcf` | `b519432b` | refactor(editor): show H1-H6 gutter indicator only on active heading |
| `21893f0c` | `c616ab33` | fix(editor): scroll slash and mention suggestion lists on keyboard navigation |
| `fcdbd123` | `05eaf003` | feat: copy notebook IDs from the notebook tree (#947) |
| `f19c023f` | `2be24f55` | fix(wechat): preserve URL underscores in chat transcript imports (#950) |
| `aaedb836` | `58aa99fc` | feat(import): 支持将 CSV 和 XLSX 工作表导入为多维表格笔记 (#955) |
| `01e828aa` | `3bf4bd00` | feat(web): Table of contents increase scrolling with content area (#959) |
| `abc05306` | `9b00fedd` | fix(editor): release upload preview on image load error and verify paste preview/reload (Refs #963) |
| `d7c7333e` | `621ae499` | fix(import): recognise code blocks from older Evernote clients (#969) |
| `828cba23` | `d5536803` | feat(web): widen collapsed outline rail spacing and hover trigger |
| `3c8bee1a` | `8bfea830` | feat(import): add file source icons, streamline import UI, and skip invalid attachments by default |
| `5d1a2798` | `741dbcf7` | chore(i18n): rename file import source group label to Local files |
| `399529cc` | `5db55aed` | chore(i18n): clarify spreadsheet import creates one table note per worksheet |
| `eadee6c0` | `fe9735d7` | fix(import): keep strikethrough from imported notes (#970) |
| `e076091c` | `83ed3bd2` | perf(editor): optimize note scrolling and outline scroll tracking |
| `b06c1d2a` | `80b45029` | fix(assets): preserve server-wide attachment summary and refresh UI (Refs #980) |
| `f5038832` | `4d48d725` | feat(web): normalize code block language aliases and add note-wide sync (#978) |
| `aca6adca` | `fad5cd55` | feat(images): preserve long-screenshot clarity and unify cross-platform image compression |
| `f614a145` | `641a061f` | perf(web): isolate lucide dynamic icons and split note-import i18n per locale |
| `3d775e6a` | `43c56f8c` | feat(web): add note import entry to create menu (Refs #988) |
| `01fb296d` | `d85f6022` | fix(web): keep collapsed outline rail hit box clear of code block actions (Refs #1004) |
| `d6177602` | `9238ed22` | fix(editor): avoid blocking layout on large Markdown tables (#1000) (#1005) |
| `dc994cdc` | `—（跳过）` | Remember notebook sort preferences and order numbered titles naturally (#944) (#1010) |
| `512495ab` | `f0e8b979` | perf(editor): speed up multi-table Markdown parsing/layout and lazy-render Mermaid diagrams |
| `b523696c` | `—（跳过）` | perf(editor): lazy-load TodoSchedulePopover, ExternalLinkDialog, and MathFormulaDialog |
| `9284a718` | `cdbd68d4` | fix(web): replace rounded title input inset bar with inset ring (Refs #1026) |
| `15333a5d` | `—（跳过）` | 支持设置启动默认笔记本（#986） (#1022) |
| `1e060924` | `6afe8d60` | fix(poster): save high-resolution bounded preview images |
| `05e653e9` | `7b4c20bd` | feat(editor): preserve leading indentation on Enter inside code blocks (Refs #1040) |
| `e237e0e0` | `048d2744` | feat(web): support multi-select and batch delete in attachment manager (Refs #1038) |
| `331af639` | `—（跳过）` | feat(editor): render standalone note links as reference cards with validity checks (Refs #1034) |
| `7529a24c` | `—（跳过）` | fix(web): replace new Array(length) with Array.from in note-link-validation |
| `ce172406` | `—（跳过）` | perf(editor): lazy-load EditorNoteLinkPicker, EditorNoteSearchBar, EditorResourceDialogs, and WeChatCopyProgress |
| `6b46c52e` | `37e83f5c` | fix(web): bundle minimal pdfjs wasm decoder for CCITT/JBIG2 scans and warn on image decode failure (Refs #1011) |
| `714d79d8` | `—（跳过）` | feat(editor): support heading anchors in internal note links (Refs #1039) |
| `3f41c22e` | `1e588eec` | feat(web): anchor EditorTagPicker directly below add-tag trigger without animation (#1044) (#1048) |

### 8.2 Build and packaging (2026-12-12)

| Step | Result |
|---|---|
| `bun run prepare:poster:thumbnails` | 52 regenerated, 42 reused; required pre-filling the font cache (MB-sized fonts such as `mashan.woff2` exceeded the default 20 s route timeout) |
| `bun run build:web` | Passed (~5.3 s) |
| `bun run build:desktop:offline` | Passed: icons, `dist-offline`, Rust sidecar, `offline-server.exe`, NSIS installer |
| `node scripts/verify-desktop-offline.mjs --preflight-only` | PASS: packaged JavaScript modules are present and syntactically complete |

Artifacts (same-version files overwritten):

| File | Size | Time |
|---|---|---|
| `release/desktop-offline/EdgeEver-Offline-2.35.0-windows-x64.exe` | 173,506,353 B | 2026-12-12 22:50 |
| `release/desktop-offline/EdgeEver-Offline-2.35.0-windows-x64.exe.blockmap` | 182,722 B | 2026-12-12 22:50 |
| `release/desktop-offline/SHA256SUMS.txt` | updated to `c0ba2418…` | 2026-12-12 |

Not performed: installing on this machine, an old-to-new overlay upgrade drill, and the full `verify-desktop-offline.mjs` launch acceptance (it starts Electron and simulates offline).
