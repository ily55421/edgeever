// Real packaged Electron acceptance. Never launches an installed/user profile.
// Wait for the build owner, then run with its build-start timestamp:
// node tests/desktop-offline-images.integration.mjs --build-not-before <ISO timestamp>
// Only the deterministic phase replaces desktop:download-paste-images in Electron main.
// Clipboard, Ctrl+V, editors, menus, persistence, resource uploads and bytes remain real.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = { executable: join(root, "release/desktop-offline/win-unpacked/EdgeEver Offline.exe"), network: "both", keepProfile: false, buildNotBefore: undefined, evidenceRoot: undefined, repeatPartialPaste: 1 };
const args = process.argv.slice(2);
const usage = `Usage: node tests/desktop-offline-images.integration.mjs --build-not-before <ISO timestamp> [options]
  --executable <path>       Defaults to the repository win-unpacked Offline executable
  --network both|stub|real  Default both; only both constitutes complete acceptance
  --repeat-partial-paste N  Repeat rich/source partial-failure paste pairs (1–20; default 1)
  --evidence-root <path>    Parent of a NEW unique evidence directory (default OS temp)
  --keep-profile           Retain even a passing temporary profile
  --help                   Does not launch Electron
The required timestamp is supplied after the build owner confirms a new build. The
app.asar and web/index.html must both be at least that new; the executable itself
can be reused by electron-builder. Does not build, install, or open user profiles.
Failed temporary profiles are retained. Every run emits results.json and screenshots.
Public PNGs are substitutes; no original user image URLs were provided.`;
if (args.includes("--help") || args.includes("-h")) console.log(usage);
else {
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === "--keep-profile") options.keepProfile = true;
    else {
      const names = { "--executable": "executable", "--network": "network", "--evidence-root": "evidenceRoot", "--build-not-before": "buildNotBefore", "--repeat-partial-paste": "repeatPartialPaste" };
      assert.ok(names[key] && args[index + 1] && !args[index + 1].startsWith("--"), `Unknown or missing argument: ${key}\n${usage}`);
      options[names[key]] = args[++index];
    }
  }
  assert.ok(options.buildNotBefore && Number.isFinite(Date.parse(options.buildNotBefore)), "Wait for the new-build notification and supply --build-not-before <ISO timestamp>");
  assert.ok(["both", "stub", "real"].includes(options.network), "--network must be both, stub, or real");
  options.repeatPartialPaste = Number(options.repeatPartialPaste);
  assert.ok(Number.isInteger(options.repeatPartialPaste) && options.repeatPartialPaste >= 1 && options.repeatPartialPaste <= 20, "--repeat-partial-paste must be an integer from 1 to 20");
}

const heading = "04 数据分发与授权管理：完善数据服务授权关联";
const captions = [
  "qData 主数据平台开源版 v1.0.2 发布：聚焦功能细节，完善数据展示与服务授权体验-图4",
  "qData 主数据平台开源版 v1.0.2 发布：聚焦功能细节，完善数据展示与服务授权体验-图5",
];
const stubUrls = ["https://fixtures.example.test/qdata/authorization-form.png", "https://fixtures.example.test/qdata/authorization-records.png"];
const realUrls = ["https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_92x30dp.png", "https://raw.githubusercontent.com/github/explore/main/topics/javascript/javascript.png"];
const failureUrl = "https://fixtures.example.test/qdata/download-fails.png";
const qData = urls => `## **${heading}**

此前，新增服务授权时，「数据服务」下拉选项采用固定数据，未与平台实际创建的数据服务建立关联；数据服务详情页也存在授权记录列表为空的问题。

v1.0.2 对这两个问题进行了修复：

- **新增授权时：** 可以从下拉列表中选择平台实际创建的数据服务，并配置授权主体、数据范围、字段权限及授权有效期。

![${captions[0]}](${urls[0]})

- **查看授权记录时：** 完成授权后，可以在对应数据服务的「授权记录」页签中查看目标系统、授权范围、授权人、授权时间及到期时间等信息。

![${captions[1]}](${urls[1]})

至此，服务授权与实际数据服务之间的关联及授权记录展示得到完善，方便用户查看和核对授权情况。
`;
const hash = value => createHash("sha256").update(value).digest("hex");
const sleep = ms => new Promise(done => setTimeout(done, ms));
// Two different, valid RGBA PNGs, generated in memory; never execute downloaded data.
function png(r, g, b) {
  const crc32 = buffer => {
    let crc = 0xffffffff;
    for (const value of buffer) {
      crc ^= value;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const payload = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(payload));
    return Buffer.concat([size, payload, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = [0, r, g, b, 255, r, g, b, 255];
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([...row, ...row]))), chunk("IEND", Buffer.alloc(0))]);
}

async function verify() {
  assert.equal(process.platform, "win32", "This acceptance targets the Windows packaged Offline edition");
  const executablePath = resolve(options.executable);
  // Restrict this script to the requested repository package, including custom spelling.
  assert.equal(executablePath.toLowerCase(), resolve(root, "release/desktop-offline/win-unpacked/EdgeEver Offline.exe").toLowerCase(), "Only the repository win-unpacked executable is allowed");
  assert.ok((await stat(executablePath)).isFile());
  const resourcesPath = join(dirname(executablePath), "resources");
  const buildFiles = [];
  for (const relative of ["app.asar", "web/index.html"]) {
    const path = join(resourcesPath, relative);
    const metadata = await stat(path);
    assert.ok(metadata.mtimeMs >= Date.parse(options.buildNotBefore), `${relative} predates the confirmed build; refusing to test an old package`);
    buildFiles.push({ path, mtime: metadata.mtime.toISOString(), sha256: hash(await readFile(path)) });
  }
  const { _electron: electron, expect } = await import("@playwright/test");
  const evidenceRoot = resolve(options.evidenceRoot ?? tmpdir());
  await mkdir(evidenceRoot, { recursive: true });
  const directory = await mkdtemp(join(evidenceRoot, "edgeever-offline-images-"));
  const profile = join(directory, "profile");
  await mkdir(profile);
  console.log(`Evidence: ${directory}`);
  const report = {
    ok: false, completeCoverage: options.network === "both", directory, profile,
    executablePath, buildNotBefore: options.buildNotBefore, buildFiles,
    mockBoundary: "Only desktop:download-paste-images IPC is replaced in the stub launch. GUI paste, menus, editors, native upload, local API, SQLite/resource files, reload/restart, and quit are real. Real-network launches do not replace IPC or network responses.",
    limitations: ["Public image URLs are replacement fixtures, not the user's original images.", "This tests same-package persistence, not old-to-new upgrades, installers, or OS-wide network isolation.", "Renderer external HTTP(S) is blocked after Playwright connects; explicit real downloads run in Electron main.", "Network fixture preflight runs in the test driver's Node process; Electron's real downloader is separately exercised by GUI cases."],
    results: [], launches: [], shutdowns: [], memos: [], publicImages: [], rendererErrors: [], blockedRendererRequests: [],
  };
  const persistence = [];
  const execFileAsync = promisify(execFile);
  let application, page, child, token, baseUrl, serverPort, notebookId, closePromise;
  let descendants = [];
  let phase = "preflight";
  let failure;
  const poll = async (test, message, timeout = 30_000) => {
    const end = Date.now() + timeout;
    do { if (await test()) return; await sleep(200); } while (Date.now() < end);
    throw new Error(message);
  };
  const processTree = async pid => {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CreationDate) | ConvertTo-Json -Compress"], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    const parsed = JSON.parse(stdout.replace(/^\uFEFF/, ""));
    const processes = Array.isArray(parsed) ? parsed : [parsed];
    if (pid === undefined) return processes;
    const found = new Set([pid]);
    let previous;
    do { previous = found.size; for (const entry of processes) if (found.has(entry.ParentProcessId)) found.add(entry.ProcessId); } while (previous !== found.size);
    return processes.filter(entry => found.has(entry.ProcessId));
  };
  const captureTree = async () => {
    if (!child?.pid) return;
    const merged = new Map(descendants.map(entry => [entry.ProcessId, entry]));
    for (const entry of await processTree(child.pid)) merged.set(entry.ProcessId, entry);
    descendants = [...merged.values()];
  };
  const portOpen = port => new Promise(done => {
    const socket = connect({ host: "127.0.0.1", port });
    const finish = value => { socket.destroy(); done(value); };
    socket.setTimeout(750, () => finish(false)); socket.once("connect", () => finish(true)); socket.once("error", () => finish(false));
  });
  const api = async (path, init = {}) => {
    assert.ok(token && baseUrl, "Isolated native API session is required");
    const headers = new Headers(init.headers); headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: AbortSignal.timeout(15_000) });
    assert.ok(response.ok, `${path}: HTTP ${response.status}`);
    return response;
  };
  const json = async (path, body) => (await api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const syncNow = () => application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("edgeever-app://app/index.html") && !window.webContents.getURL().includes("noteWindow="));
    if (!window) throw new Error("Main renderer not found");
    window.webContents.send("desktop:command", "sync-now");
  });
  const localMemo = id => page.evaluate(async memoId => (await window.edgeeverDesktop.sidecarRequest("memo.get", { memoId })).memo, id);
  const persistedMemo = async memo => {
    const local = await localMemo(memo.id);
    await syncNow();
    await expect.poll(async () => (await (await api(`/api/v1/memos/${memo.id}`)).json()).memo.contentMarkdown, { timeout: 60_000, message: `Persist ${memo.title} to bundled local server` }).toBe(local.contentMarkdown);
    return local;
  };
  const screenshot = name => page.screenshot({ path: join(directory, `${name}.png`), fullPage: false });
  const record = async (name, action, fatal = false) => {
    const start = Date.now();
    try {
      await action();
      report.results.push({ name, phase, ok: true, durationMs: Date.now() - start });
      console.log(`PASS ${name}`);
    } catch (error) {
      failure ??= error;
      const image = `failure-${report.results.length + 1}.png`;
      await page?.screenshot({ path: join(directory, image), timeout: 5_000 }).catch(() => {});
      const lastMemo = report.memos.at(-1);
      const observedMemo = page && lastMemo ? await localMemo(lastMemo.id).then(memo => ({ id: memo.id, title: memo.title, contentMarkdown: memo.contentMarkdown })).catch(() => undefined) : undefined;
      const observedDraft = page && lastMemo ? await page.evaluate(async memoId => {
        const databases = await indexedDB.databases();
        if (!databases.some(database => database.name === "edgeever-local")) return { missingDatabase: "edgeever-local", databases };
        const database = await new Promise((resolve, reject) => {
          const request = indexedDB.open("edgeever-local");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
          request.onblocked = () => reject(new Error("Draft database inspection was blocked"));
          request.onupgradeneeded = () => {
            request.transaction.abort();
            request.result.close();
            reject(new Error("Draft database disappeared before inspection"));
          };
        });
        try {
          return await new Promise((resolve, reject) => {
            const request = database.transaction("drafts", "readonly").objectStore("drafts").get(memoId);
            request.onsuccess = () => resolve({ status: request.result === undefined ? "draft_missing" : "found", draft: request.result ?? null });
            request.onerror = () => reject(request.error);
          });
        } finally { database.close(); }
      }, lastMemo.id).catch(error => ({ error: error.message })) : undefined;
      const visibleNotices = page ? await page.locator('[role="alert"], [role="status"]').allTextContents().catch(() => []) : [];
      report.results.push({ name, phase, ok: false, durationMs: Date.now() - start, error: error.stack ?? String(error), screenshot: image, lastCreatedMemo: observedMemo, lastCreatedDraft: observedDraft, visibleNotices });
      console.error(`FAIL ${name}\n${error.stack ?? error}`);
      if (fatal) throw error;
    }
    await writeFile(join(directory, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
  };
  const launch = async locale => {
    assert.equal(application, undefined, "Previous test launch must exit first");
    descendants = []; closePromise = undefined;
    const env = { ...process.env, EDGE_EVER_DISABLE_AUTO_UPDATE: "1" };
    for (const key of ["ELECTRON_RUN_AS_NODE", "EDGE_EVER_SIDECAR_PATH", "EDGE_EVER_API_URL", "EDGE_EVER_DESKTOP_WEB_URL", "EDGE_EVER_DESKTOP_UPDATE_TEST", "EDGE_EVER_DESKTOP_UPDATE_TEST_USER_DATA"]) delete env[key];
    application = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 90_000 });
    child = application.process(); child.stdout?.on("data", () => {}); child.stderr?.on("data", () => {});
    application.context().setDefaultTimeout(30_000);
    await application.context().route(url => ["http:", "https:"].includes(url.protocol) && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), async route => {
      report.blockedRendererRequests.push({ phase, url: route.request().url(), type: route.request().resourceType() });
      await route.abort("blockedbyclient");
    });
    await application.context().addInitScript(({ locale }) => {
      localStorage.setItem("edgeever.locale.preference", locale);
      Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
    }, { locale });
    await expect.poll(() => application.windows().some(window => window.url().startsWith("edgeever-app://app/index.html")), { timeout: 90_000 }).toBe(true);
    page = application.windows().find(window => window.url().startsWith("edgeever-app://app/index.html"));
    page.on("pageerror", error => report.rendererErrors.push({ phase, error: error.message }));
    const runtime = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, name: app.getName(), userData: app.getPath("userData"), resourcesPath: process.resourcesPath, version: app.getVersion(), electron: process.versions.electron, node: process.versions.node }));
    assert.equal(runtime.packaged, true); assert.equal(runtime.name, "EdgeEver Offline");
    assert.equal(resolve(runtime.userData).toLowerCase(), resolve(profile).toLowerCase(), "Refusing access outside the temporary profile");
    assert.equal(resolve(runtime.resourcesPath).toLowerCase(), resolve(resourcesPath).toLowerCase());
    await page.waitForSelector('[data-edgeever-renderer-ready="true"]', { state: "attached", timeout: 60_000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-edgeever-renderer-ready="true"]', { state: "attached", timeout: 60_000 });
    await expect(page.getByPlaceholder(/^(Search notes|搜索笔记)$/).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('input[autocomplete="current-password"]')).toHaveCount(0);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    const bridge = await page.evaluate(() => ({ available: window.edgeeverDesktop?.isAvailable, offline: window.edgeeverDesktop?.isOffline, url: window.edgeeverDesktop?.apiBaseUrl, token: window.edgeeverDesktop?.getSessionToken() }));
    assert.equal(bridge.available, true); assert.equal(bridge.offline, true);
    const url = new URL(bridge.url); assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1");
    assert.ok(url.port && !url.username && !url.password && !url.search && !url.hash && bridge.token);
    baseUrl = url.origin; token = bridge.token; serverPort = Number(url.port);
    const isolatedConfig = JSON.parse(await readFile(join(profile, "local-server/offline-instance.json"), "utf8"));
    assert.equal(isolatedConfig.port, serverPort, "Bridge API must belong to this temporary profile before any note operation");
    assert.equal((await (await api("/api/v1/auth/session")).json()).authenticated, true);
    await captureTree();
    assert.ok(descendants.some(entry => entry.Name.toLowerCase() === "edgeever-server.exe"));
    report.launches.push({ phase, locale, ...runtime, baseUrl, pid: child.pid, processes: descendants });
  };
  const quit = async () => {
    if (!application) return;
    await captureTree();
    const exiting = child; const port = serverPort;
    closePromise ??= application.close().then(() => ({ ok: true }), error => ({ ok: false, error }));
    let closed; void closePromise.then(value => { closed = value; });
    await poll(() => Boolean(closed), "app.quit() did not close Electron transport", 45_000);
    if (!closed.ok) throw closed.error;
    await poll(() => exiting.exitCode !== null || exiting.signalCode !== null, "Electron did not exit gracefully", 15_000);
    assert.equal(exiting.exitCode, 0);
    await poll(async () => {
      const current = await processTree();
      return descendants.every(entry => !current.some(live => live.ProcessId === entry.ProcessId && live.CreationDate === entry.CreationDate));
    }, "A process from this test launch survived app.quit()", 15_000);
    if (port) await poll(async () => !await portOpen(port), "Test local API port remained open", 5_000);
    report.shutdowns.push({ phase, pid: exiting.pid, exitCode: exiting.exitCode, portClosed: port, processesExited: descendants.map(entry => entry.ProcessId) });
    application = undefined; page = undefined; child = undefined; token = undefined; descendants = []; serverPort = undefined;
  };
  const openMemo = async memo => {
    await page.getByRole("button", { name: /^(All notes|全部笔记|所有笔记)$/ }).click();
    await page.getByPlaceholder(/^(Search notes|搜索笔记)$/).first().fill(memo.title);
    const card = page.locator(`[data-memo-id="${memo.id}"]`).first();
    await expect(card).toBeVisible({ timeout: 60_000 }); await card.locator("button").first().click();
    const pane = page.locator(".edgeever-editor[data-note-title]");
    await expect(pane).toHaveAttribute("data-note-title", memo.title);
    await expect(pane.locator('.ProseMirror[contenteditable="true"], .cm-content[contenteditable="true"]').first()).toBeVisible();
  };
  const mode = async source => {
    const editor = page.locator(source ? '.cm-content[contenteditable="true"]' : '.ProseMirror[contenteditable="true"]');
    if (await editor.isVisible()) return;
    await page.getByRole("button", { name: source ? /^(Switch to Markdown source|切换到 Markdown 源码)$/ : /^(Switch to rich text|切换到富文本编辑)$/ }).click();
    if (source) {
      const review = page.getByRole("dialog", { name: /^(Review Markdown conversion|检查 Markdown 转换)$/ });
      await expect.poll(async () => await editor.isVisible() || await review.isVisible()).toBe(true);
      if (await review.isVisible()) {
        await expect(review.getByTestId("markdown-loss-preview")).toBeVisible();
        await review.getByRole("button", { name: /^(Continue to source|继续进入源码)$/ }).click();
        await expect(review).toHaveCount(0);
      }
    }
    await expect(editor).toBeVisible();
  };
  const createMemo = async (name, contentMarkdown = "") => {
    const { memo } = await json("/api/v1/memos", { notebookId, title: `${name} ${runId}`, contentMarkdown });
    report.memos.push({ id: memo.id, title: memo.title }); await syncNow(); await openMemo(memo);
    if (!contentMarkdown) {
      const pane = page.locator(".edgeever-editor[data-note-title]");
      const rich = pane.locator('.ProseMirror[contenteditable="true"]');
      if (await rich.isVisible()) {
        await expect(rich).toHaveText("");
        await expect(rich.locator(":scope > *")).toHaveCount(1);
        await expect(rich.locator(":scope > p")).toHaveCount(1);
        await expect(rich.locator("img")).toHaveCount(0);
      } else {
        const source = pane.locator('.cm-content[contenteditable="true"]');
        await expect(source).toBeVisible();
        await expect.poll(() => source.evaluate(element => [...element.querySelectorAll(".cm-line")].map(line => {
          const clone = line.cloneNode(true);
          clone.querySelectorAll(".cm-placeholder").forEach(node => node.remove());
          return clone.textContent ?? "";
        }).join("\n"))).toBe("");
      }
    }
    return memo;
  };
  const paste = async (markdown, source = false) => {
    await mode(source);
    const editor = page.locator(source ? '.cm-content[contenteditable="true"]' : '.ProseMirror[contenteditable="true"]');
    await editor.focus(); await page.keyboard.press("ControlOrMeta+End");
    // Real system clipboard text/plain only. Restore supported prior formats in
    // memory without logging them; do not overwrite a concurrent user clipboard change.
    try {
      await application.evaluate(async ({ clipboard, ClipboardItem }, text) => {
        // Electron 44 uses async ClipboardItems rather than readHTML/readImage.
        // Materialize every advertised format before touching the OS clipboard.
        const snapshot = [];
        for (const item of await clipboard.read()) {
          const data = {};
          for (const type of item.types) {
            const value = await item.getType(type);
            data[type] = type === "electron application/bookmark" ? { ...value }
              : new Blob([await value.arrayBuffer()], { type: value.type });
          }
          if (Object.keys(data).length) snapshot.push(new ClipboardItem(data));
        }
        globalThis.__offlineImageClipboard = snapshot;
        await clipboard.writeText(text);
      }, markdown);
      await page.keyboard.press("ControlOrMeta+V");
    } finally {
      await application.evaluate(async ({ clipboard }, text) => {
        const before = globalThis.__offlineImageClipboard;
        try {
          if (before && await clipboard.readText() === text) {
            if (before.length) await clipboard.write(before);
            else await clipboard.clear();
          }
        } finally { delete globalThis.__offlineImageClipboard; }
      }, markdown);
    }
  };
  const moreLocalize = async () => {
    await page.getByRole("button", { name: /^(More note actions|笔记更多操作)$/ }).click();
    const item = page.getByRole("menuitem", { name: /^(Localize online images|本地化在线图片)$/ });
    await expect(item).toBeVisible(); await expect(item).toBeEnabled();
    await screenshot(`menu-${phase}-${report.results.length + 1}`);
    await item.click();
  };
  const images = markdown => [...markdown.matchAll(/!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].map(match => ({ alt: match[1], url: match[2] }));
  const resourceId = url => {
    const match = url.match(/^edgeever-resource:\/\/resource\/([^/?#]+)$/) ?? url.match(/^(?:http:\/\/127\.0\.0\.1:\d+)?\/api\/v1\/resources\/([^/?#]+)\/blob$/);
    return match ? decodeURIComponent(match[1]) : null;
  };
  const stagedId = url => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "edgeever-staged:" ? decodeURIComponent(parsed.hostname || parsed.pathname.slice(1)) : null;
    } catch { return null; }
  };
  const readLocalImageBytes = async url => {
    const id = resourceId(url);
    if (id) return Buffer.from(await page.evaluate(async resourceId => Array.from((await window.edgeeverDesktop.readResource(resourceId)).bytes), id));
    const staged = stagedId(url);
    if (staged) return Buffer.from(await page.evaluate(async id => Array.from((await window.edgeeverDesktop.readStagedResource(id)).bytes), staged));
    throw new Error(`Expected a local or staged image reference, got ${url}`);
  };
  const checkResources = async () => {
    await page.getByRole("button", { name: /^(More note actions|笔记更多操作)$/ }).click();
    const item = page.getByRole("menuitem", { name: /^(Check note resources|检查笔记资源)$/ });
    await expect(item).toBeVisible(); await expect(item).toBeEnabled(); await item.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  };

  const assertImages = async (memo, expected, { remember = true, visual = true } = {}) => {
    await expect.poll(async () => {
      const actual = images((await localMemo(memo.id)).contentMarkdown);
      return actual.length === expected.length && actual.every((image, index) => image.alt === expected[index].alt && (expected[index].failed ? image.url === expected[index].url : Boolean(resourceId(image.url))));
    }, { timeout: 60_000, message: `Localize images and preserve alt/source mapping: ${memo.title}` }).toBe(true);
    const durable = await persistedMemo(memo); const actual = images(durable.contentMarkdown);
    const checked = [];
    for (let index = 0; index < expected.length; index++) {
      const image = actual[index], fixture = expected[index];
      assert.equal(image.alt, fixture.alt);
      if (fixture.failed) { assert.equal(image.url, fixture.url); checked.push({ ...image, failed: true }); continue; }
      const id = resourceId(image.url); assert.ok(id, `Expected local attachment reference, got ${image.url}`);
      const rendererBytes = Buffer.from(await page.evaluate(async id => Array.from((await window.edgeeverDesktop.readResource(id)).bytes), id));
      assert.equal(rendererBytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `Expected downloaded PNG for ${fixture.alt}`);
      if (fixture.bytes) assert.deepEqual(rendererBytes, fixture.bytes, `Renderer bytes changed for ${fixture.alt}`);
      const bytes = Buffer.from(await (await api(`/api/v1/resources/${encodeURIComponent(id)}/blob`, { cache: "no-store" })).arrayBuffer());
      assert.deepEqual(bytes, rendererBytes, `Native renderer and local API bytes differ for ${fixture.alt}`);
      if (fixture.bytes) assert.deepEqual(bytes, fixture.bytes, `Local API bytes changed for ${fixture.alt}`);
      checked.push({ ...image, resourceId: id, byteSize: bytes.length, sha256: hash(bytes) });
      if (visual && await page.locator('.ProseMirror[contenteditable="true"]').isVisible()) {
        const target = page.locator('.ProseMirror[contenteditable="true"]').getByAltText(fixture.alt, { exact: true });
        await expect(target).toHaveCount(1);
        await expect.poll(() => target.evaluate(image => image.complete && image.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
      }
    }
    if (remember) {
      const entry = { memoId: memo.id, title: memo.title, markdown: durable.contentMarkdown, images: checked };
      const existing = persistence.findIndex(item => item.memoId === memo.id);
      if (existing < 0) persistence.push(entry); else persistence[existing] = entry;
    }
    return { durable, checked };
  };
  const assertUndoRedo = async (memo, expected, previousImageCount = 0, source = false, previousUrls = []) => {
    const editor = page.locator(source ? '.cm-content[contenteditable="true"]' : '.ProseMirror[contenteditable="true"]');
    await editor.focus(); await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => {
      const markdown = (await localMemo(memo.id)).contentMarkdown;
      const actual = images(markdown);
      return actual.length === previousImageCount && previousUrls.every((url, index) => actual[index]?.url === url)
        && (previousImageCount === 0 ? markdown.trim() === "" : markdown.includes(heading));
    }, { timeout: 30_000, message: "One undo must undo paste or explicit localization without losing prose" }).toBe(true);
    // CodeMirror's Windows historyKeymap uses Mod-y; Mod-Shift-z is macOS
    // (and Ctrl-Shift-z Linux). Tiptap also supports Ctrl-Shift-z on Windows.
    await page.keyboard.press(source ? "ControlOrMeta+y" : "ControlOrMeta+Shift+z");
    await assertImages(memo, expected);
  };
  const stubBytes = [png(7, 19, 11), png(50, 100, 190)];
  const expectedStub = stubUrls.map((url, index) => ({ url, alt: captions[index], bytes: stubBytes[index] }));
  const installDownloadStub = async ({
    urls = stubUrls,
    bytes = stubBytes,
    filenames = urls.map((_url, index) => `fixture-${index + 4}.png`),
    delayMs = 250,
    failFirstDownload = false,
    waitForCancel = false,
  } = {}) => application.evaluate(({ ipcMain }, fixtures) => {
    if (globalThis.__offlineImageCancelListener) {
      ipcMain.removeListener("desktop:cancel-paste-images", globalThis.__offlineImageCancelListener);
      delete globalThis.__offlineImageCancelListener;
    }
    const state = { cancelled: new Set() };
    if (fixtures.waitForCancel) {
      const listener = (_event, requestId) => { if (typeof requestId === "string") state.cancelled.add(requestId); };
      globalThis.__offlineImageCancelListener = listener;
      ipcMain.on("desktop:cancel-paste-images", listener);
    }
    globalThis.__offlineImageCancelState = state;
    if (fixtures.failFirstDownload) globalThis.__offlineImageRetryAttempts = 0;
    globalThis.__offlineImageDownloads ??= [];
    ipcMain.removeHandler("desktop:download-paste-images");
    ipcMain.handle("desktop:download-paste-images", async (event, payload) => {
      if (!event.sender.getURL().startsWith("edgeever-app://app/index.html")) throw new Error("Unexpected test sender");
      const requested = Array.isArray(payload) ? payload : payload?.urls;
      const requestId = Array.isArray(payload) ? undefined : payload?.requestId;
      globalThis.__offlineImageDownloads.push({ urls: requested, requestId, at: new Date().toISOString() });
      if (fixtures.waitForCancel && requestId) {
        await new Promise((resolve, reject) => {
          const interval = setInterval(() => {
            if (!state.cancelled.has(requestId)) return;
            clearInterval(interval); clearTimeout(timeout);
            reject(Object.assign(new Error("Image import cancelled"), { code: "image_import_cancelled" }));
          }, 20);
          const timeout = setTimeout(() => { clearInterval(interval); resolve(); }, 30_000);
        });
      } else if (fixtures.delayMs > 0) await new Promise(done => setTimeout(done, fixtures.delayMs));
      const firstAttempt = fixtures.failFirstDownload && (globalThis.__offlineImageRetryAttempts = (globalThis.__offlineImageRetryAttempts ?? 0) + 1) === 1;
      return requested.map(url => {
        const index = fixtures.urls.indexOf(url);
        if (index < 0 || firstAttempt) return { url, error: "image_download_failed" };
        return { url, bytes: new Uint8Array(Buffer.from(fixtures.bytes[index], "base64")), mimeType: "image/png", filename: fixtures.filenames[index] };
      });
    });
  }, {
    urls,
    bytes: bytes.map(value => Buffer.from(value).toString("base64")),
    filenames,
    delayMs,
    failFirstDownload,
    waitForCancel,
  });
  const restoreStandardDownloadStub = () => installDownloadStub();
  const runId = randomUUID().slice(0, 8);
  try {
    if (options.network !== "stub") {
      // Independent Node connectivity is useful byte evidence, never a product
      // pass/fail gate: Electron main may legitimately use a system proxy.
      for (const fixture of expectedReal) {
        try {
          const response = await fetch(fixture.url, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
          assert.equal(response.status, 200);
          assert.ok(response.headers.get("content-type")?.startsWith("image/"));
          const bytes = Buffer.from(await response.arrayBuffer());
          assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
          fixture.bytes = bytes;
          report.publicImages.push({ url: fixture.url, status: response.status, byteSize: bytes.length, sha256: hash(bytes), verifiedAt: new Date().toISOString(), independentByteBaseline: true });
        } catch (error) {
          report.publicImages.push({ url: fixture.url, independentByteBaseline: false, preflightError: error.message });
          console.log(`INFO optional Node byte baseline unavailable: ${fixture.url}: ${error.message}`);
        }
      }
    }
    phase = options.network === "real" ? "real" : "stub";
    await record("packaged Offline app starts with isolated profile and bundled API", () => launch("en-US"), true);
    ({ notebook: { id: notebookId } } = await json("/api/v1/notebooks", { name: `Offline image acceptance ${runId}` }));
    if (options.network !== "real") {
      await installDownloadStub();
      await record("rich text pure Markdown qData two-image paste; bytes; single undo/redo; reload", async () => {
        const memo = await createMemo("Rich qData two images");
        await paste(qData(stubUrls));
        await assertImages(memo, expectedStub);
        await expect(page.locator('.ProseMirror h2')).toHaveText(heading);
        await expect(page.locator('.ProseMirror')).toContainText("授权记录");
        await assertUndoRedo(memo, expectedStub);
        await screenshot("stub-rich-qdata-two-images");
        await page.reload({ waitUntil: "domcontentloaded" }); await openMemo(memo); await mode(false);
        await assertImages(memo, expectedStub);
      });
      await record("rich text single-image Markdown paste and undo/redo", async () => {
        const memo = await createMemo("Rich single image");
        await paste(`![${captions[0]}](${stubUrls[0]})`);
        await assertImages(memo, [expectedStub[0]]); await assertUndoRedo(memo, [expectedStub[0]]);
        await screenshot("stub-rich-single-image");
      });
      await record("Markdown source qData paste localizes two images with undo/redo", async () => {
        const memo = await createMemo("Source qData two images");
        await paste(qData(stubUrls), true);
        await assertImages(memo, expectedStub);
        await assertUndoRedo(memo, expectedStub, 0, true);
        await screenshot("stub-source-qdata-two-images");
        await mode(false); await assertImages(memo, expectedStub);
      });
      await record("existing rich note More > Localize online images is independently undoable", async () => {
        const memo = await createMemo("Existing rich localization", qData(stubUrls)); await mode(false);
        await moreLocalize(); await assertImages(memo, expectedStub);
        await assertUndoRedo(memo, expectedStub, 2, false, stubUrls);
        await screenshot("stub-existing-rich-menu");
      });
      await record("existing source note More > Localize online images with undo/redo", async () => {
        const memo = await createMemo("Existing source localization", qData(stubUrls)); await mode(true);
        await moreLocalize(); await assertImages(memo, expectedStub);
        await assertUndoRedo(memo, expectedStub, 2, true, stubUrls);
        await screenshot("stub-existing-source-menu");
      });
      await record("read-only resource check reports cached images without changing the note or bytes", async () => {
        const memo = await createMemo("Read-only resource check", qData(stubUrls)); await mode(false);
        await moreLocalize();
        const localized = await assertImages(memo, expectedStub, { visual: false });
        const before = await localMemo(memo.id);
        const beforeBytes = await Promise.all(localized.checked.map(image => readLocalImageBytes(image.url)));
        const dialog = await checkResources();
        await expect(dialog).toContainText(/Checked 2 local references|已检查 2 个本地引用/);
        await expect(dialog).toContainText(/Checksum verified|校验和验证通过/);
        await expect(dialog).toContainText(/Online images \(network required\)\s*0|在线图片（需要网络）\s*0/);
        await expect(dialog).toContainText(/Embedded images\s*0|内嵌图片\s*0/);
        await dialog.getByRole("button", { name: /^(Close|关闭)$/ }).first().click();
        await expect(dialog).toHaveCount(0);
        const after = await localMemo(memo.id);
        assert.equal(after.contentMarkdown, before.contentMarkdown);
        assert.deepEqual(after.contentJson, before.contentJson);
        const afterBytes = await Promise.all(localized.checked.map(image => readLocalImageBytes(image.url)));
        for (let index = 0; index < beforeBytes.length; index++) assert.deepEqual(afterBytes[index], beforeBytes[index]);
        await screenshot("stub-resource-integrity-read-only");
      });
      await record("Markdown export warns about localized images and cancellation preserves the note", async () => {
        const memo = await createMemo("Markdown local image export", qData(stubUrls)); await mode(false);
        await moreLocalize();
        await assertImages(memo, expectedStub, { visual: false });
        const before = await localMemo(memo.id);
        const downloads = [];
        const onDownload = download => downloads.push(download);
        page.on("download", onDownload);
        try {
          for (const source of [false, true]) {
            await mode(source);
            await page.getByRole("button", { name: "More note actions", exact: true }).click();
            await page.getByRole("menuitem", { name: "Export Markdown", exact: true }).click();
            const dialog = page.getByRole("dialog");
            await expect(dialog).toContainText("Markdown export keeps resource links");
            await expect(dialog).toContainText("including localized images");
            await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
            await expect(dialog).toHaveCount(0);
            assert.equal(downloads.length, 0, "Cancel must not download a Markdown file");
            assert.equal((await localMemo(memo.id)).contentMarkdown, before.contentMarkdown);
          }
          await mode(false);
          await screenshot("stub-markdown-local-resource-export-cancel");
        } finally {
          page.off("download", onDownload);
        }
      });
      await record("same-name upload failure stages the failed image bytes instead of reusing another image", async () => {
        const sameBytes = [png(201, 17, 31), png(19, 211, 83)];
        await installDownloadStub({ filenames: ["same-name.png", "same-name.png"], bytes: sameBytes });
        let uploadFailures = 1;
        const uploadPredicate = url => /^\/api\/v1\/memos\/[^/]+\/resources$/.test(url.pathname);
        const failFirstUpload = async route => {
          if (route.request().method() === "POST" && uploadFailures > 0) {
            uploadFailures -= 1;
            await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "intentional acceptance upload failure" }) });
          } else await route.continue();
        };
        await application.context().route(uploadPredicate, failFirstUpload);
        let memo;
        try {
          memo = await createMemo("Same filename upload failure");
          await paste(qData(stubUrls));
          await poll(async () => {
            const actual = images((await localMemo(memo.id)).contentMarkdown);
            return actual.length === 2 && Boolean(stagedId(actual[0]?.url)) && Boolean(resourceId(actual[1]?.url));
          }, "Failed same-name upload must retain its own staged image and keep the other image local");
          const actual = images((await localMemo(memo.id)).contentMarkdown);
          assert.equal(stagedId(actual[0].url) !== null, true);
          assert.ok(resourceId(actual[1].url));
          const staged = (await page.evaluate(() => window.edgeeverDesktop.listStagedResources())).filter(item => item.memoId === memo.id);
          assert.equal(staged.length, 1, "Exactly the failed same-name image should be staged");
          const stagedBytes = Buffer.from(await page.evaluate(async id => Array.from((await window.edgeeverDesktop.readStagedResource(id)).bytes), staged[0].id));
          assert.deepEqual(stagedBytes, sameBytes[0], "The staged fallback must contain the failed image, not a same-name neighbor");
          assert.deepEqual(await readLocalImageBytes(actual[1].url), sameBytes[1], "The successful same-name upload must retain its own bytes");
          await syncNow();
          await poll(async () => {
            const promoted = images((await localMemo(memo.id)).contentMarkdown);
            return promoted.length === 2 && promoted.every(image => Boolean(resourceId(image.url)));
          }, "Sync must promote the staged image to a durable resource");
          await assertImages(memo, sameBytes.map((bytes, index) => ({ alt: captions[index], bytes })), { visual: false });
          await screenshot("stub-same-name-upload-failure");
        } finally {
          await application.context().unroute(uploadPredicate, failFirstUpload).catch(() => {});
          await restoreStandardDownloadStub();
        }
      });
      for (const source of [false, true]) await record(`${source ? "source" : "rich"} cancellation keeps the original image reference`, async () => {
        await installDownloadStub({ urls: [stubUrls[0]], bytes: [stubBytes[0]], filenames: ["cancelled.png"], waitForCancel: true });
        let memo;
        try {
          memo = await createMemo(`Cancelled ${source ? "source" : "rich"} image import`);
          await paste(`![${captions[0]}](${stubUrls[0]})`, source);
          const cancel = page.getByRole("button", { name: /^(Cancel image import|取消图片导入)$/ });
          await expect(cancel).toBeVisible();
          await cancel.click();
          await poll(async () => {
            const actual = images((await localMemo(memo.id)).contentMarkdown);
            return actual.length === 1 && actual[0].url === stubUrls[0];
          }, "Cancelled image import must leave the original URL in the note");
          await expect(page.getByRole("button", { name: /^(Retry failed items|重试失败项)$/ })).toHaveCount(0);
          await screenshot(`stub-${source ? "source" : "rich"}-image-import-cancelled`);
        } finally { await restoreStandardDownloadStub(); }
      });
      await record("a failed image import exposes retry and retries the failed download", async () => {
        await installDownloadStub({ urls: [stubUrls[0]], bytes: [stubBytes[0]], filenames: ["retry.png"], failFirstDownload: true });
        let memo;
        try {
          memo = await createMemo("Retry failed image import");
          await paste(`![${captions[0]}](${stubUrls[0]})`);
          const retry = page.getByRole("button", { name: /^(Retry failed items|重试失败项)$/ });
          await expect(retry).toBeVisible();
          await expect.poll(async () => images((await localMemo(memo.id)).contentMarkdown)[0]?.url,
            { message: "Failed image remains in the durable local draft before retry" }).toBe(stubUrls[0]);
          await retry.click();
          await assertImages(memo, [expectedStub[0]], { visual: false });
          assert.equal(await application.evaluate(() => globalThis.__offlineImageRetryAttempts), 2, "Retry must issue one fresh download for the failed source");
          await screenshot("stub-image-import-retry");
        } finally { await restoreStandardDownloadStub(); }
      });
      for (let repeat = 1; repeat <= options.repeatPartialPaste; repeat++) {
        for (const source of [false, true]) await record(`${source ? "source" : "rich"} partial download failure preserves original URL and saves successful image (${repeat}/${options.repeatPartialPaste})`, async () => {
          const memo = await createMemo(`Partial failure ${source ? "source" : "rich"} ${repeat}`);
          await paste(qData([stubUrls[0], failureUrl]), source);
          await assertImages(memo, [expectedStub[0], { alt: captions[1], url: failureUrl, failed: true }]);
          const failureNotice = page.getByRole("status").filter({ hasText: /^Saving note 1\/1 · Some images could not be downloaded$/ });
          await expect(failureNotice).toHaveCount(1);
          await expect(failureNotice).toBeVisible();
          await expect(page.getByRole("button", { name: "Retry failed items", exact: true })).toBeVisible();
          await screenshot(`stub-partial-failure-${source ? "source" : "rich"}-${repeat}`);
        });
      }
      report.stubDownloads = await application.evaluate(() => globalThis.__offlineImageDownloads);
      await record("stub launch quits gracefully and releases only its own process tree/API", quit, true);
    }
    if (options.network !== "stub") {
      phase = "real";
      if (!application) await record("fresh native launch restores the unmodified real downloader", () => launch("en-US"), true);
      assert.equal(await application.evaluate(() => typeof globalThis.__offlineImageDownloads), "undefined", "Real phase must not retain stub IPC state");
      await record("real HTTPS main downloader: rich qData two-image clipboard paste and exact PNG bytes", async () => {
        const memo = await createMemo("Real public qData two images");
        await paste(qData(realUrls)); await assertImages(memo, expectedReal);
        await screenshot("real-rich-qdata-two-images");
      });
      await record("real HTTPS main downloader: existing note explicit localize and exact bytes", async () => {
        const memo = await createMemo("Real public existing note", qData(realUrls)); await mode(false);
        await moreLocalize(); await assertImages(memo, expectedReal);
        await screenshot("real-existing-note-menu");
      });
      await record("real network launch quits gracefully", quit, true);
    }
    // Freeze every previous launch's expected state before restarting.
    report.persistence = structuredClone(persistence);
    phase = "persistence-zh-CN";
    await record("full native restart opens only the same temporary profile", () => launch("zh-CN"), true);
    await record("Chinese More menu localizes existing note and exposes translated feedback", async () => {
      // Deterministic bytes only for this additional translated UI case.
      await application.evaluate(({ ipcMain }, fixture) => {
        ipcMain.removeHandler("desktop:download-paste-images");
        ipcMain.handle("desktop:download-paste-images", async (_event, payload) => {
          const urls = Array.isArray(payload) ? payload : payload.urls;
          return urls.map(url => url === fixture.url ? { url, bytes: new Uint8Array(Buffer.from(fixture.bytes, "base64")), mimeType: "image/png", filename: "translated-fixture.png" } : { url, error: "image_download_failed" });
        });
      }, { url: stubUrls[0], bytes: stubBytes[0].toString("base64") });
      const memo = await createMemo("中文更多菜单", `![${captions[0]}](${stubUrls[0]})`); await mode(false);
      await page.getByRole("button", { name: "笔记更多操作", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "本地化在线图片", exact: true })).toBeVisible();
      await screenshot("zh-CN-localize-menu-open");
      await page.getByRole("menuitem", { name: "本地化在线图片", exact: true }).click();
      await assertImages(memo, [expectedStub[0]]); await screenshot("zh-CN-localize-menu-result");
    });
    // Compare against pre-restart states, never freshly observed expectations.
    for (const entry of report.persistence) await record(`restart persistence: ${entry.title}`, async () => {
      const memo = { id: entry.memoId, title: entry.title };
      await openMemo(memo);
      const actual = await persistedMemo(memo);
      assert.equal(actual.contentMarkdown, entry.markdown);
      await mode(false);
      for (const image of entry.images) {
        if (image.failed) { assert.ok(actual.contentMarkdown.includes(image.url)); continue; }
        const bytes = Buffer.from(await (await api(`/api/v1/resources/${encodeURIComponent(image.resourceId)}/blob`)).arrayBuffer());
        assert.equal(bytes.length, image.byteSize); assert.equal(hash(bytes), image.sha256);
        const rendered = Buffer.from(await page.evaluate(async id => Array.from((await window.edgeeverDesktop.readResource(id)).bytes), image.resourceId));
        assert.equal(hash(rendered), image.sha256);
      }
      await screenshot(`restart-${entry.memoId.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
    });
    await record("final graceful quit closes observed child processes and local API", quit, true);
  } catch (error) {
    failure ??= error;
    if (!report.results.some(result => !result.ok && result.error === (error.stack ?? String(error)))) report.results.push({ name: "setup/runtime", phase, ok: false, error: error.stack ?? String(error) });
    console.error(error);
  } finally {
    if (application) await quit().catch(error => { failure ??= error; report.results.push({ name: "cleanup graceful quit", ok: false, error: error.stack ?? String(error) }); });
    if (child?.pid || descendants.length) {
      report.cleanupForced = true; failure ??= new Error("Forced cleanup was required");
      // Never kill by name. Match ONLY captured process ID and creation time.
      const current = await processTree().catch(() => []);
      for (const entry of descendants) {
        if (!current.some(live => live.ProcessId === entry.ProcessId && live.CreationDate === entry.CreationDate)) continue;
        const live = (await processTree().catch(() => [])).find(live => live.ProcessId === entry.ProcessId && live.CreationDate === entry.CreationDate);
        if (!live) continue;
        await execFileAsync("taskkill.exe", ["/PID", String(entry.ProcessId), "/T", "/F"], { windowsHide: true, timeout: 10_000 }).catch(error => report.results.push({ name: "test process cleanup", ok: false, pid: entry.ProcessId, error: error.message }));
      }
      if (application) await Promise.race([closePromise ?? application.close().catch(() => {}), sleep(5_000)]);
    }
    report.profileRemoved = false;
    if (!failure && !options.keepProfile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).then(() => { report.profileRemoved = true; }).catch(error => { failure = error; report.results.push({ name: "temporary profile cleanup", ok: false, error: error.message }); });
    report.ok = !failure;
    report.finishedAt = new Date().toISOString();
    report.coverage = { requested: options.network, successfulCases: report.results.filter(result => result.ok).length, failedCases: report.results.filter(result => !result.ok).length };
    await writeFile(join(directory, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Evidence: ${directory}\nJSON: ${join(directory, "results.json")}\n${report.ok ? "PASS" : "FAIL"} (${report.completeCoverage ? "full" : "partial"} coverage)`);
    if (failure) process.exitCode = 1;
  }
}
// Runtime-only reference bytes, kept out of JSON; hashes and sizes are recorded.
const expectedReal = realUrls.map((url, index) => ({ url, alt: captions[index] }));
if (!args.includes("--help") && !args.includes("-h")) await verify();
