# EdgeEver Project Overview and Execution Paths

> **Source baseline:** `23fa4b47169301633d4f3b8ac35fbc9f047d58d2` (analysis on 2026-11-29)
> **Scope:** Static review of repository documentation, configuration, and source code; not every flow has been runtime-verified.
> **Companion:** [Interactive architecture page](project-overview.html) · [简体中文](project-overview.zh-CN.md)

## 1. Project at a glance

EdgeEver is a self-hostable, multi-client AI note-taking and personal knowledge-base application. Its core concepts are workspaces, notebooks, notes, and resources. Capabilities include rich-text/Markdown editing, offline editing and sync, structured tables, web clipping, sharing, AI, plugins, MCP, import/export, and backup.

The repository is a **Bun workspace monorepo**. Multiple clients connect to a shared primary API implementation; runtime-specific adapters provide databases, attachment storage, and native capabilities. Client implementations are not interchangeable: Web and desktop share the Web renderer, while Android and iOS are independent mobile apps.

## 2. Modules and technology

| Area | Responsibility | Main technology / boundary |
|---|---|---|
| `apps/web` | Web workspace, PWA, public sharing pages | React, Vite, React Router, TanStack Query, Tailwind, shadcn/ui, TipTap / ProseMirror; browser uses a Dexie / IndexedDB mirror and durable sync queue |
| `apps/api` | Auth, notes, notebooks, resources, sync, sharing, backup, plugins, and MCP API | Hono, Zod; `apps/api/src/index.ts` composes routes and middleware for the shared application |
| `apps/desktop` | Electron processes, windows, preload, IPC, and OS integration | Electron; reuses the `apps/web` renderer and exposes native capabilities through a restricted preload bridge |
| `crates/desktop-sidecar` | Desktop local data service | Rust, SQLite; Electron sends JSON-RPC over IPC and the sidecar exchanges newline-delimited JSON over stdin/stdout |
| `apps/mobile` | Android app | Expo, React Native, Expo Router, SQLite mirror; offline mutation queue uses AsyncStorage |
| `apps/ios` | Independent iOS app | Swift, SwiftUI, GRDB mirror and outbox, URLSession; WKWebView loads the bundled TipTap EditorBundle |
| `apps/extension` | Browser web clipper | Manifest V3; Readability extracts content and Turndown converts it to Markdown |
| `apps/site` | Official site and public guides | Astro static site, built and deployed independently |
| `packages/client` | Shared client capabilities for Web / Android | API request transport, direct AI client, streaming generation, attachment transfer, and related functionality |
| `packages/shared` | Shared domain models and logic | Types, Zod schemas, TipTap / Markdown conversion, table capabilities, and other shared behavior |
| `packages/plugin-api`, `packages/public-network`, `packages/image-host` | Plugin contract, public-network policy, and ImgBed protocol | Reusable boundary packages |
| `migrations/`, `scripts/`, `tests/` | Database migrations, development/build/deploy tooling, and automated tests | Bun scripts and SQL migrations; tests cover APIs, shared logic, runtimes, and end-to-end scenarios |

### Architecture overview

```mermaid
flowchart LR
  subgraph Clients[Clients]
    Web[Web / PWA]
    Desktop[Electron + Web renderer]
    Android[Android / Expo]
    iOS[iOS / SwiftUI]
    Ext[Browser clipper]
  end
  subgraph Local[Local data and native boundaries]
    Dexie[Web IndexedDB + queue]
    Sidecar[Desktop Rust sidecar + SQLite / outbox]
    AndroidDB[Android SQLite mirror + queue]
    iOSDB[iOS GRDB mirror + outbox]
    IPC[Electron IPC / preload]
  end
  subgraph Server[Shared server application]
    Hono[Hono routes / middleware]
    Domain[Domain services and validation]
    Contracts[Storage contracts / adapters]
    Hono --> Domain --> Contracts
  end
  subgraph Runtime[Runtime infrastructure]
    CF[Cloudflare Worker: D1 + R2]
    Docker[Bun self-hosted: SQLite + files or S3]
  end
  Model[AI providers]
  Web --> Dexie -->|HTTP API / sync| Hono
  Desktop --> IPC --> Sidecar
  Desktop -->|renderer HTTP sync| Hono
  Android --> AndroidDB -->|HTTP API / sync| Hono
  iOS --> iOSDB -->|URLSession / sync| Hono
  Ext -->|clip upload| Hono
  Contracts --> CF
  Contracts --> Docker
  Web -.direct model call; initial network failure may relay.-> Model
  Desktop -.direct model call.-> Model
  Android -.direct model call.-> Model
  iOS -.direct model call.-> Model
```

This diagram shows primary paths, not a guarantee that every API passes through the same domain-service layer. Some sync, backup, and table routes execute SQL directly through the storage contract; consult the route and service implementation for details.

## 3. Startup paths

### Local Web + API

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant Script as scripts/local-dev.mjs
  participant API as Wrangler API :8787
  participant Web as Vite Web :35173
  Dev->>Script: bun run dev
  Script->>Script: Prepare local config and apply local D1 migrations
  Script->>API: Start local API
  Script->>API: Wait for /api/health readiness
  Script->>Web: Start Vite and wait for Web readiness
  Web-->>Dev: Serve the browser workspace
```

In the root `package.json`, `dev` points to `dev:local`, which delegates orchestration to `scripts/local-dev.mjs start local`. It prepares migrations and the local session before launching the processes. The default local API port is `8787`; Vite runs on `35173`. Vite proxies `/api`, `/mcp`, and related requests to the API. This describes the local development profile; demo, remote, Web-only, desktop, and mobile scripts have different preparation steps.

Common entrypoints:

- `bun run dev`: complete local Web + API flow, including local migration/session preparation and API readiness checks.
- `bun run dev:web`: Vite only; it does not start the API or perform full local preparation.
- `bun run dev:remote`: local Vite plus a remote Wrangler API.
- `bun run dev:desktop`: Vite plus Electron; does not start the complete API and requires an available debug sidecar.
- `bun run dev:mobile` / `bun run dev:mobile:android`: starts Expo / Android development and device port forwarding; does not start the API.
- `bun run dev:self-hosted`: runs the Bun self-hosted server in watch mode; Web assets must be built first.

### Web workspace bootstrap

```mermaid
flowchart LR
  A[index.html] --> B[src/main.tsx]
  B --> C[i18n / theme / React Query / router]
  C --> D[app/App.tsx]
  D --> E{Public page or workspace}
  E -->|public| F[Share / form page]
  E -->|workspace| G[Session check and login / MFA]
  G --> H[WorkspaceApp]
  H --> I[createRepository(scope)]
  I --> J{Runtime}
  J -->|browser| K[Web repository + IndexedDB]
  J -->|desktop renderer| L[Desktop repository + sidecar]
```

The browser uses `BrowserRouter`; the desktop renderer uses `HashRouter`. After authentication, `WorkspaceApp` establishes the workspace data scope and creates a repository. The repository provides a common interface for note operations and selects a platform implementation at runtime.

### Other platforms

- **Desktop:** Electron main restores instance/session settings → starts the Rust sidecar and waits for readiness → registers IPC and preload capabilities → creates the Web renderer window. The renderer uses the local service through the desktop repository / IPC; renderer-side `desktop-sync.ts` performs HTTP incremental sync.
- **Android:** `expo-router/entry` → `app/_layout.tsx` → `app/index.tsx` → restore session → login/MFA or `WorkspaceScreen`. The client uses the shared TypeScript API client; SQLite stores the local mirror and AsyncStorage stores the mutation queue.
- **iOS:** `EdgeEverApp.swift` → `RootView` → `AppEnvironment.bootstrap()` → restore session and initialize the GRDB mirror, outbox, and sync engine → login or `WorkspaceView`. Networking uses the native URLSession client; editing uses the bundled TipTap WebView.

## 4. Core execution paths

### 4.1 Login and protected API requests

```text
Client login form
  → /api/v1/auth/* route
  → login-attempt limiting, password / MFA verification, and session creation
  → cookie or client credential storage
  → later /api/v1/* request passes authentication middleware
  → establish actor, workspace, scope, and notebook-access context
  → feature route checks operation permissions
```

The API root registers authentication routes and `/api/v1/*` protection middleware ahead of feature routes. Authentication alone does not grant access to every notebook: routes may also check scopes, workspace context, and notebook grants. See `apps/api/src/index.ts`, `apps/api/src/auth-routes.ts`, and `apps/api/src/request-auth.ts`.

### 4.2 Note editing and sync

```mermaid
sequenceDiagram
  participant UI as Web editor
  participant Repo as Web repository
  participant DB as IndexedDB transaction
  participant Queue as Durable sync queue
  participant API as REST API
  participant Service as Note write logic
  UI->>Repo: updateMemo(memo, edit)
  Repo->>DB: Write local note draft
  Repo->>Queue: Enqueue memo.update in same transaction
  Repo-->>UI: Return queued state immediately
  Queue->>API: Create edit session and send update
  API->>Service: Check access, revision / hash, and content
  Service-->>API: Write content, revision, and index data
  API-->>Queue: Return authoritative note
  Queue->>DB: Acknowledge queue item and merge remote state
```

Web `updateMemo()` writes the local note and queue item in one Dexie transaction, so the UI gets a local response first; offline, the queue retains the pending operation. The sync worker obtains an edit session for a note update and sends baseline revision, content hash, and related fields. A stale baseline can produce a conflict; this should not be described as unconditional “last write wins.” Android and iOS have their own local mirrors and outbox/sync engines, so their internal queue implementations should not be assumed identical to Web.

Key source: `apps/web/src/lib/repository.ts`, `apps/web/src/lib/sync-queue.ts`, `apps/web/src/lib/local-db.ts`, `apps/web/src/lib/local-mirror.ts`, `apps/api/src/memo-routes.ts`, and `apps/api/src/memo-service.ts`.

### 4.3 Initial and incremental sync

```text
Authenticated client → GET /api/v1/sync/bootstrap (paged initial snapshot + snapshotCursor)
                     → write notebooks / memos to local mirror
                     → save syncIdentity and cursor
Client → GET /api/v1/sync/changes?cursor=... (incremental changes)
       → apply changes to local mirror and advance cursor
Client → flush pending local outbox / queued mutations
```

Sync endpoints provide a snapshot and cursor-based changes. Clients merge the response into their local mirrors; lifecycle triggers, retries, and refresh policies differ by platform. `sync/bootstrap` is paginated, and later pages can avoid repeatedly fetching initial metadata; `sync/changes` reads changes after the supplied cursor. Do not describe ordinary sync as WebSocket-based: the project has a separate WebSocket use for poster-render events.

### 4.4 Shared-table mutations

A structured shared-table write is not simply an alias for a normal Markdown update. While processing a relevant queued note update, the sync queue obtains an edit session; if the server identifies the note as a shared table, the client converts the edit into a table mutation and calls the table-record API with idempotency receipt / revision information. The server applies version and replay checks, then commits shared-table state, history, and linked note content. If a request outcome is uncertain, the offline draft retains the exact attempt payload for safe retry and acknowledgment. See the shared-table routes and Issue #879 change record for implementation details.

Related code: `apps/web/src/lib/sync-queue.ts`, `apps/api/src/shared-table-routes.ts`, `apps/api/src/table-storage-migration.ts`; notes: `docs/changes/2026-11-25-issue-879-shared-table-storage.md`.

### 4.5 Attachment upload

```text
Client multipart upload
  → resource route and request validation
  → write object to storage (R2 / filesystem / S3 adapter)
  → write resource metadata and note association
  → return resource metadata
```

Attachment bytes go to BlobStore; metadata goes to the database. They are different kinds of records. The upload service has a compensating cleanup path if the metadata commit fails after the object was written. Deployment and backup documentation should distinguish database persistence from object-storage persistence/backup responsibility.

### 4.6 AI requests

AI requests normally go directly from the client to the configured provider. If a Web browser's initial request is blocked by network or CORS restrictions, it may be relayed through the authenticated instance. This fallback applies only to an initial failure before an HTTP response has arrived or a stream has begun. After a response or stream output begins, the client must not automatically invoke the model a second time. Desktop and native mobile keep direct client connections; private-network model endpoints must be reachable from the device.

This boundary avoids sending model API keys to the application server by default and prevents retries from duplicating generation or billing. See `packages/client/src/index.ts` and the API-side AI relay route/service.

### 4.7 MCP tool calls

```text
MCP client → /mcp → JSON-RPC / MCP message handling
  → tool authorization and parameter-schema validation
  → workspace tool executor
  → reuse note / search / table domain capabilities
  → MCP response
```

Remote MCP and the stdio CLI are different entrypoints. They may reuse tool-execution capabilities, but the stdio bridge is not the API server's network entrypoint. See `apps/api/src/mcp-routes.ts`, the MCP tool executor, and `scripts/edgeever-mcp-stdio.mjs`.

### 4.8 Desktop backup

Desktop backup is initiated by Electron backup-management code, delegated to a backup worker for consistent reads and archive creation, and coordinated with server backup routes for state/version checks. Shared archive code handles ZIP contents, chunking, encryption, and related format behavior. Newer table chunk/history details should be checked against current code and the associated change record. Backup, restore, and instance deployment are separate operations; a completed client backup does not mean that the server has been migrated or restored.

Topic: [Desktop scheduled-backup design](desktop-scheduled-backup-design.md). This is a topic/design document; prefer current source behavior if it differs.

## 5. Data and consistency

### Note content

Notes persist three content representations for distinct use cases:

| Field | Purpose |
|---|---|
| `content_json` | TipTap / ProseMirror document, the editor's structured authoritative format |
| `content_markdown` | Interoperability for APIs, agents, import/export, and external tools |
| `content_text` | Full-text search, summaries, and indexing |

Write paths must keep these representations and related index/revision data consistent. The exact route-to-service sequence is defined by implementation and migrations; it should not be inferred from field names alone.

### Consistency mechanisms

- **Local-first does not mean conflict-free:** clients persist locally before upload; server revision, content hash, and edit sessions detect stale baselines and concurrent updates.
- **Sync cursor:** the initial snapshot carries a snapshot cursor / sync identity, and incremental requests use a cursor. Local data must be isolated by workspace and account.
- **Queue and acknowledgment:** durable queues make offline writes recoverable; idempotency/receipt semantics determine whether an uncertain operation can be safely retried.
- **Table-specific state:** Shared tables have dedicated storage, revision/receipt state, and migration paths; ordinary memo content alone does not represent their complete state.
- **Attachment separation:** the database stores resource metadata and opaque object keys; the object itself lives in object storage. A working database does not prove attachment objects can be restored.

### Client storage differences

| Platform | Local mirror / primary store | Pending mutations | Sync implementation |
|---|---|---|---|
| Web browser | Dexie / IndexedDB | Durable Dexie queue | Web repository, local mirror, queued-sync hooks |
| Desktop | Rust sidecar SQLite | Sidecar outbox / local data state | Renderer `desktop-sync.ts` over HTTP |
| Android | Expo SQLite mirror | AsyncStorage queue | React Native sync hooks + shared TypeScript client |
| iOS | GRDB SQLite mirror | SQLite outbox | Swift sync engine / flusher + URLSession |

## 6. Backend runtimes and infrastructure boundaries

```text
Cloudflare Worker ─┐
                   ├─ fetchEdgeEverApp(request, env, ctx) → Hono application
Bun self-hosted ───┘
```

- `apps/api/src/index.ts` exposes platform-neutral `fetchEdgeEverApp()`. The Worker handles static assets and selected public-page routing, then injects the Cloudflare environment.
- Cloudflare uses D1 and R2 through storage adapters.
- Docker / Bun uses `scripts/self-hosted-server.mjs`, with SQLite and filesystem or S3-compatible object storage; startup checks configuration and applies unapplied SQL migrations.
- Both runtimes share the primary routes and business code. The boundary is implemented by `apps/api/src/storage-contract.ts` and its adapters, not by two separate API implementations.
- PostgreSQL has a reserved abstraction contract but is **not currently an implemented self-hosted backend**.
- Database changes follow the repository rule: add a new incrementing migration; do not edit an already-applied migration.

More detail: [Self-hosting and Docker architecture](self-hosting-architecture.md) · [简体中文](self-hosting-architecture.zh-CN.md).

## 7. Developer entrypoints

### Suggested source-reading order

1. `package.json`: workspaces, scripts, and common commands.
2. `scripts/local-dev.mjs`: local process orchestration and readiness/migration order.
3. `apps/web/src/main.tsx` → `apps/web/src/app/App.tsx` → `apps/web/src/components/WorkspaceApp.tsx`: Web bootstrap and authenticated workspace.
4. `apps/web/src/lib/repository.ts` → `local-db.ts`, `sync-queue.ts`, `local-mirror.ts`: local data abstraction and synchronization.
5. `apps/api/src/index.ts` → `memo-routes.ts` → `memo-service.ts` and `sync-routes.ts`: server entry and representative business path.
6. `scripts/self-hosted-server.mjs`, `apps/desktop/src/main/index.mjs`, and mobile entrypoints: runtime and client differences.
7. `migrations/`, `packages/shared/`, and `packages/client/`: data structures, shared models/conversions, and client transport.

### Common commands

```sh
bun install
bun run dev
bun run typecheck
bun run typecheck:mobile
bun run build:web
```

These are suggested reading/verification entrypoints; this static review did not run them. Android feature testing must follow the repository requirement to use a USB-connected physical device, not an emulator.

### Further reading

- [Self-hosting and Docker architecture](self-hosting-architecture.md)
- [Plugin development](plugin-development.md)
- [Desktop scheduled-backup design](desktop-scheduled-backup-design.md)
- [Shared-table storage change (Issue #879)](changes/2026-11-25-issue-879-shared-table-storage.md)
- [Project README](../README.md)

## 8. Analysis limits

This guide is a static review against source baseline `23fa4b47169301633d4f3b8ac35fbc9f047d58d2`, intended as navigation rather than a normative API contract. The application was not started, and Web/native clients, Docker, and Cloudflare deployment were not run. Therefore, this document does not claim end-to-end, cross-version migration, physical-device, or production-environment verification. As code evolves, confirm execution details in the linked source files.
