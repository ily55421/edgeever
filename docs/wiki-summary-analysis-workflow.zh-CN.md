# Wiki 目录总结分析流程

本文记录把指定 Wiki 目录下的全部内容整理成一份离线 HTML 总结，并把这份总结同时显示在左侧“总结分析”根节点和原 Wiki 目录下的可复用流程。流程已在《MySQL实战45讲》与《软件测试52讲》课程上完整执行并验收；其他课程复用前替换课程配置（目录、动态读取的基线、模板数据、文件名与验收期望值）即可，不要照搬历史课程的数字或资源 ID。构建与发布优先使用可复用的脚本链，避免为每个课程重写一次性驱动。

## 1. 目标与最终形态

```text
指定 Wiki 根目录（notebook，section = "wiki"）
├── 章节目录（notebook，section 继承为 "wiki"）
│   ├── 原始笔记 1
│   ├── 原始笔记 2
│   └── ...
└── 总结笔记（memo，仍在原 Wiki 根目录）
    ├── 可读 Markdown 摘要
    ├── HTML 附件：/api/v1/resources/<id>/blob
    └── 标签 summary-analysis

左侧“总结分析”根节点
└── 通过标签 summary-analysis 聚合显示同一篇总结笔记
```

关键点是**同一篇笔记出现在两个位置，而不是复制两份**：

| 展示位置 | 实现方式 |
| --- | --- |
| 原 Wiki 目录 | 总结笔记的 `notebookId` 指向目标 Wiki 根目录，和原来的课程笔记并列 |
| 左侧“总结分析”根节点 | `SummaryAnalysisSection.tsx` 按固定标签 `summary-analysis` 查询笔记，不读取某个物理目录 |
| 原课程笔记 | 不移动、不复制、不改写；它们继续留在原来的章节目录中 |

因此创建总结后，需要给总结笔记关联 `summary-analysis` 标签。在编辑器中也可以用笔记“更多”菜单的“关联到总结分析”开关完成同一件事；脚本发布时直接在创建或更新参数里携带标签即可。

## 2. 前置条件

| 条件 | 要求 |
| --- | --- |
| 运行实例 | EdgeEver 本地或离线实例已启动，`/api/health` 返回 `ok: true`，并已包含迁移 `0110_notebook_section.sql` 的 Wiki 能力 |
| 目标目录 | 已在 Wiki 中存在，根目录或目标节点 `section = "wiki"`；能确认根目录和任意子章节 ID |
| 认证 | 通过 `POST /api/v1/auth/login` 登录 `owner`，或使用具备读取笔记、创建笔记、上传资源和更新笔记权限的 API 令牌 |
| 原文与清单 | 可读取目标 Wiki 的实际正文；如有本地准备目录，manifest 中每篇原始路径必须真实存在 |
| 工具 | 项目依赖中的 Node、Bun、Playwright 和当前项目的 `apps/web` 构建环境；浏览器优先使用项目已有 Playwright，不自动下载额外浏览器 |
| 文件位置 | 正式 HTML 保存在用户指定的课程目录；辅助脚本、验收报告和截图保存在会话 scratch 或项目 `Temp/` |

不要把登录密码和会话令牌写进报告、日志或仓库文件。

### 2.1 本机离线实例的账号与密码文件

Windows 上的 EdgeEver Offline 桌面版没有固定的默认密码，账号和密码保存在当前用户数据目录，不写入仓库：

| 文件 | 位置 | 用途 |
| --- | --- | --- |
| `offline-instance.json` | `%APPDATA%\EdgeEver Offline\local-server\offline-instance.json` | 当前实例的 `port` 与 `password`（64 位十六进制） |
| `edgeever-secrets.json` | `%APPDATA%\EdgeEver Offline\local-server\edgeever-secrets.json` | 持久化的 `authPassword`，与前者中的登录密码一致 |

- 登录用户名为 `owner`，密码取 `offline-instance.json` 的 `password` 字段；端口也以该文件的 `port` 为准，不要猜测端口。
- 密码只在 `offline-instance.json` 不存在时生成一次，之后重启复用；删除该文件或重建用户数据目录才会更换。
- 只读示例（不要把密码写入脚本或仓库）：

```powershell
$cfg = Get-Content (Join-Path $env:APPDATA 'EdgeEver Offline\local-server\offline-instance.json') -Raw | ConvertFrom-Json
# 使用 $cfg.port 与 $cfg.password 调用 http://127.0.0.1:$($cfg.port)/api/v1/auth/login
```

## 3. 确认目标 Wiki 目录与范围

1. 读取 `GET /api/v1/notebooks`，按名称或已知 ID 定位目标 Wiki 根目录。检查 `section === "wiki"`，记录根 ID；若目标实际是子章节，记录实际目标 `notebookId`。
2. 用 `GET /api/v1/memos` 列出目标范围的所有笔记。层级 Wiki 必须传 `includeDescendants=1` 并循环读取 `nextCursor`，直到没有下一页；对 `cursor` 做去重保护，避免异常分页死循环。
3. 同时确认目标节点的子目录结构，记录原目录名、笔记 ID、标题、标签、revision 和正文哈希。不要用树上的文件夹数量替代实际笔记范围。
4. 不要把 `includeDescendants` 写成字符串 `"true"`；当前客户端参数会转换成查询值 `1`。
5. 排除或单独标记总结笔记自身，避免重复计算。其余原文保留原 ID、原目录、原标签和原正文。

推荐检查逻辑：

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
    assert(!seen.has(cursor), "分页游标重复");
    seen.add(cursor);
  }
} while (cursor);
```

## 4. 逐篇读取并建立独立数据

不要只统计卡片或标题，必须逐篇读取完整正文：

1. 对范围内每篇原文调用 `GET /api/v1/memos/:id`，记录完整 Markdown、标题、原目录和资源引用。
2. 如果存在本地准备目录或 manifest，逐篇对照原文件。比较时只允许规范化换行和已映射资源地址，不得删掉段落或改写事实来制造“匹配”。
3. 统计实际覆盖范围：总篇数、编号课程数、补充内容数、原目录分布，以及每篇是否已读取。
4. 为每篇建立独立摘要结构，至少包含：稳定 ID、标题、所在目录、原文路径、一句话结论、核心机制、实践方法、易错点或边界。
5. 区分原文事实、历史版本说明、整理者补充的经验和教学模拟。不要把 HTML 内的交互练习写成真实数据库实验。
6. 来源较多或正文较长时（如超过 30 篇或 300 KB），按章节或主题分组精读；每组建议不超过 8 篇或约 80 KB，避免摘要报告过长被截断。每篇原文可先拆成独立文件，并在 manifest 中记录 ID、章节、标题与字节数。
7. 分组摘要统一写入结构化 JSON 文件（如 `{ group, readSourceIds, notes: [{ id, title, conclusion, mechanism, practice, caveat, keywords }] }`），不要只把大段 JSON 贴在子代理最终报告里；子代理写盘受限或报告被截断时，由主会话接管写入并只补齐缺失的 memo ID，不重跑整组或改写已验收产物。
8. 构建前自动校验：全部来源 ID 集合一致、无重复/缺失/未知，`conclusion`、`mechanism`、`practice`、`caveat`、`keywords` 非空且长度合理；逐个分组统计 manifest 数与 notes 数。
9. 主题筛选使用课程级受控词表（按章节或课次映射），不要让每篇自由生成主题；实测初版 51 个细碎主题导致筛选失去聚合价值，归并为 16 个能力域后才可用。可从原文 `> 作者：… · 日期：YYYY-MM-DD` 提取日期用于版本提示（可选）。

## 5. 生成离线 HTML 总结

1. 先设计跨篇知识结构：知识主线、依赖关系、故障排查入口、核心对比表、版本差异和复习清单；把知识主线、任务入口表、核心对比表、跨篇归纳面板与复习清单保存为结构化配置（如 meta JSON），再补充逐篇摘要，避免只做原文片段拼接。
2. 用模板驱动构建：模板只保留占位符（如 `__DATA_JSON__`），构建脚本合并基线、逐篇摘要和 meta 生成单文件 HTML，并输出 build report（来源数、编号课程数、章节/主题数、字节数、SHA-256、`missing`/`unknown`/`duplicate` 校验）。文本占位内容必须 HTML 转义，内嵌脚本的 JSON 需转义 `<`、U+2028 和 U+2029。
3. 输出一个**单文件 HTML**。CSS、JavaScript 和数据都内嵌，不依赖外部字体、图片、脚本或样式；本地原文路径只作为可选的出处定位，正文必须在 HTML 中完整可读。
4. 建议包含以下交互，并用当前内容实际实现：
   - 关键词搜索，多词组合、无结果提示；
   - 按原目录和按主题的组合筛选；
   - 当前筛选结果全部展开/收起；
   - 章节锚点、来源定位或深链接；
   - 浅色/深色主题切换和打印布局；
   - 如有自测清单，可在本地保存进度。
5. 对长课程保留稳定内容 ID，便于核对来源、生成锚点和测试深链接；主题筛选使用第 4 节定义的受控词表。
6. 可选体验增强：任务入口表的课次做成深链接或筛选链接；卡片展示原文日期与关键词；搜索命中高亮或摘要片段；footer 记录生成/读取时间。
7. 保存为明确的课程文件名，例如：

```text
<课程目录>/<课程名>-总结分析.html
```

本流程的已验证样例：

- 本地文件：`MySQL实战45讲/MySQL实战45讲-总结分析.html`
- 摘要覆盖：48 篇来源（45 篇编号课程 + 3 篇补充内容）
- 单文件约 105 KiB，CSS、JavaScript 和逐篇数据均在文件内
- 软件测试52讲：63 篇来源（52 篇编号课程 + 11 篇开篇/特别放送/测一测/结束语）、13 章节、16 主题；`examples/wiki-testing52/软件测试52讲-总结分析.html` 171,008 字节，SHA-256 `f8fa9b6743cf6eeee69f1a75471c63a9c98be33be2351515274eff157580c11d`

### 5.1 页面样式范本（现行）

新生成的离线总结 HTML 以 [《设计模式之美》离线总结 HTML](../examples/wiki-design-pattern/设计模式之美-总结分析.html) 为视觉与交互样式范本（238,061 字节，SHA-256 `a7f04a4409bb39978cdcd3b4d607b930825fae770395d3b4365e3d451f18c472`）。沿用其单文件页面结构、卡片与表格样式、主题配色、响应式布局、侧栏筛选、搜索、展开收起、深链接、本地复习清单和打印样式；构建新课程时替换标题、正文数据、受控主题、统计与资源标识，不要复用范本课程的文案、数字或验收常量。

## 6. HTML 发布到 Wiki 并关联“总结分析”

### 6.1 先检查是否已有总结笔记

在目标 Wiki 根目录（或其已确认的目标节点）中按精确标题检索总结笔记：

- 已有一篇：复用它，继续检查它是否已有 HTML 附件并更新自己的内容；
- 已有两篇或更多：停止创建，先人工核对重复项；
- 没有：新建一篇总结笔记；
- 不得把总结建到普通笔记本，也不得移动或复制原始课程笔记。

标题必须稳定，建议采用：

```text
<课程名>｜总结分析与实战笔记（HTML）
```

### 6.2 创建笔记与上传 HTML

通过 HTTP API 保存，不要直接改 SQLite 或 blob 文件。资源必须属于一篇笔记，所以顺序是先创建笔记，再上传附件，最后回写附件链接：

1. `POST /api/v1/memos` 在目标 Wiki 根目录创建总结笔记。正文先保存可独立阅读的 Markdown 摘要：课程范围、核心判断、知识主线、版本提醒、来源覆盖；创建时先带来源标签，如 `wiki`、课程标签和 `summary-analysis`。
2. 上传附件：

```javascript
const form = new FormData();
form.set("file", new File([htmlBytes], filename, { type: "text/html" }));
const uploaded = await api(`/api/v1/memos/${memoId}/resources`, {
  method: "POST",
  body: form,
});
const resourceId = uploaded.resource.id;
```

3. 附件链接固定为正文末尾的 canonical 段落：摘要前缀 `BASE` 以 `## 附件` 结尾，最终正文为 `BASE + "\n\n" + 链接行 + "\n"`：

```markdown
## 附件

[打开或下载：MySQL实战45讲-总结分析.html](/api/v1/resources/<resourceId>/blob)
```

解析链接时只取 `contentMarkdown.slice(BASE.length)`，先去掉前导换行（如 `replace(/^\n+/, "")`），再用字面量、首尾锚定的正则匹配；不要拿整篇正文匹配，也不要用运行时拼接转义的 `new RegExp`。实测 `BASE` 与链接之间有两个换行时，未规范化会误报“链接资源不匹配”。

4. 更新笔记正文必须先创建编辑会话并携带乐观锁三元组：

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

5. 更新正文时保留或合并总结标签；如果已有总结没有关联，使用同一编辑会话补上 `tags: [...existingTags, "summary-analysis"]`，且尽量独立于正文修改，避免不必要地提高 revision。
6. 发布脚本要用分阶段状态文件和运行报告：至少区分 `lookup`、`created`、`upload_attempted`、`uploaded`、`linked`、`verified`；完成任何写入后立即写 state 与 run report（即使后续校验失败也保留阶段和错误），支持 `verify-only` 或从中断点恢复。不要把“写入成功但末端校验失败”报告成发布失败而触发重复创建/上传。

### 6.3 “同时位于两个位置”的最终同步方式

同一篇总结笔记应同时满足：

- `notebookId` 是原 Wiki 根目录或目标节点 ID；
- `tags` 包含固定标签 `summary-analysis`；
- Markdown 中包含指向已上传 HTML 资源的链接；
- HTML 附件字节与本地文件一致。

前一项让它仍显示在原 Wiki 目录；后一项让它被左侧“总结分析”入口的标签查询返回。不要为了第二个位置另建副本。

编辑器中“关联到总结分析”菜单使用同一标签逻辑；用脚本发布时直接给 `tags` 传入该值即可。取消关联时只移除 `summary-analysis` 标签，不移动总结笔记、不删除附件，也不改动原课程目录。

## 7. 幂等复跑与冲突处理

发布脚本应为“重复运行”和部分失败设计复跑路径：

1. **创建前**按目标目录和精确标题查已有总结；存在一篇就复用，存在多篇就停止。
2. **正文已含资源链接且附件存在**：复用该资源，不重复上传。
3. **上传接口超时或响应丢失**：先重新读取笔记和资源信息，确认是否已落地；不要盲目重复上传。
4. **已有正文与脚本生成内容不同**：不覆盖人工修改；先报告差异，要求人工确认后再更新。
5. **已有正文与本脚本内容一致，仅附件链接未回写**：创建编辑会话后带三元组 PATCH。
6. **关联标签缺失**：用编辑会话 PATCH `tags` 或通过编辑器菜单补上；已有标签去重，避免重复写入。
7. **标签已存在**：再次发布不重复加标签，不无故增加 revision。
8. **原课程笔记被改动**：发布前保存的原课程 revision、正文哈希和目录应在结束时重新核对；变化则停止并报告，不得宣称发布成功。
9. **资源存在性判定不能依赖全量资源清单**：`GET /api/v1/memos/:id` 不返回 `resources`，`GET /api/v1/resources?limit=500` 只返回最新 500 条；当工作区资源总数超过 500（实测 37,543）时清单永远不完整。优先以正文链接和本次新建笔记（或恢复状态中的 `created`）为授权：新笔记确认未找到既有附件时可上传一次；恢复场景或旧笔记在清单不完整时不得猜测上传，若接口提供按 memoId 过滤则应优先使用。
10. **发布前先完成本地构建与验收**：build/verify 报告绑定同一 HTML SHA-256 且失败项为空；所有发布/验收脚本先 `node --check` 再执行，避免写入后才因语法或断言问题失败。
11. **失败阶段可恢复**：每次写入动作后立即持久化 `state.json` 与运行报告（含阶段、错误、memoId、resourceId、revision、动作标志）；区分“写入成功但校验失败”与“写入失败”，后续运行优先读取真实服务端状态，修复校验脚本后执行 verify-only/重跑而不是重新创建或上传。
12. **把已验收产物的解析值传给下游**：应用内验收脚本的资源 ID、期望篇数、主题数等从 publish-report/state 或 baseline/build-report 读取，不写死历史课程常量。

推荐用稳定标题和固定标签作为重建依据；不要把时间戳或随机标题用于幂等查找。

## 8. 验收与检查清单

### 8.1 API 与 Wiki 数据

- [ ] 目标笔记存在且只有一篇，标题和 `notebookId` 正确。
- [ ] 总结笔记正文中的 HTML 链接可解析出资源 ID。
- [ ] 下载 `/api/v1/resources/:id/blob` 与本地 HTML 比较字节数和 SHA-256。
- [ ] `GET /api/v1/resources/:id/metadata` 的 `byteSize` 与本地文件一致。
- [ ] 通过 `GET /api/v1/memos/:id` 回读 Markdown、标签、目录和 revision。
- [ ] `GET /api/v1/memos?tag=summary-analysis` 的集合结果包含该笔记。
- [ ] 所有原课程笔记的 revision、正文、目录与发布前一致。
- [ ] 重复运行发布脚本：没有新笔记、没有重复附件、附件 ID 不变、总结 revision 不变；若只补标签，记录本次必要变更。
- [ ] 发布状态文件和运行报告记录了创建、上传、回写、校验各阶段及失败信息；失败运行可通过真实服务端状态或 `verify-only` 恢复，不产生重复写入。

### 8.2 HTML 离线与交互

- [ ] 全部来源 ID 唯一，目录分布与原文核对一致。
- [ ] 所有内嵌数据和原文路径可追溯；检查锚点是否存在目标。
- [ ] 无外部脚本、外链样式、外链字体或必须联网的图片。
- [ ] 多词搜索、无结果、目录/主题组合筛选、展开/收起和深链接均正常。
- [ ] 主题切换、清单保存（若有）和打印模式正常；打印时显示全部正文、白底、隐藏筛选空提示，打印后恢复原状态。
- [ ] 在 1440×900、768×1024、390×844、375×812 等固定视口下无横向溢出。
- [ ] 浏览器控制台无脚本错误，无外部网络请求；报告绑定当前 HTML 的 SHA-256。
- [ ] 期望来源数、章节数、主题数、资源 ID 等从 baseline/build-report/publish-report 读取，不写死历史课程数字。
- [ ] 卡片、章节锚点等客户端渲染结构用浏览器 DOM 校验；不要用 HTML 源码正则断言 `id="chapter-..."`。
- [ ] 外链检查只对 `<style>` 内容检查 CSS `url(...)`，避免把脚本中的 `new URL(` 误报为外链；`<script src>`、`<link>`、`<img>` 单独检查。
- [ ] 多词搜索测试使用同一篇内共现的词，避免跨篇组合结果为 0 造成误判。

### 8.3 应用内“总结分析”和预览

- [ ] 左侧显示“总结分析”根节点；展开后能看到关联的总结笔记。
- [ ] 点击根节点或总结条目能打开对应笔记；没有关联或搜索无结果时显示空状态，不报错。
- [ ] 总结笔记打开后，资源附件以 HTML 预览入口展示，展开和全屏对话框都能渲染页内脚本内容。
- [ ] 预览的脚本不能访问父页面 DOM、应用存储或桌面桥接；外部图片、`fetch`、嵌套 frame 和顶层导航被拦截，不产生外连请求。
- [ ] 选择普通课程目录时仍能看到该目录下的原笔记及总结笔记；从“总结分析”创建新笔记时自动带上关联标签。
- [ ] 取消关联只从左侧集合移除，不删除原笔记、原目录或 HTML 附件。
- [ ] 预览网络监控只统计 `request.frame()` 祖先为 `about:srcdoc` 或 `blob:` 的请求；不把应用主页面自身的外部请求算入预览外连。
- [ ] 预览隔离探针在预览帧内执行：`window.parent.document`、`window.top.document`、`localStorage` 写入都应抛 `SecurityError`，`desktop` 桥接对象不存在；Web 页面报告注明“Web 下无桥接”，不写成桌面运行时已验证。

当前版本 HTML 预览的边界：

- 只预览本机受支持资源，入口校验 `.html`/`.htm` 文件名或 `text/html` MIME，并拒绝外部 URL、路径穿越和伪造路径。
- 单文件最大 10 MiB；超过时提示下载后查看，仍保留下载入口。
- 内层 iframe 仅获得 `allow-scripts`，不授予同源、表单、弹窗等权限；外层 CSP 将 `frame-src` 限制为 `blob:`，内层 CSP 禁止网络连接、嵌套文档、对象、外链脚本/样式和 base URL 修改，链接改写为同文档片段。
- HTML 发布后既是 Wiki 资源附件，也可以从总结笔记下载；预览隔离不等同于允许任意网页脚本访问应用。

## 9. 当前《MySQL实战45讲》已验证记录

本次实际完成并核验的内容：

| 项目 | 结果 |
| --- | --- |
| 来源覆盖 | 48 篇：45 篇编号课程 + 3 篇补充；原课程目录和逐篇正文全部核对 |
| 本地 HTML | `MySQL实战45讲/MySQL实战45讲-总结分析.html`，约 105 KiB，内嵌 CSS、JS 和数据 |
| 总结笔记 | 标题 `MySQL实战45讲｜总结分析与实战笔记（HTML）`，位于 Wiki 根目录 `nb_wiki_mysql45` |
| Wiki 关联 | 标签 `summary-analysis`；API 回读显示集合查询返回该篇，原 `notebookId` 保持不变 |
| HTML 附件 | 105,228 字节，下载后 SHA-256 与本地文件一致 |
| 原课程笔记 | 48 篇 revision、正文和目录均未变化 |
| 幂等复跑 | 无新笔记、无重复上传，原附件 ID 和总结内容稳定 |
| 应用侧栏与预览 | 左侧能展开“总结分析”并打开该总结；HTML 预览可运行页内搜索、展开/收起；无页面运行时错误 |
| 预览隔离 | 父页面 DOM、存储和桌面桥接不可访问；外链图片、`fetch` 和顶层导航均被 CSP 拦截，外部请求计数为 0 |
| 打包与安装版 | 离线构建通过，覆盖安装后资源与构建产物一致，安装版健康检查通过 |

### 9.1 《软件测试52讲》补充已验证记录

| 项目 | 结果 |
| --- | --- |
| 来源覆盖 | 63 篇：52 篇编号课程 + 开篇词/特别放送/测一测/结束语 11 篇；13 章节、16 主题域；missing/unknown/duplicate 均为 0 |
| 本地文件 | `examples/wiki-testing52/软件测试52讲-总结分析.html` 171,008 字节，SHA-256 `f8fa9b6743cf6eeee69f1a75471c63a9c98be33be2351515274eff157580c11d`；同目录 Markdown 总结 5,957 字节 |
| 总结笔记 | 标题 `软件测试52讲｜总结分析与实战笔记（HTML）`，根目录 `nb_d847bfa6e5174358916b6c2ef82913eb`，附件 `res_35b52d26d62b4b05a152431385b6d3ea` |
| 验收 | 本地 Playwright 41/41、应用内 20/20；四档视口、打印、预览隔离与无外连通过；原 63 篇 revision/正文/目录/标签未变，目标目录共 64 篇 |
| 幂等复跑 | 后续两次 `createdMemo/uploaded/linkedThisRun/tagsPatched` 均为 false，revision 保持 1、附件 ID 不变 |

## 10. 常见问题与限制

- **总结没出现在“总结分析”根节点**：检查笔记标签是否精确包含 `summary-analysis`，以及是否在非回收站状态；不要通过新建副本绕过标签关联。
- **总结从原 Wiki 目录消失**：检查是否误改 `notebookId` 或移动了笔记；关联集合只改标签，不应改目录。
- **附件上传了但正文没有链接**：先查已有 summary 笔记和资源记录；不要再次创建笔记，补写链接并经过编辑会话锁。
- **重复运行创建了第二个总结**：说明第一次创建或上传响应丢失且幂等查找条件不稳定；先核对标题、目录和正文，再人工合并。
- **HTML 中显示外链图片或脚本**：离线交付应阻止或移除外部依赖，不能把网络请求当作交互成功前提。
- **把教学推演当作真实实验**：除非有真实数据库执行证据，否则只写原理推导和教学交互。
- **直接改数据库或 blob**：绕过认证、修订、资源归属和同步，禁止用于正式保存；必须通过 HTTP API 保存和复验。
- **跨版本差异**：原文所述版本、当前运行版本和整理者的新版本提醒要分栏说明；不要用旧文章里已变化的行为作为当前通用结论。
- **子代理摘要写盘被拒或报告截断**：分组保持在 8 篇 / 80 KB 内，优先让摘要落到固定 scratch JSON 文件；被宿主拒绝写盘时由主会话落盘，报告截断时只补齐缺失的 memo ID，不重跑整组或改写已验收内容。
- **主题筛选过于碎片化**：不要按篇自由生成主题；按课次或章节映射到课程级受控词表，构建前校验主题必须存在于词表，期望主题数由 build report 提供。
- **发布写入成功但末端校验失败**：先读取 `state.json`、运行报告、正文链接和服务端资源，不要重复创建或上传；修复校验脚本后执行 verify-only 或复用既有资源重跑，并让每次运行都写阶段报告。
- **链接校验误报或资源清单不完整**：解析附件链接前先对 `slice(BASE.length)` 去掉前导换行；不要依赖 `GET /api/v1/resources?limit=500` 证明附件不存在（工作区 37,543 条资源时永远不完整），`GET /api/v1/memos/:id` 也不返回 resources。
- **静态验收误报**：CSS `url(...)` 只检查 `<style>` 内容，避免把脚本中的 `new URL(` 判成外链；卡片和章节锚点由客户端渲染，必须用浏览器 DOM 校验。

## 11. 相关代码与文档

- [总结分析与 Wiki 入口实现](../apps/web/src/lib/summary-analysis.ts)
- [总结分析侧栏组件](../apps/web/src/components/SummaryAnalysisSection.tsx)
- [侧栏挂载位置](../apps/web/src/components/NotebookPane.tsx)
- [笔记更多菜单中的关联开关](../apps/web/src/components/EditorPane.tsx)
- [HTML 预览隔离策略](../apps/web/src/components/attachments/html-preview-document.ts)
- [HTML 预览资源读取](../apps/web/src/components/attachments/html-preview-source.ts)
- [离线课程 HTML 总结技能](../.agents/skills/offline-course-html-summary/SKILL.md)
- [Wiki Markdown 发布规范](wiki-markdown-integration.zh-CN.md)
