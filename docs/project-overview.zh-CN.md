# EdgeEver 项目总览与执行链路

> **源码基线：** `23fa4b47169301633d4f3b8ac35fbc9f047d58d2`（2026-11-29 分析）
> **范围：** 基于仓库文档、配置与源码的静态梳理；不代表所有流程均经运行验证。
> **配套展示：** [交互式架构页](project-overview.html) · [English](project-overview.md)

## 1. 项目定位

EdgeEver 是可自托管、支持多端的 AI 笔记与个人知识库。产品围绕笔记本、笔记、资源和工作区协作，提供富文本/Markdown 编辑、离线编辑与同步、结构化表格、网页剪藏、分享、AI、插件、MCP、导入导出和备份等能力。

整体是一个 **Bun workspace monorepo**：多种客户端接入同一套主要 API 业务实现；不同运行时通过适配器提供数据库、附件对象存储和原生能力。客户端形态不同，不能把它们视为同一个 UI 的简单打包：Web 与桌面复用 Web renderer，Android 和 iOS 是各自独立的移动应用。

## 2. 模块与技术栈

| 区域 | 主要职责 | 主要技术 / 边界 |
|---|---|---|
| `apps/web` | Web 工作区、PWA、公开分享页 | React、Vite、React Router、TanStack Query、Tailwind、shadcn/ui、TipTap / ProseMirror；浏览器端使用 Dexie / IndexedDB 本地镜像与持久化同步队列 |
| `apps/api` | 认证、笔记、笔记本、资源、同步、分享、备份、插件与 MCP API | Hono、Zod；由 `apps/api/src/index.ts` 组装路由与中间件，执行共用业务应用 |
| `apps/desktop` | Electron 桌面进程、窗口、preload、IPC 与系统集成 | Electron；复用 `apps/web` 渲染界面，受限 preload 桥接原生功能 |
| `crates/desktop-sidecar` | 桌面本地数据服务 | Rust、SQLite；Electron 经 IPC 传递 JSON-RPC 请求，sidecar 以 stdin/stdout 换行 JSON 通信 |
| `apps/mobile` | Android 原生应用 | Expo、React Native、Expo Router、SQLite 镜像；离线变更队列使用 AsyncStorage |
| `apps/ios` | 独立 iOS 应用 | Swift、SwiftUI、GRDB 本地镜像与 outbox、URLSession；WKWebView 加载打包的 TipTap EditorBundle |
| `apps/extension` | 浏览器网页剪藏 | Manifest V3；Readability 提取正文、Turndown 转换 Markdown |
| `apps/site` | 官网与公开指南 | Astro 静态站，可独立构建和部署 |
| `packages/client` | Web / Android 共用客户端能力 | API 请求传输、AI 客户端直连、流式生成及附件传输等 |
| `packages/shared` | 跨应用领域模型与纯逻辑 | 类型、Zod schema、TipTap / Markdown 转换、表格等共享能力 |
| `packages/plugin-api`、`packages/public-network`、`packages/image-host` | 插件契约、公网访问策略、ImgBed 协议实现 | 供应用复用的边界包 |
| `migrations/`、`scripts/`、`tests/` | 数据库迁移、开发/构建/部署辅助、自动化测试 | Bun 脚本与 SQL 迁移；测试覆盖 API、共享逻辑、运行时和端到端场景 |

### 架构总览

```mermaid
flowchart LR
  subgraph Clients[客户端]
    Web[Web / PWA]
    Desktop[Electron + Web renderer]
    Android[Android / Expo]
    iOS[iOS / SwiftUI]
    Ext[浏览器剪藏]
  end
  subgraph Local[端侧数据与原生边界]
    Dexie[Web IndexedDB + 队列]
    Sidecar[桌面 Rust sidecar + SQLite / outbox]
    AndroidDB[Android SQLite 镜像 + 队列]
    iOSDB[iOS GRDB 镜像 + outbox]
    IPC[Electron IPC / preload]
  end
  subgraph Server[共用服务端应用]
    Hono[Hono 路由 / 中间件]
    Domain[领域服务与校验]
    Contracts[存储契约 / 适配器]
    Hono --> Domain --> Contracts
  end
  subgraph Runtime[运行时基础设施]
    CF[Cloudflare Worker: D1 + R2]
    Docker[Bun 自托管: SQLite + 文件或 S3]
  end
  Model[AI 提供方]
  Web --> Dexie -->|HTTP API / 同步| Hono
  Desktop --> IPC --> Sidecar
  Desktop -->|renderer HTTP 同步| Hono
  Android --> AndroidDB -->|HTTP API / 同步| Hono
  iOS --> iOSDB -->|URLSession / 同步| Hono
  Ext -->|上传剪藏| Hono
  Contracts --> CF
  Contracts --> Docker
  Web -.模型直连；初始网络失败可中转兜底.-> Model
  Desktop -.模型直连.-> Model
  Android -.模型直连.-> Model
  iOS -.模型直连.-> Model
```

这张图表达主要数据路径，不表示每个 API 都经过同一个领域服务。部分同步、备份和表格相关路由会直接通过存储契约执行 SQL；具体逻辑以相应路由与服务代码为准。

## 3. 启动链路

### 本地 Web + API

```mermaid
sequenceDiagram
  participant Dev as 开发者
  participant Script as scripts/local-dev.mjs
  participant API as Wrangler API :8787
  participant Web as Vite Web :35173
  Dev->>Script: bun run dev
  Script->>Script: 准备本地配置、应用 D1 本地迁移
  Script->>API: 启动本地 API
  Script->>API: 等待 /api/health 就绪
  Script->>Web: 启动 Vite 并等待 Web 可用
  Web-->>Dev: 提供浏览器工作区
```

根 `package.json` 中 `dev` 指向 `dev:local`，再由 `scripts/local-dev.mjs start local` 编排准备与进程。默认本地 API 端口为 `8787`，Vite 为 `35173`。Vite 将 `/api`、`/mcp` 等请求代理到 API。此处描述的是本地开发 profile；demo、remote、纯 Web、桌面和移动端脚本的准备步骤各不相同。

常用入口：

- `bun run dev`：本地 Web 与 API 完整链路，先准备本地迁移和会话，再检查 API 就绪。
- `bun run dev:web`：仅启动 Vite；不会自动启动 API 或运行完整本地准备。
- `bun run dev:remote`：本地 Vite + 远程 Wrangler API。
- `bun run dev:desktop`：Vite + Electron；不自动启动完整 API，也要求可用的 debug sidecar。
- `bun run dev:mobile` / `bun run dev:mobile:android`：启动 Expo / Android 开发流程与设备端口转发；不启动 API。
- `bun run dev:self-hosted`：以 watch 模式运行 Bun 自托管服务；Web 静态资源需先构建。

### Web 工作区初始化

```mermaid
flowchart LR
  A[index.html] --> B[src/main.tsx]
  B --> C[国际化 / 主题 / React Query / Router]
  C --> D[app/App.tsx]
  D --> E{公开页面或工作区}
  E -->|公开| F[分享 / 表单页面]
  E -->|工作区| G[会话检查与登录 / MFA]
  G --> H[WorkspaceApp]
  H --> I[createRepository(scope)]
  I --> J{运行环境}
  J -->|浏览器| K[Web repository + IndexedDB]
  J -->|桌面 renderer| L[Desktop repository + sidecar]
```

浏览器路由使用 `BrowserRouter`，桌面 renderer 使用 `HashRouter`。`WorkspaceApp` 在认证后建立工作区数据范围并创建 repository；repository 将同一组笔记操作抽象成端侧数据接口，再按运行环境选择实现。

### 其他平台启动

- **桌面：** Electron main 恢复实例与会话配置 → 启动 Rust sidecar 并等待就绪 → 注册 IPC 与 preload 能力 → 创建 Web renderer 窗口。renderer 通过 desktop repository / IPC 使用本地服务；HTTP 增量同步由 renderer 的 `desktop-sync.ts` 执行。
- **Android：** `expo-router/entry` → `app/_layout.tsx` → `app/index.tsx` → 恢复会话 → 登录/MFA 或 `WorkspaceScreen`。客户端使用共享 TypeScript API client；SQLite 保存本地镜像，AsyncStorage 保存变更队列。
- **iOS：** `EdgeEverApp.swift` → `RootView` → `AppEnvironment.bootstrap()` → 恢复会话并创建 GRDB 镜像、outbox 和 sync engine → 登录或 `WorkspaceView`。网络通过原生 URLSession 客户端，编辑器通过打包的 TipTap WebView。

## 4. 核心执行链路

### 4.1 登录与受保护 API

```text
客户端登录表单
  → /api/v1/auth/* 路由
  → 登录尝试限制、密码 / MFA 校验与 session 创建
  → cookie 或客户端凭据保存
  → 后续 /api/v1/* 请求通过认证中间件
  → 建立 actor、workspace、scope 与 notebook access 上下文
  → 具体路由再次检查操作权限
```

API 根应用将认证路由与 `/api/v1/*` 保护中间件注册在功能路由前。认证通过不代表请求可访问任意笔记本：路由仍可能校验 scope、workspace 和 notebook grant。参考 `apps/api/src/index.ts`、`apps/api/src/auth-routes.ts`、`apps/api/src/request-auth.ts`。

### 4.2 普通笔记编辑与同步

```mermaid
sequenceDiagram
  participant UI as Web 编辑器
  participant Repo as Web repository
  participant DB as IndexedDB 本地事务
  participant Queue as 持久化同步队列
  participant API as REST API
  participant Service as 笔记写入逻辑
  UI->>Repo: updateMemo(memo, edit)
  Repo->>DB: 写入本地笔记草稿
  Repo->>Queue: 同一事务入队 memo.update
  Repo-->>UI: 立即返回 queued 状态
  Queue->>API: 创建 edit session 并发送变更
  API->>Service: 校验权限、revision / hash 与内容
  Service-->>API: 写入内容、修订和索引数据
  API-->>Queue: 返回权威笔记
  Queue->>DB: 确认队列项并合并远端状态
```

Web `updateMemo()` 在同一 Dexie 事务中写入本地笔记和队列项，因此界面先获得本地响应；离线时队列保留待发。同步 worker 为笔记更新取得 edit session，并传入预期 revision、content hash 等基线。服务端发现基线冲突时，不应被描述为“最后写入覆盖”：客户端进入冲突处理路径。Android 与 iOS 有独立的本地镜像和 outbox/sync engine，不能直接假设内部队列实现与 Web 一致。

关键源码：`apps/web/src/lib/repository.ts`、`apps/web/src/lib/sync-queue.ts`、`apps/web/src/lib/local-db.ts`、`apps/web/src/lib/local-mirror.ts`、`apps/api/src/memo-routes.ts`、`apps/api/src/memo-service.ts`。

### 4.3 初始同步与增量同步

```text
认证客户端 → GET /api/v1/sync/bootstrap（分页初始快照 + snapshotCursor）
           → 写入本地 notebooks / memos 镜像
           → 保存 syncIdentity 与游标
客户端 → GET /api/v1/sync/changes?cursor=...（增量变化）
       → 按变更应用至端侧镜像并推进游标
客户端 → flush 本地 outbox / 队列中的待上传变更
```

同步接口为客户端提供快照与游标变更。客户端负责把响应合并到本地镜像；端侧的生命周期触发、重试和刷新策略因平台而不同。`sync/bootstrap` 会分页，后续页可避免重复拉取初始元数据；`sync/changes` 读取给定游标后的变化。不要将普通同步 WebSocket 化：项目另有 poster-render events 的 WebSocket 用途。

### 4.4 共享表格修改

结构化共享表格写入并非普通 Markdown 更新的简单别名。同步队列在处理相关笔记更新时获取 edit session；如服务端标识该笔记属于 shared table，则转换为表格 mutation，携带幂等 receipt / revision 信息调用表格记录 API。服务端应用版本与重放检查，再提交共享表格状态、历史与关联笔记内容。离线草稿需在请求结果不确定时保留精确尝试内容，以便重试和确认。详细实现以共享表格路由及 Issue #879 变更说明为准。

相关代码：`apps/web/src/lib/sync-queue.ts`、`apps/api/src/shared-table-routes.ts`、`apps/api/src/table-storage-migration.ts`；说明：`docs/changes/2026-11-25-issue-879-shared-table-storage.md`。

### 4.5 附件上传

```text
客户端 multipart 上传
  → 资源路由与请求校验
  → 写入对象存储（R2 / 文件 / S3 适配器）
  → 写入资源元数据及笔记关联
  → 返回 resource 元数据
```

附件字节进入 BlobStore，元数据进入数据库；两者不是同一类记录。上传业务服务在元数据提交失败时有清理已写入对象的补偿路径。部署文档需区分数据库备份与对象存储的持久化/备份责任。

### 4.6 AI 请求

AI 模型请求原则上从客户端直连已配置的提供方。Web 浏览器初始请求在网络或 CORS 限制下可使用已认证实例中转；该兜底仅针对尚未获得 HTTP 响应或尚未开始接收流结果的初始失败。已有响应或流输出后不得自动再次调用模型。桌面和原生移动端保持客户端直连；内网模型端点必须可由设备访问。

此边界避免将模型 API Key 无条件送到应用服务器，也避免重试导致重复生成或重复计费。参考 `packages/client/src/index.ts` 及 API 侧 AI 中转路由/服务。

### 4.7 MCP 工具调用

```text
MCP 客户端 → /mcp → JSON-RPC / MCP 消息处理
  → 工具鉴权与参数 schema 校验
  → workspace tool executor
  → 复用笔记 / 搜索 / 表格等领域能力
  → MCP 响应
```

Remote MCP 与 stdio CLI 是不同接入形态；它们可复用工具执行能力，但不要把 stdio bridge 当成 API server 的网络入口。参考 `apps/api/src/mcp-routes.ts`、MCP tool executor 和 `scripts/edgeever-mcp-stdio.mjs`。

### 4.8 桌面备份

桌面备份链路由 Electron 的备份管理代码触发，交给备份 worker 进行一致性读取和归档，再与服务端备份路由协作校验状态/版本；共享归档代码负责 ZIP 内容、分块与加密等格式能力。表格分块/历史等新格式细节应以当前实现和相应变更说明为准。备份数据、恢复流程和实例部署并不是同一操作；完成客户端备份不等于服务器已迁移或已恢复。

专题说明：[桌面定时备份设计](desktop-scheduled-backup-design.zh-CN.md)。这是专题设计文档，若与当前源码行为存在出入，以当前实现为准。

## 5. 数据与一致性要点

### 笔记内容

持久化的笔记内容保留三种表示，分别服务不同场景：

| 字段 | 作用 |
|---|---|
| `content_json` | TipTap / ProseMirror 文档，编辑器结构化权威格式 |
| `content_markdown` | API、Agent、导入导出和外部生态互操作 |
| `content_text` | 全文搜索、摘要及索引 |

写入路径应维护这些表示及关联索引/修订数据的一致性；具体由相关服务与迁移实现，不能仅凭字段名推断每条 route 的调用顺序。

### 关键一致性机制

- **本地优先但不等于无冲突：** 客户端先保存本地，再异步上传；服务端 revision、content hash 与 edit session 用于检测旧基线和并发变更。
- **同步游标：** 初始快照携带 snapshot cursor / sync identity，增量同步按 cursor 请求；客户端需按 workspace 与账号隔离本地数据。
- **队列与确认：** 持久化队列使离线写入可恢复；对请求结果不明确的操作，重放/receipt 设计影响是否能安全重试。
- **表格专用状态：** Shared table 有独立存储、修订/receipt 和切换路径，不能仅以普通 memo 内容表示其全部状态。
- **附件分层：** 数据库记录资源元数据与不透明 object key；实际内容在对象存储。数据库可用不代表附件对象已备份可恢复。

### 端侧存储差异

| 平台 | 本地镜像 / 主存储 | 待同步变更 | 同步实现 |
|---|---|---|---|
| 浏览器 Web | Dexie / IndexedDB | Dexie 持久化队列 | Web repository、local mirror、queued sync hooks |
| 桌面 | Rust sidecar SQLite | sidecar outbox / 本地数据状态 | renderer `desktop-sync.ts` 通过 HTTP 同步 |
| Android | Expo SQLite 镜像 | AsyncStorage 队列 | React Native sync hooks + shared TypeScript client |
| iOS | GRDB SQLite 镜像 | SQLite outbox | Swift sync engine / flusher + URLSession |

## 6. 后端运行时与基础设施边界

```text
Cloudflare Worker ─┐
                   ├─ fetchEdgeEverApp(request, env, ctx) → Hono 应用
Bun 自托管入口 ────┘
```

- `apps/api/src/index.ts` 暴露平台无关的 `fetchEdgeEverApp()`；Worker 负责静态资源与特定公开页面分流，并注入 Cloudflare 环境。
- Cloudflare 通过存储适配器使用 D1 与 R2。
- Docker / Bun 入口在 `scripts/self-hosted-server.mjs`，运行时使用 SQLite 和本地文件或 S3 兼容对象存储；启动时检查配置并应用未执行 SQL migrations。
- 两种运行时共用主要路由与业务代码。接口边界在 `apps/api/src/storage-contract.ts` 等适配器，而不是两套独立 API 实现。
- PostgreSQL 有抽象契约预留，但**当前不是已实现的可用自托管后端**。
- 数据库改动按仓库规则新增递增编号 migration，不修改已执行的历史迁移。

更详细的自托管说明：[中文架构文档](self-hosting-architecture.zh-CN.md) · [English](self-hosting-architecture.md)。

## 7. 开发者阅读与验证入口

### 建议源码阅读顺序

1. `package.json`：workspace、脚本与常用命令。
2. `scripts/local-dev.mjs`：本地开发进程和 ready/migration 顺序。
3. `apps/web/src/main.tsx` → `apps/web/src/app/App.tsx` → `apps/web/src/components/WorkspaceApp.tsx`：Web 启动与认证工作区。
4. `apps/web/src/lib/repository.ts` → `local-db.ts`、`sync-queue.ts`、`local-mirror.ts`：本地数据抽象和同步。
5. `apps/api/src/index.ts` → `memo-routes.ts` → `memo-service.ts` 与 `sync-routes.ts`：服务端入口和代表性业务路径。
6. `scripts/self-hosted-server.mjs`、`apps/desktop/src/main/index.mjs`、移动端入口：运行时和客户端差异。
7. `migrations/`、`packages/shared/`、`packages/client/`：数据结构、共享类型/转换和客户端传输。

### 常用命令

```sh
bun install
bun run dev
bun run typecheck
bun run typecheck:mobile
bun run build:web
```

这些命令列为阅读/验证入口，不代表本次静态分析已经执行它们。Android 功能调测应遵守项目要求，使用 USB 真机而非模拟器。

### 延伸资料

- [自托管与 Docker 架构](self-hosting-architecture.zh-CN.md)
- [插件开发](plugin-development.zh-CN.md)
- [桌面定时备份设计](desktop-scheduled-backup-design.zh-CN.md)
- [共享表格存储变更（Issue #879）](changes/2026-11-25-issue-879-shared-table-storage.md)
- [项目 README](../README.zh-CN.md)

## 8. 分析边界

本文件按源码基线 `23fa4b47169301633d4f3b8ac35fbc9f047d58d2` 进行静态梳理，作为导航而非规范性 API 合约。分析未启动应用，也未运行 Web、原生客户端、Docker 或 Cloudflare 部署；因而不声称完成端到端、跨版本迁移、真实设备或生产环境验证。代码持续演进后，执行细节应回到链接的源文件确认。
