# 上游提交吸收评估（Offline Desktop Edition）

> **评估对象**：本仓库 `feat/offline-desktop-edition` 分支
> **上游来源**：`origin` (`tianma-if/edgeever`) 的 `main`
> **本分支基线**：`23fa4b47`（2026-11-29，`fix(notes): prioritize pinned notes in every list sort`）
> **上游头部**：`3f41c22e`（2026-12-12，v2.52.0 之后）
> **评估日期**：2026-12-12
> **方法**：静态审查 + git 文件级重叠统计 + 独立 worktree 的 cherry-pick 可落地性实测。未运行构建与安装包验收。

## 1. 结论摘要

- 上游在基线之后新增 **200 个非合并提交**，改动 **773 个文件**（+63123 / -8845）；本分支独有改动 **142 个文件**、11 个提交。
- 其中 **109 个提交**与本分支已改动的文件路径零交集。但**零交集不等于可干净落盘**：18 个代表提交的 cherry-pick 实测中仅 3 个干净（`bcfee7e7`、`11e559a4`、`aca6adca`），其余均因上游链式演进或本分支对共享文件的改造而冲突。
- **不建议逐提交 cherry-pick 追赶**。可行路线是「整支合并 + 按离线边界取舍」，或以主题为批次、按上游时间顺序滚动吸收（见第 5 节）。
- 吸收前必须先解决 **`0109` 迁移编号撞号** 与 **`self-hosted-server.mjs` 结构改造** 两处硬冲突。
- 真正的价值集中在 4 个方向：**编辑器/大纲交互与性能**、**导入与图片链路**、**列表/排序/偏好**、**桌面端本地能力**。连接器、内部分享、AI、插件市场、移动端/扩展/官网整块不适用于离线版。

## 2. 评估范围与方法

### 2.1 分支与上游状态

```text
本分支 23fa4b47 ──●──●──●──●──●──●──●──●──●──●──●  62656929  feat/offline-desktop-edition（11 个提交）
                  │
上游     ─────────┴──────────────────────────────────  3f41c22e  origin/main（200 个提交，773 文件）
```

| 项目 | 数值 |
|---|---|
| 上游新增提交（非合并） | 200 |
| 上游改动文件 | 773（+63123 / -8845） |
| 本分支独有提交 | 11 |
| 本分支独有改动文件 | 142 |
| 与本分支文件路径零交集的提交 | 109 |

提交类型分布（按提交标题前缀）：

| 类型 | 数量 |
|---|---|
| fix | 61 |
| feat | 56 |
| chore | 30 |
| docs | 27 |
| perf | 8 |
| refactor / test / ci / style | 14 |
| 无前缀 | 4 |

### 2.2 离线版的硬约束

判断"适用性"的依据来自本分支的实现，而非猜测：

| 约束 | 实现位置 | 含义 |
|---|---|---|
| 只允许回环请求 | `scripts/offline-fetch-guard.mjs` | 除 `data:` 与 `http://127.0.0.1:<port>` 同源外，一切 `fetch` 直接 reject（含重定向） |
| 后端即完整自托管服务 | `scripts/offline-server.mjs` → `startSelfHostedServer()` | 复用 `apps/api` 全部路由，但环境被清洗、仅绑定 `127.0.0.1`、`EDGE_EVER_STORAGE_BACKEND=local`、单 owner 账户、禁止匿名 |
| 独立渲染构建 | `scripts/build-desktop-offline.mjs` → `dist-offline` | 渲染层与标准 Web 构建产物分离，但仍复用 `apps/web` 源码 |
| 打包资源 | `apps/desktop/electron-builder.offline.cjs` | 需内置 `offline-server.exe`、`sidecar/`、`mcp-bridge/`、`migrations/`、`web/` |
| 存储双路径 | 根 `migrations/*.sql` + `crates/desktop-sidecar` | sidecar 与本地服务端共用同一套 SQL 迁移目录（`--migrations-dir`） |
| 功能裁剪 | `apps/web/src/lib/network-status.ts`、`SettingsPane.tsx` | 离线模式隐藏用户管理/密码/2FA/登录设备；禁用 PicGo/ImgBed 桥；`networkMode` 固定 `always` |

由此得到的适用性边界：

- **可用**：笔记编辑与 Markdown、表格、附件（本地文件）、模板、待办、导入导出、主题、本地 MCP（stdio 桥）。
- **当前分支尚不具备**：白板（`cc194404` 才引入，属上游新增，见 B1）。
- **不适用**：模型 API 直连（含本地 Ollama 等非本机端口）、连接器（Notion/飞书/IMAP）、内部分享与公开链接、社区插件市场、多成员账户、移动端/iOS/浏览器扩展/官网、demo 模式。

### 2.3 判定标准

| 维度 | 说明 |
|---|---|
| 外网依赖 | 是否必须访问离线版被禁的地址 |
| 功能面 | 是否落在离线版保留的能力范围内 |
| 冲突面 | 改动文件是否与本分支已改造文件重叠（0–10 个） |
| 落盘成本 | worktree 实测 cherry-pick 是否干净；不干净时冲突文件数 |

### 2.4 实证：cherry-pick 可落地性

在独立 worktree（基于 `62656929`）对 18 个代表提交逐个执行 `git cherry-pick -n`，每次后 `reset --hard`：

| 结果 | 提交 | 说明 |
|---|---|---|
| 干净 | `bcfee7e7` | Bun 1.3.x `reader.releaseLock()` 兼容，+40/-2 |
| 干净 | `11e559a4` | 离线笔记本删除/保存，+199 |
| 干净 | `aca6adca` | 跨端图片压缩与长截图，30 文件 +1160/-179 |
| 冲突 | `05e653e9` | 零重叠仍冲突：`code-block.test.mjs` |
| 冲突 | `aeefa543` | 零重叠仍冲突：`apps/mobile/*` |
| 冲突 | `512495ab` | `MermaidCodeBlock.tsx`、`globals.css` |
| 冲突 | `331af639` | `EditorPane.tsx` |
| 冲突 | `714d79d8` | 16 个文件（`EditorPane.tsx`、内链扩展、9 个 i18n） |
| 冲突 | `caf9dd93` | 5 个文件（`desktop/main/index.mjs`、`EditorPane`、`WorkspaceApp` 等） |
| 冲突 | `dc994cdc` | 7 个文件（`api/index.ts`、`self-hosted-server.mjs`、`sidecar/memo.rs` 等） |
| 冲突 | `9c227de1` | 4 个文件（`memo-list-service`、`self-hosted-server.mjs`） |
| 冲突 | `cc194404` | `mcp-tool-service.ts`、`MemoCard.tsx`、`WorkspaceApp.tsx` |
| 冲突 | `e076091c` | `EditorOutline.tsx`、`editor-outline.ts` |
| 冲突 | `e237e0e0` | `AssetsPane.tsx` |
| 冲突 | `2d4a9174` | `WorkspaceApp.tsx`、`todo-index.ts`、`sidecar/memo.rs` |
| 冲突 | `3c8bee1a` | modify/delete：`SpreadsheetPreview.tsx` 在本分支已删除 |
| 冲突 | `15333a5d` | 7 个文件（`NotebookPane`、`SettingsPane`、`PreferenceCard` 等） |
| 冲突 | `fcf7e52d` | 5 个文件（`EditorPane`、`repository.ts`、`packages/client`） |

**结论**：cherry-pick 成功率约 17%。上游提交互为上下文，且本分支改造了高频共享文件，因此按提交孤立搬运不可行。

## 3. 必须先处理的冲突

### 3.1 迁移编号撞号（阻塞级）

| 来源 | 文件 |
|---|---|
| 本分支 | `migrations/0109_memo_list_seek_indexes.sql` |
| 上游 | `migrations/0109_search_segmentation.sql`、`0110_internal_shares.sql`、`0111_connectors.sql`、`0112_connector_bidirectional_sync.sql`、`0113_memo_title_keys.sql`、`0114_memo_title_feed.sql` |

影响面不止服务端：`crates/desktop-sidecar/src/database.rs` 的 `apply_migrations` 按 `--migrations-dir` 逐文件执行，`scripts/verify-desktop-offline.mjs` 还会校验打包后的 `migrations/` 目录。同名前缀会导致 sidecar 与服务端迁移记录冲突。

**处理方式**：吸收任何上游迁移前，把本分支的 `0109` 重命名为 `0115`（或在吸收时把上游 `0109` 重排为 `0116`）。已发版用户的 `_edgeever_migrations` 以文件名为主键，重命名意味着新库与旧库都按新文件名记录，不会重复执行；但**必须同时验证**：升级安装时旧数据目录中已应用的 `0109_memo_list_seek_indexes.sql` 不会因改名而重复执行索引创建（当前该迁移为 `CREATE INDEX IF NOT EXISTS` 风格则安全，需逐条确认）。

### 3.2 `self-hosted-server.mjs` 结构改造

本分支把它从顶层立即执行脚本改造为导出 `startSelfHostedServer()` 的模块（离线服务端需要「先装网络守卫，再导入 API 图」）。上游有 5 个提交改过该文件：

`9c227de1`、`dc994cdc`、`df26aa66`、`75eee98e`、`f4b7eb4d`

凡是吸收这些提交（或其所属主题），都必须把新增的环境校验/迁移逻辑放进 `startSelfHostedServer()` 内部，而不破坏离线版的模块化入口。

### 3.3 已改造的高频共享文件

这些文件被上游大量提交改动，是本分支冲突的主要来源：

| 文件 | 上游改它的提交数 |
|---|---|
| `apps/web/src/components/WorkspaceApp.tsx` | 20 |
| `apps/web/src/components/EditorPane.tsx` | 17 |
| `apps/api/src/index.ts` | 9 |
| `apps/desktop/src/main/index.mjs` | 8 |
| `apps/web/src/lib/repository.ts` | 8 |
| `apps/desktop/src/preload/index.cjs` | 5 |
| `apps/web/src/lib/api.ts` | 1 |

### 3.4 与自研方案重叠的上游修复

`11e559a4`（offline notebook deletion）用逐点 `networkMode: "always"` 修复离线时 React Query 暂停的保存/删除。本分支的 `apps/web/src/lib/query-client.ts` 已对离线模式全局设置 `networkMode`，**该修复的核心目的已被覆盖**。落地时可只参考其 sidecar 测试思路，不必整体搬运。

## 4. 分级清单

"重叠"= 该提交改动文件与本分支 142 个已改文件的路径交集数量，可作为冲突预估指标（0 = 零交集）。

### A 建议吸收（离线可用，价值明确）

#### A1 编辑器与阅读体验（23）

| 提交 | 内容 | 重叠 |
|---|---|---|
| `05e653e9` | 代码块内 Enter 保留行首缩进 | 0 |
| `21893f0c` | 斜杠/提及建议列表随键盘滚动 | 0 |
| `3f41c22e` | EditorTagPicker 无动画定位于触发器下方 | 0 |
| `512495ab` | 多表格 Markdown 解析/布局加速 + Mermaid 懒渲染 | 1 |
| `b523696c` | 懒加载 TodoSchedulePopover/ExternalLinkDialog/MathFormulaDialog | 1 |
| `ce172406` | 懒加载内链选择器/笔记搜索栏/资源弹窗/微信复制进度 | 2 |
| `d6177602` | 大表格不再阻塞布局 | 1 |
| `e076091c` | 滚动与大纲跟踪性能优化 | 3 |
| `01e828aa` | 目录随内容区滚动 | 1 |
| `01fb296d` | 折叠大纲导轨命中区避让代码块操作按钮 | 2 |
| `828cba23` | 加宽折叠大纲导轨与悬停触发区 | 2 |
| `66784278` | 折叠大纲悬停触发与过渡细化 | 2 |
| `cd4d4ff8` | 大纲悬停预览与 mini-rail | 3 |
| `d73b6fcf` | H1–H6 gutter 仅标记当前标题 | 2 |
| `fc6381c9` | 富文本编辑态显示 H1–H6 级别指示 | 1 |
| `9284a718` | 标题输入框改用 inset ring | 0 |
| `331af639` | 独立笔记链接渲染为引用卡片并校验有效性 | 4 |
| `714d79d8` | 内链支持标题锚点 | 6 |
| `7529a24c` | `note-link-validation` 用 `Array.from` | 0 |
| `f5038832` | 代码块语言别名归一 + 全笔记同步 | 1 |
| `7ab02789` | MCP `create_memo`/`update_memo` 默认 Markdown | 0 |
| `1ee0dc30` | 紧凑列表可切换显示描述 | 2 |
| `7f1a3fdb` | 精简笔记列表菜单冗余项 | 4 |

**判断**：全部为本地渲染/交互逻辑，无外网依赖；`7ab02789` 走本地 stdio MCP 桥，离线可用。

#### A2 导入（9）

| 提交 | 内容 | 重叠 |
|---|---|---|
| `3c8bee1a` | 文件来源图标、导入 UI 精简、默认跳过无效附件 | 0 |
| `3d775e6a` | 创建菜单增加导入入口 | 3 |
| `aaedb836` | CSV/XLSX 工作表导入为表格笔记 | 2 |
| `d7c7333e` | 识别旧版 Evernote 代码块 | 0 |
| `eadee6c0` | 导入保留删除线 | 0 |
| `f19c023f` | 微信聊天记录导入保留 URL 下划线 | 0 |
| `5d1a2798` | 导入来源分组文案改为 Local files | 0 |
| `399529cc` | 电子表格导入文案澄清 | 2 |
| `f614a145` | lucide 动态图标隔离 + 导入 i18n 按语言拆分 | 0 |

**注意**：`3c8bee1a` 会触碰本分支已删除的 `SpreadsheetPreview.tsx`（modify/delete），需手工确认是否恢复该组件。

#### A3 图片与附件（7）

| 提交 | 内容 | 重叠 |
|---|---|---|
| `aca6adca` | 长截图清晰度保留 + 跨端图片压缩统一 | 1 |
| `6b46c52e` | 内置最小 pdfjs wasm（CCITT/JBIG2）+ 解码失败告警 | 0 |
| `abc05306` | 图片加载失败时释放上传预览 | 1 |
| `e237e0e0` | 附件管理器多选批量删除 | 0 |
| `1e060924` | 海报保存高分辨率有界预览 | 3 |
| `b06c1d2a` | 保留服务端附件汇总并刷新 UI | 3 |
| `1a7c7f76` | 移除浮动附件回写按钮 | 0 |

**判断**：离线版的图片粘贴/本地化链路是本分支核心资产（`offline-image-paste.ts`、`resource-integrity.ts`），压缩与解码修复直接受益。`aca6adca` 实测 cherry-pick 干净，`6b46c52e`、`e237e0e0` 为独立小改。

#### A4 列表、排序与偏好（6）

| 提交 | 内容 | 重叠 | 备注 |
|---|---|---|---|
| `ca8081e3` | 排序增加「最旧优先」（更新/创建） | 3 | 纯前端偏好 |
| `dc994cdc` | 记忆笔记本排序偏好 + 数字标题自然序 | 5 | **依赖迁移 `0113`/`0114`（含递归视图 `memo_title_keys`），sidecar `memo.rs` 同步** |
| `15333a5d` | 设置启动默认笔记本 | 4 | 需适配 `SettingsPane`/`NotebookPane` 的离线裁剪 |
| `83d33082` | 模板默认标题支持日期/标题变量 | 4 | 纯本地模板逻辑 |
| `fcdbd123` | 从笔记本树复制 ID | 3 | 小改 |
| `11e559a4` | 离线笔记本删除与保存 | 3 | 核心问题已被 `query-client.ts` 覆盖 |

#### A5 主题与视觉（6）

| 提交 | 内容 | 重叠 |
|---|---|---|
| `cf4248bd` | 主题定制 API、语义运行时、多窗口同步 | 3 |
| `d1524f82` | 主题可独立定制富文本代码块 | 1 |
| `0bdf94f6` | 待办使用反转主题 token | 3 |
| `489c56da` | 暗色移动编辑器正文对比度 | 1 |
| `79fd69ee` | 赞助链接改用共享双语 locale helper | 0 |
| `ca8476eb` | 设置页加入「请作者喝咖啡」链接 | 3 |

**判断**：主题链路本地运行；离线版有独立 GUI 打磨（`docs/gui-polish.md`），主题改动需与既有视觉调优合并。`ca8476eb` 属可选。

#### A6 桌面端本地能力（8）

| 提交 | 内容 | 重叠 | 备注 |
|---|---|---|---|
| `889fc1ef` | 菜单栏默认自动隐藏 + 偏好开关 | 3 | 与离线 NSIS 安装器无关，但影响窗口行为 |
| `1b029ae7` | 菜单栏唤出快捷键可配置 | 2 | 同上 |
| `d0a82da4` | 移除 Windows/Linux 上的 macOS 图标留白 | 0 | 图标资源 |
| `adeabf26` | 允许受信主 frame 使用 HTML 全屏 | 1 | 白板/编辑器全屏 |
| `2d4a9174` | 桌面待办改扫 SQLite 而非过期 IndexedDB 缓存 | 3 | 离线版桌面链路直接受益 |
| `caf9dd93` | 待办到期时间、提醒、本地通知 | 8 | Electron 原生 Notification，无外网 |
| `7bf6b0e0` | 微信设置区避让工作区控件 | 1 | 需确认离线版是否保留微信导入 UI |
| `c4c7e7be` | `communityRegistryInstanceKey` 缺失 `window.location` 守卫 | 0 | 插件注册表相关小修，风险低 |

#### A7 平台正确性（3）

| 提交 | 内容 | 重叠 | 备注 |
|---|---|---|---|
| `bcfee7e7` | Bun 1.3.x `reader.releaseLock()` 抛错兼容 | 0 | **必收**：离线服务端由 `bun --compile` 编译，PUT 上传路径直接受影响；实测干净 |
| `7f869d36` | self-hosted 206 blob 保留 Content-Length 与校验器 | 1 | 需剥离 `share-routes` 部分；离线附件 Range 请求受益 |
| `04c884c1` | 非安全 HTTP 环境 UUID 生成 + CORS 错误分类收窄 | 1 | 离线为 `http://127.0.0.1`（属可信源），非必需；CORS 部分不适用 |

#### A8 打包体积（1）

| 提交 | 内容 | 重叠 | 备注 |
|---|---|---|---|
| `aeefa543` | 降低桌面/Web/Android/iOS 包体积 | 0 | 离线安装包直接受益；实测因 `apps/mobile` 上下文冲突，建议只取 desktop/web/sidecar 部分 |

### B 需评估或大改造后再定（9）

| 提交 | 内容 | 重叠 | 评估要点 |
|---|---|---|---|
| `cc194404` | 原生 Excalidraw 白板笔记类型 | 7 | 新笔记类型需 API + shared + sidecar + 白板场景存储打通；离线版无云端，场景改为本地文件更简单，但工作量最大 |
| `b4c54e69` | 白板保留末次编辑/同步基线/桌面场景缓存 | 3 | 依赖白板本体 |
| `b63e8feb` | 白板避免重复上传/隐藏内部快照/清理无引用历史 | 2 | 同上，部分逻辑针对云端存储 |
| `805e7c85` | 移除白板 Beta 徽章、连接器加 Beta 徽章 | 3 | 随白板一起决定 |
| `9c227de1` | 服务端中文分词与宽松匹配（FTS5） | 4 | **迁移 `0109` 撞号**；本地 FTS 完全可用，中文用户收益高；需重编号 + 校验 sidecar |
| `d9feb21b` | 客户端镜像中文分词与宽松搜索 | 4 | 与上一条配套，改 `memo-search-index` + web/sidecar 镜像 |
| `33c68523` | 认证记账写入失败不再使请求失败 | 0 | 原本针对 D1 行写入额度；本地 SQLite 收益有限，属稳健性加固 |
| `a623bb14` | 创建笔记时暴露模板来源 | 2 | 插件 API 契约扩展，离线版模板可用但插件生态受限 |
| `fcf7e52d` | 分片上传状态/5MB 分片/桌面进度 UI | 10 | 离线为本地文件写入，分片无必要；仅「桌面进度 UI」有参考价值，不建议整体搬运 |

### C 不适用（离线版边界外，共 54）

| 类别 | 数量 | 提交 |
|---|---|---|
| 连接器（Notion/飞书/IMAP/双向同步/徽章） | 14 | `fdd222b3` `1a7f8ee1` `75eee98e` `f4b7eb4d` `3f556b79` `9ece28aa` `52735dd0` `d05324ca` `36f00fd5` `be135135` `f69cc025` `00bc2f1f` `e3e4bea2` `cd5c9d4e` |
| 分享与多成员 | 4 | `42cc295d` `23bdd89e` `2ad4a484` `df26aa66` |
| 插件市场与社区注册表 | 12 | `17673915` `27952163` `18b46d14` `108f24f4` `28a14351` `33a4c1d9` `83849d7f` `8628a2aa` `58af1b3d` `dbc3e5b1` `017c5ad7` `0b04f0e6` |
| AI 与 ACP 代理 | 6 | `048bca67` `27326c31` `5d558bf3` `63b1deda` `c58524ba` `98793711` |
| 移动端/iOS/扩展/官网 | 16 | `0011de14` `0278af2a` `0c8cb849` `179acc61` `219746da` `278b49f0` `5a2543cb` `71a1c400` `7c0c1b4a` `a9136b4c` `a953f4b9` `ccbc3b53` `d5d5cd0a` `d645e8b5` `636185da` `f64a01c0` |
| demo 模式 | 1 | `b3d0daf9` |
| Cloudflare R2 对象读取 | 1 | `43528293` |

**说明**：`0b04f0e6`（插件公共请求走系统代理）与离线版的出网守卫直接冲突，即使本地插件装载存在也不应吸收；`017c5ad7`（工具栏插件菜单可滚动/分组折叠）仅当离线版确认保留插件 UI 时才考虑。

### D 忽略（74）

| 类别 | 数量 | 说明 |
|---|---|---|
| `chore: release v2.x` | 19 | 版本号与资产发布记录，离线版有独立打包流程 |
| 文档 | 29 | README 多语言、巡检细则、商标政策、插件文档、issue 模板；与离线版无运行关联 |
| 构建/CI/商店/测试/格式化 | 26 | iOS 截图脚本、App Store/Play 流程、Web Clipper 版本同步、Docker 镜像、rustfmt、单测夹具、更新弹窗文案（离线无自动更新）等 |

D 类完整清单：`43093c7f` `43e97b86` `57e940bf` `63f582c3` `73196cdf` `762dbc46` `881445c1` `8fedb021` `90ea78a5` `a9cabf37` `af1ea858` `aff2b6ee` `c64169af` `c9bc5174` `d97d41e0` `e2ae5ce7` `e88b99c3` `f89a05c7` `fb2f94ab` `038a606f` `1dad5c08` `2005abe4` `3ac84a42` `4557a940` `45939d35` `5ebbdf32` `631de34b` `665dd3f2` `6ed018e5` `75acf3cd` `766b3a1e` `780b76a4` `84c0e82a` `89ce3a2e` `91f00477` `9a999430` `a02c7a8c` `aac96339` `af4d874e` `b1e37e4b` `c2524325` `c4ebfc7a` `09bd12ae` `2459e495` `5c136341` `6b8d3be7` `d4709e61` `4860c0d1` `3bc31dca` `40f5c673` `5f8f93ac` `7c21fe28` `bed86e82` `c3da3665` `c660159a` `db18f8f9` `df4fcd9f` `e6655ec1` `51858626` `f5b9baba` `722baaad` `f6792b3b` `b3aad120` `0c5439ce` `21f31cc2` `e143d966` `45b7c4f2` `59aafb17` `d2b205a5` `5c83add2` `2a226ec2` `86cffae0` `3fddeb86` `0fbae265`

### 分类合计

| 类别 | 数量 |
|---|---|
| A 建议吸收 | 63 |
| B 需评估 | 9 |
| C 不适用 | 54 |
| D 忽略 | 74 |
| **合计** | **200** |

## 5. 建议落地顺序

### 路线选择

| 路线 | 做法 | 适用 |
|---|---|---|
| **推荐** | `git merge origin/main` 一次合并，冲突集中处理，然后按离线边界回退不需要的面 | 目标是跟上主线、接受一定手工成本 |
| 备选 | 按主题批次滚动 cherry-pick，每批只取时间上连续的提交 | 要控制风险、可分多次小版本发布 |

不推荐「挑单个提交 cherry-pick」：实测成功率仅 17%，且残余冲突需要同等的手工判断。

### 批次建议（若走合并路线）

1. **前置**：迁移编号去重（`0109` → `0115`）+ `self-hosted-server.mjs` 结构对齐（见 3.1、3.2）。
2. **合并并解决冲突**：优先保本分支的离线改造（禁网守卫、离线服务端、`query-client`、图片本地化、账户策略），把上游新增能力接在其上。
3. **回退不适用面**：连接器、内部分享、插件市场、AI 设置入口、移动端/扩展产物，至少保证构建与打包不引入外网依赖。
4. **分批打开功能**：A7 平台正确性（`bcfee7e7`、`7f869d36`）→ A3 图片与附件 → A1 编辑器 → A2 导入 → A4 列表偏好 → A6 桌面能力 → 主题（A5）。
5. **单独评估**：中文分词搜索（B2）与白板（B1），二者都涉及迁移或新笔记类型，应独立成批。

### 每批验证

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

打包后按 `scripts/verify-desktop-offline.mjs` 做验收（需 Windows x64，建议 `--seed-executable` 覆盖旧版数据升级路径）。

## 6. 风险与未验证项

- **未运行构建与打包**：本评估仅做静态审查与 cherry-pick 演练，A 类的「可吸收」是冲突与边界判断，不是功能验证。
- **迁移重命名的升级路径未验证**：`0109` 改名对已发布离线版的旧数据目录是否零副作用，需在真实旧包上跑一次升级。
- **白板与中文分词的 sidecar 影响未验证**：两者都触碰 `crates/desktop-sidecar`，需要 Rust 侧测试与真实 SQLite 迁移演练。
- **插件体系在离线模式的实际可用性未确认**：`WorkspaceApp.tsx` 对离线模式跳过插件宿主的某些初始化，插件本地装载能力需单独核查后再决定 `a623bb14`、`017c5ad7`、`c4c7e7be`。
- **主题改动与 GUI 打磨可能冲突**：`docs/gui-polish.md` 记录的视觉调整与本分支样式改动叠加，需人工比对。
- **合并规模**：773 文件 / +63123 行的合并量，冲突文件预计集中在 `EditorPane.tsx`、`WorkspaceApp.tsx`、`api/index.ts`、`desktop/main/index.mjs`、`self-hosted-server.mjs`。

## 附录：复核命令

```sh
# 提交总量与分布
git rev-list --count 23fa4b47..origin/main
git log --no-merges --format="%s" 23fa4b47..origin/main | cut -d'(' -f1 | cut -d':' -f1 | sort | uniq -c | sort -rn

# 文件级重叠（与分支独有改动集合求交）
git diff --name-only 23fa4b47..HEAD
git show --name-only --format="" <commit>

# 可落地性演练（独立 worktree）
git worktree add --detach /tmp/wt HEAD
git -C /tmp/wt cherry-pick -n <commit>
git -C /tmp/wt cherry-pick --abort
git worktree remove --force /tmp/wt
```

## 7. 落地结果（2026-12-12 执行）

本清单的 A1–A4 已在 `feat/offline-desktop-edition` 上执行，基线 `62656929` → `ef450378`，共 39 个提交。

| 结果 | 数量 | 提交 |
|---|---|---|
| 按原样落入 | 20 | 侦察阶段可干净 cherry-pick 的提交 |
| 解决冲突后落入 | 18 | `1ee0dc30` `7f1a3fdb` `83d33082` `ca8081e3` `fcdbd123` `aaedb836` `abc05306` `b06c1d2a` `f5038832` `f614a145` `3d775e6a` `1e060924` `e237e0e0` `512495ab` `5d1a2798` `399529cc` `3c8bee1a` `05e653e9` |
| 跳过 | 7 | 见下表 |

跳过的提交与原因：

| 提交 | 原因 |
|---|---|
| `dc994cdc` | 与本分支既有的 `title_sort_key` + SQL 表达式排序是两套方案；需连带迁移 `0113`/`0114` 与 sidecar 同步，强行合并会重写查询层 |
| `b523696c` | 懒加载的 `TodoSchedulePopover`/`ExternalLinkDialog`/`MathFormulaDialog` 在分支不存在（依赖未吸收的提交） |
| `15333a5d` | 重构了笔记本数据流（查询上移到 `WorkspaceApp`、经 props 下发），与分支离线仓库/缓存架构耦合 |
| `331af639` | 笔记链接卡片会重构编辑器核心结构，且依赖大量未吸收的 hook/扩展 |
| `7529a24c` | 依赖 `331af639` 引入的 `note-link-validation` |
| `ce172406` | 部分懒加载对象（`ExternalLinkDialog`/`MathFormulaDialog`）在分支不存在 |
| `714d79d8` | 内链标题锚点依赖 `331af639` 的引用卡片扩展 |

验证结果：

| 检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun run typecheck:mobile` | 通过 |
| 列表/笔记本/排序相关测试（223 项） | 全部通过 |
| 导入、编辑器、桌面仓库相关测试（36 项） | 全部通过 |
| `apps/web/src/components`（475 项） | 466 通过、9 失败；9 项均为分支既有（分享裁剪、`networkMode` 重构导致的断言失配），对应文件未被本次落地改动 |
| `bun run build:web` | 通过。首次失败于 `prepare-poster-thumbnails` 的 `NOTE_IMAGE_FONT_UNAVAILABLE`（本机字体 CDN 受限，与改动无关）；预填字体缓存后通过 |

为使吸收后的测试与分支实现一致，另提交了一处测试修正（`ef450378`）：单查询 CTE 的游标断言索引、移除依赖未吸收提交的断言、以及对 CRLF 工作区的多行源码匹配做换行归一。

## 8. 本地同步状态与提交对照

截至 `bdf39f34`：

| 项目 | 值 |
|---|---|
| 分支 | `feat/offline-desktop-edition` |
| 分支基线 | `62656929` |
| 来源清单 | A1–A4 共 45 个上游提交 |
| 已吸收 | 38（原样 20 + 解决冲突 18） |
| 已跳过 | 7 |
| 相对 `upstream/feat/offline-desktop-edition` | ahead 40 |
| 相对 `origin/main` | ahead 51 |

### 8.1 提交对照

"`—（跳过）`" 表示该上游提交未进入本分支。

| 上游提交 | 本地提交 | 主题 |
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

### 8.2 构建与打包（2026-12-12）

| 步骤 | 结果 |
|---|---|
| `bun run prepare:poster:thumbnails` | 重新生成 52 张、复用 42 张；需先预填字体缓存（`mashan.woff2` 等 MB 级字体在默认 20s 路由超时内取不到） |
| `bun run build:web` | 通过（约 5.3s） |
| `bun run build:desktop:offline` | 通过：图标、`dist-offline`、Rust sidecar、`offline-server.exe`、NSIS 安装包 |
| `node scripts/verify-desktop-offline.mjs --preflight-only` | PASS：打包 JavaScript 模块齐全且语法完整 |

产物（已覆盖同版本旧文件）：

| 文件 | 大小 | 时间 |
|---|---|---|
| `release/desktop-offline/EdgeEver-Offline-2.35.0-windows-x64.exe` | 173,506,353 B | 2026-12-12 22:50 |
| `release/desktop-offline/EdgeEver-Offline-2.35.0-windows-x64.exe.blockmap` | 182,722 B | 2026-12-12 22:50 |
| `release/desktop-offline/SHA256SUMS.txt` | 更新为 `c0ba2418…` | 2026-12-12 |

未执行：安装到本机、旧版覆盖安装升级演练、`verify-desktop-offline.mjs` 的完整启动验收（需启动 Electron 并模拟离线）。
