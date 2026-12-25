# 把 Markdown 保存进 Wiki

本文是**外部应用**（脚本、CLI 工具、同步守护进程、AI Agent、其他笔记软件）把 Markdown 文件长期存放在 EdgeEver **Wiki** 下的接入规范。内容包括数据模型、命名标准、HTTP 契约、参考实现和验收清单。

> 💡 **范围说明**：本文只讲**程序化写入**。通过 **设置 → 备份与导入 → 从其他应用导入** 上传导出压缩包走的是另一条链路，见 [第三方笔记导入指南](note-migration-guide.md)。

---

## 1. 前置条件

| 条件 | 说明 |
| --- | --- |
| 服务端版本 | 必须包含迁移 `0110_notebook_section.sql`（Wiki 板块支持）。旧实例会忽略 `section`，见 [§8](#8-限制与兼容性)。 |
| 认证 | 用户会话令牌（`POST /api/v1/auth/login`），或在 **设置 → API 令牌** 创建的 API 令牌。 |
| 权限范围 | `write:notebooks`、`write:memos`、`read:memos`、`read:notebooks`、`read:resources`。 |
| 网络 | 实例可通过 HTTP(S) 访问。桌面离线实例也会在本地回环端口暴露同一套 API。 |

为发布任务创建专用令牌（需要用户会话，不能用令牌再签发令牌）：

```bash
curl -sS -X POST "$BASE/api/v1/api-tokens" \
  -H "Authorization: Bearer $SESSION" -H "Content-Type: application/json" \
  -d '{"name":"wiki-publisher","scopes":["read:notebooks","write:notebooks","read:memos","write:memos","read:resources"]}'
# => { "token": "eev_<64 位十六进制>", "apiToken": { ... } }
```

令牌明文只返回一次，请按密钥保管。

---

## 2. 数据模型：Wiki 到底是什么

Wiki 不是一张独立的表，而是**一个 `section = 'wiki'` 的根笔记本**，其下是普通的笔记本子树：

```text
Wiki 根（notebook，section = "wiki"，parentId = null）
├── 章节（notebook，section = "wiki"，parentId = <根>）
│   └── 笔记（memo）              ← 一篇 Markdown 文档
└── 另一个章节
    └── 笔记（memo）
```

由此得到整篇规范的依据：

- **章节 = 笔记本，文档 = 笔记。** 发布一个文件就是在目标笔记本里创建一条 memo。
- **section 会继承。** 带 `parentId` 创建的笔记本一律继承父节点的 `section`，所以只有 Wiki 根需要显式传 `section`。用 `PATCH /api/v1/notebooks/:id` 换 `parentId` 跨板块移动时，整棵子树一起移动。
- Wiki 自动拥有全部笔记本能力：搜索、标签、分享、导出、备份、离线与桌面端同步。

---

## 3. 目录到结构的映射（标准）

把本地目录结构当作契约：

| 本地 | 服务端 |
| --- | --- |
| `--wiki "团队知识库"` | 名为 `团队知识库` 的根笔记本，`section = "wiki"`，`parentId = null` |
| `--path "手册/网络"` | 根下的两级章节：`手册` → `网络` |
| `docs/setup/dns.md` | 最内层章节里的一篇笔记，`externalId = "setup/dns.md"` |
| `docs/setup/img/flow.png` | 上传后挂在 `dns.md` 上的资源，正文引用 `/api/v1/resources/<id>/blob` |

规则：

1. **一个 `--dir`（或一次 API 的 `notebookId`）只对应一个笔记本。** 要发布多个章节，就按章节各跑一次。
2. `--mirror-dirs` 会递归收集子目录里的 `*.md` / `*.markdown`，但**仍然全部导入同一个笔记本**；子目录名只保留在 `externalId` 里。需要"每个目录一个章节"时必须一目录调用一次。
3. 以 `.` 开头的隐藏项会被跳过。
4. 文件按确定性顺序处理（按本地化名称排序），重复运行时批次组成一致。

---

## 4. Markdown 约定（标准）

### 4.1 标题

按以下顺序取第一个命中的值：

1. front matter 的 `title:`
2. 正文里第一个 ATX 一级标题（`# ...`）
3. 去掉扩展名的文件名

标题会被截断到 **160 字符**（服务端上限）。当标题来自 H1 或 front matter 时，正文里的这一行 H1 会被删除，避免笔记渲染出重复标题；需要保留就加 `--keep-h1`。

### 4.2 front matter

只映射以下键，其余一律忽略：

| 键 | 映射到 | 说明 |
| --- | --- | --- |
| `title` | 笔记标题 | ≤ 160 字符 |
| `tags` | 笔记标签 | YAML 数组或逗号分隔字符串，≤ 100 个 |
| `createdAt` | `created_at` | ISO 8601 |
| `updatedAt` | `updated_at` / 导入的 `source_updated_at` | ISO 8601 |
| `date` | `createdAt` 的备选 | ISO 8601 |

参考实现**不会**把 front matter 留在正文里，而是把上面的值写进真实 API 字段。（桌面端界面导入的路径会把 front matter 保留为笔记属性，那是另一条代码链路。）

### 4.3 图片

- 用**相对于 Markdown 文件**的路径引用：`![说明](./img/flow.png)`。绝对地址（`http:`、`https:`、`data:`）和锚点原样保留。
- 支持扩展名：`.png .jpg .jpeg .gif .webp .svg .bmp .avif`。
- 单文件 **≤ 100 MiB** 走 `POST /api/v1/memos/:id/resources`；更大的文件必须走分片上传（`POST /api/v1/memos/:id/resource-uploads` + 分片 + `/api/v1/resource-uploads/:id/complete`）。
- **alt 文本就是复用键。** 重复运行时，发布器会在笔记已有的资源图片里找 alt 相同的图片，比较资源字节数与本地文件，一致就复用原 URL。请写有意义的 alt，避免 `![](img.png)` 这类通篇重复的写法。
- 资源必须挂在某篇笔记上，因此顺序永远是：*先导入正文 → 再上传图片 → 再回写正文*（见 [§5.4](#54-两阶段回写流程)）。

### 4.4 链接

| 目标 | Markdown 写法 |
| --- | --- |
| 指向另一篇笔记 | `[文本](#memo=<memoId>)` |
| 指向已上传的文件 | `[文本](/api/v1/resources/<resourceId>/blob)` |
| 外部链接 | 普通 `[文本](https://…)` |

本地文件的 `/api/v1/resources/...` 地址不要手写，交给上传步骤生成。指向另一个本地 `.md` 的相对链接会被原样存储且无法解析，需要在目标笔记存在后改写成 `#memo=`。

### 4.5 支持的 Markdown 方言

CommonMark 加：

- GFM 表格、任务列表、删除线
- 带语言标注的围栏代码块（` ```sql `）和语法高亮
- 数学公式：`$行内$` 与 `$$块级$$`（KaTeX）
- YAML front matter
- 连续的多张图片在渲染时合并为图集
- 连续 3 行以上空行保留为空段落

### 4.6 不要手写的内容

- `<!-- edgeever-table-v1:… -->` 结构化表格标记由结构化表格功能生成，手写无法正确往返。
- `EDGEVERRESOURCEID` 这类占位符属于单图建笔记接口（`POST /api/v1/memos/with-image`），不适用于批量导入。

### 4.7 编码

UTF-8，带不带 BOM 均可（发布器会去 BOM）。`LF` 和 `CRLF` 都接受，发送前统一成 `\n`。

---

## 5. HTTP 契约

所有接口都在 `/api/v1` 下，且都需要 `Authorization: Bearer <会话令牌或 API 令牌>`。

### 5.1 认证

```bash
curl -sS -X POST "$BASE/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"owner","password":"<密码>","deviceId":"wiki-publisher-v1","locale":"zh-CN"}'
# => { "sessionToken": "...", "user": { ... } }
```

`deviceId` 必须**至少 16 个字符**，更短会直接校验失败。无人值守任务优先用 API 令牌：会话会过期，令牌不会（除非显式设置 `expiresAt`）。

### 5.2 笔记身份（幂等键）

服务端为每篇笔记记录导入来源：`third-party-<format>-<importId>` 加条目的 `externalId`。

- **`importId`** 标识一次发布任务。请用可复现的方式派生（参考实现对 `wiki + path + dir` 取哈希），这样重试命中同一来源，不会重复建笔记。
- **`externalId`** 标识该任务里的一篇文档（文件相对路径，≤ 512 字符）。

同一对 `(importId, externalId)` 再次提交会返回 `status: "skipped"`、`reason: "already_imported"`，并**带回已有笔记**——发布器正是靠这个把图片挂到已导入的笔记上。

请保持相对路径稳定：改名会改掉 `externalId`，从而**新建**一篇笔记，旧笔记留在原处。

### 5.3 接口一览

| 用途 | 请求 | 关键返回 |
| --- | --- | --- |
| 能力探测 | `GET /api/v1/imports/capabilities` | `{ protocolVersion: 1, maxBatchSize: 25, formats: [...], importContext, accountId }` |
| 列出笔记本 | `GET /api/v1/notebooks` | `{ notebooks: [{ id, name, parentId, section, … }] }` |
| 创建笔记本 | `POST /api/v1/notebooks` `{ name, parentId, section }` | `{ notebook: { id, name, parentId, section } }` |
| 移动/改名 | `PATCH /api/v1/notebooks/:id` `{ name?, parentId? }` | `{ notebook }` |
| 导入 Markdown | `POST /api/v1/imports/memos` | 逐条结果 |
| 上传图片 | `POST /api/v1/memos/:id/resources`（multipart `file`） | `{ resource: { id, … } }` |
| 资源元数据 | `GET /api/v1/resources/:id/metadata` | `{ byteSize, updatedAt }` |
| 资源字节 | `GET /api/v1/resources/:id/blob` | 二进制，`Content-Type` 为 MIME |
| 读取笔记 | `GET /api/v1/memos/:id` | `{ memo: { id, title, contentMarkdown, revision, contentHash, tags } }` |
| 打开编辑会话 | `POST /api/v1/memos/:id/edit-sessions` | `{ editSession: { id } }` |
| 保存正文 | `PATCH /api/v1/memos/:id` | `{ memo }` |

需要记住的限制：笔记本 `name` 1–80 字符；`section ∈ {notebook, wiki}`；导入每批 1–25 条；标题 ≤ 160；标签 ≤ 100；`externalId` ≤ 512。

#### 导入请求体

```jsonc
{
  "importId": "3f7c1f5e-9b1f-4b3e-8b0a-6f2f0a9d4c11", // 每次任务稳定的 UUID
  "format": "markdown",
  "notebookId": "nb_...",
  "dryRun": false,
  "items": [
    {
      "externalId": "setup/dns.md",
      "title": "DNS 配置",
      "contentMarkdown": "# DNS 配置\n\n...",
      "tags": ["network"],
      "createdAt": "2024-05-01T09:00:00.000Z",
      "updatedAt": "2024-06-01T09:00:00.000Z"
    }
  ]
}
```

逐条结果与批次**顺序一一对应**：

| `status` | 含义 |
| --- | --- |
| `created` | 新建成功，`memo` 为新笔记 |
| `skipped` | 已导入过；`reason: "already_imported"`（受限令牌为 `notebook_access_denied`），`memo` 为已有笔记 |
| `would_create` | `dryRun: true`，未写入 |
| `failed` | `error` 说明原因，同批其余条目继续处理 |

可选防护：把 `/imports/capabilities` 返回的 `importContext` 原样放进 `x-edgeever-import-context` 请求头。任务中途换了账号或工作区时，服务端返回 `409 import_identity_changed`，而不是写进错误的工作区。

#### 图片上传后保存正文

正文变动时，`PATCH /api/v1/memos/:id` 必须带上完整的三元乐观锁：

```jsonc
{
  "expectedRevision": 1,
  "expectedContentHash": "…",   // 读取时拿到的 memo.contentHash
  "editSessionId": "es_…",      // 来自 POST /edit-sessions
  "contentMarkdown": "…"
}
```

| 失败情形 | 状态码 | 错误码 |
| --- | --- | --- |
| 缺少 `editSessionId` / `expectedContentHash` / `expectedRevision` | 428 | `edit_session_required` |
| `expectedContentHash` 不再匹配 | 409 | `content_conflict` |
| `expectedRevision` 不再匹配 | 409 | `revision_conflict` |

遇到冲突：重新读取笔记，用新值重试一次。绝不要拿旧的锁值反复重试。

### 5.4 两阶段回写流程

```text
每一批不超过 25 篇：
  POST /imports/memos {importId, notebookId, dryRun, items}
  ├─ created | skipped  → memo
  └─ 对该文档里的每张本地图片：
        可复用？GET /resources/<id>/metadata 比较 byteSize
        否则  POST /memos/<memoId>/resources（multipart）
     若改写后的正文 != memo.contentMarkdown：
        POST /memos/<memoId>/edit-sessions
        PATCH /memos/<memoId> {expectedRevision, expectedContentHash, editSessionId, contentMarkdown}
```

为什么是这个形状：资源必须归属某篇笔记，所以笔记必须先存在；而改写正文是一次正常的用户可见编辑，因此要经过编辑器同一套编辑会话锁。

### 5.5 错误码

| 错误码 | 状态码 | 常见原因 |
| --- | --- | --- |
| `unauthorized` | 401 | 缺少/过期令牌，密码错误 |
| `forbidden` / `notebook_access_denied` | 403 | 令牌白名单不包含目标笔记本 |
| `not_found` | 404 | 笔记本、笔记或资源不存在 |
| `invalid_import_items` | 400 | 空批次、超过 25 条、条目格式错误 |
| `import_identity_changed` | 409 | `x-edgeever-import-context` 不再匹配 |
| `edit_session_required` | 428 | 更新正文时缺少乐观锁三元组 |
| `content_conflict` / `revision_conflict` | 409 | 读取后笔记被改动 |
| `multipart_upload_required` | 413 | 简单上传接口收到大于 100 MiB 的文件 |

---

## 6. 参考实现

`scripts/publish-wiki-markdown.mjs` 是一个零依赖发布器（仅用 Node/Bun 内置模块 + `fetch`），实现了上面全部约定。既可以整体复制进外部应用，也可以直接调用。

```bash
bun scripts/publish-wiki-markdown.mjs \
  --base-url http://127.0.0.1:8787 \
  --token "$EDGE_EVER_TOKEN" \
  --wiki "团队知识库" --path "手册/网络" --dir ./docs --mirror-dirs
```

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `--base-url` | `http://127.0.0.1:8787` | 实例地址 |
| `--token` | — | API 令牌（推荐） |
| `--username` / `--password` | — | 未提供令牌时用会话登录 |
| `--wiki` | `团队知识库` | 根笔记本名称（`section = "wiki"`） |
| `--path` | — | 根下的章节路径，以 `/` 分隔 |
| `--dir` | `.` | 存放 Markdown 的目录 |
| `--mirror-dirs` | 关闭 | 递归子目录 |
| `--import-id` | 自动派生 | 由 `wiki + path + dir` 生成的稳定 UUID |
| `--dry-run` | 关闭 | 只报告不写入 |
| `--keep-h1` | 关闭 | 即使 H1 已成为标题也保留该行 |

一次运行依次做：确保 Wiki 根（并校验新建笔记本的 `section === "wiki"`）→ 逐级确保章节 → 每 25 篇批量导入 → 上传/改写图片 → 正文有变化才 PATCH → 打印 JSON 摘要：

```jsonc
{
  "notebookId": "nb_…",
  "total": 48, "created": 48, "skipped": 0, "updated": 0, "failed": 0,
  "results": [{ "file": "01-开篇.md", "status": "created", "memoId": "memo_…", "revision": 1 }],
  "importId": "…"
}
```

任一条失败时退出码为 `1`，便于 cron / CI 判定。

### 6.1 幂等

三层各自独立地保证重复运行"安静"：

1. `importId + externalId` → 导入接口返回 `skipped` 并带回已有笔记。
2. 笔记里已有 alt 相同、字节数也相同的图片时直接复用，不重复上传。
3. 只有解析后的 Markdown 与 `memo.contentMarkdown` 不同才 PATCH；否则保持 `skipped`，`revision` 不动。

因此：内容没变的重复运行每条都是 `skipped`，所有 `revision` 不变；改过的文件报 `updated` 且只增加一个 revision；**大小与 alt 都相同但内容被替换的图片不会被发现**（已记录在 [§8](#8-限制与兼容性)）。

### 6.2 失败处理

- 单条失败写进 `results[]` 的 `status: "failed"` 与错误信息，同批继续。
- 整请求失败（认证、未知笔记本、schema）会向 stderr 打印原因并以退出码 `1` 结束；修正输入后重跑，已发布的笔记会被跳过。
- 若新建的根笔记本回来时 `section` 不是期望值，立即中止，而不是把文件倒进普通笔记本树。

---

## 7. 验收清单

接入新环境前逐条验证：

| # | 检查项 | 期望结果 |
| --- | --- | --- |
| 1 | 发布到全新 Wiki | 根笔记本 `section = "wiki"`、`parentId = null` |
| 2 | 章节 | 每个章节笔记本都继承 `section = "wiki"` |
| 3 | 数量与标题 | 一个文件一篇笔记；标题取 front matter > H1 > 文件名 |
| 4 | 正文 | 标题来自 H1 时该行被删除（除非 `--keep-h1`） |
| 5 | 表格与代码 | GFM 表格、带语言标注的代码块往返后保持不变 |
| 6 | 图片 | 正文为 `![alt](/api/v1/resources/<id>/blob)`，`GET …/blob` 返回 `200` 且字节与原文件一致 |
| 7 | 标签 | front matter 的 `tags` 出现在笔记上 |
| 8 | 重复运行 | 全部 `skipped`，revision 不变 |
| 9 | 修改文件 | 恰好一条 `updated`，产生新 revision，其余仍 `skipped` |
| 10 | `--dry-run` | 返回 `would_create` / `skipped`，不写入任何数据 |
| 11 | 清理性 | 同一任务多次运行后不产生重复笔记本 |

参考实现已在隔离实例上做过端到端验证：数据目录为空、首次启动由服务端自动应用 `0001`–`0110` 全部迁移。18/18 项检查通过，覆盖第 1–10 条，并额外验证了第二次运行通过 `GET /api/v1/resources/<id>/metadata` 复用图片。

---

## 8. 限制与兼容性

- **旧版实例。** 缺少迁移 `0110_notebook_section.sql` 时，笔记本 schema 里没有 `section`。参考发布会检测到（新建笔记本不返回 `section = "wiki"`）并中止，而不会把文件写进普通笔记本树。
- **不做远端删除或移动。** 发布器只创建和更新：删除本地文件不会删远端笔记，改名会多出一篇笔记，除非保持 `externalId` 不变。
- **覆盖而非合并。** 更新通过编辑会话锁整体覆盖正文。
- **图片变更检测**只看 alt 文本与字节数，同尺寸替换不会被重新上传。
- **`--mirror-dirs` 是扁平的。** 子目录名只存在于 `externalId` 中；需要"每个目录一个章节"就一目录调一次。
- **简单上传上限 100 MiB。** 更大的资源要走分片上传接口，参考脚本未实现。

---

## 9. 相关文档

- [第三方笔记导入指南](note-migration-guide.md) —— 一键导入 Evernote / Obsidian / Joplin / Notion / SiYuan / flomo 导出包。
- [第三方导入设计](third-party-import-plan.zh-CN.md) —— 导入流水线与去重的内部实现。
- [最佳实践](best-practices.zh-CN.md) —— 工作区、采集与发布流程。
