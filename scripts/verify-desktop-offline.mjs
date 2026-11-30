// Packaged Offline edition acceptance; does not build or install the application.
// Run only after packaging is ready:
//   node scripts/verify-desktop-offline.mjs [path/to/EdgeEver Offline.exe]
// Uses the same Playwright Electron integration as tests/desktop-offline-upgrade.integration.mjs.
// navigator.onLine=false and Playwright HTTP(S) routing simulate renderer offline behavior; neither is an OS/network-egress audit.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect } from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/verify-desktop-offline.mjs [packaged executable] [--preflight-only] [--seed-executable <old packaged executable>]\nDefaults to release/desktop-offline/win-unpacked/EdgeEver Offline.exe.\nCreates an isolated temporary profile and evidence directory. Successful profiles are removed; failed profiles are retained.\n--preflight-only checks packaged resources and JavaScript syntax without launching Electron.\n--seed-executable creates the note and attachment with an old package, then opens the same temporary profile with the target package. This tests application data upgrade, not the installer or auto-update transport.\nSimulates navigator.onLine=false and blocks renderer HTTP(S) requests to non-loopback hosts after Playwright connects; does not disable adapters or certify main-process/OS egress. Does not build the package.");
} else {
  const preflightOnly = args.includes("--preflight-only");
  const seedIndex = args.indexOf("--seed-executable");
  const seedPath = seedIndex === -1 ? undefined : args[seedIndex + 1];
  assert.ok(seedIndex === -1 || (seedPath && !seedPath.startsWith("--") && !preflightOnly), "--seed-executable requires an old executable and a full verification run");
  const paths = args.filter((arg, index) => arg !== "--preflight-only" && index !== seedIndex && (seedIndex === -1 || index !== seedIndex + 1));
  assert.ok(paths.length <= 1 && !paths[0]?.startsWith("--"), "Pass one target executable path, --preflight-only, or --seed-executable <old executable>");
  await verify(resolve(paths[0] ?? join(root, "release/desktop-offline/win-unpacked/EdgeEver Offline.exe")), preflightOnly, seedPath ? resolve(seedPath) : undefined);
}

async function verify(executablePath, preflightOnly = false, seedExecutablePath) {
  assert.equal(process.platform, "win32", "This verifier targets the packaged Windows Offline edition");
  assert.ok((await stat(executablePath)).isFile(), `Packaged executable missing: ${executablePath}`);
  if (seedExecutablePath) {
    assert.notEqual(seedExecutablePath.toLowerCase(), executablePath.toLowerCase(), "The seed package must differ from the target package");
    assert.ok((await stat(seedExecutablePath)).isFile(), `Old packaged executable missing: ${seedExecutablePath}`);
  }
  // Importing Playwright and syntax/help checks never launch Electron.
  const { _electron: electron, expect } = await import("@playwright/test");
  const directory = await mkdtemp(join(tmpdir(), "edgeever-desktop-offline-"));
  const profile = join(directory, "profile");
  await mkdir(profile);
  const results = [];
  const observations = { executablePath, seedExecutablePath, platform: process.platform, profile, launches: [], shutdowns: [], rendererEgressBlocks: [] };
  const limitations = [
    "Renderer navigator.onLine=false and external HTTP(S) blocking start after Playwright connects; the earliest native startup is not simulated as offline.",
    "Only renderer-context HTTP(S) requests to non-loopback hosts are blocked after automation connects. No adapter changes or host-wide egress capture; Electron main-process, Node, WebSocket, service-worker, and child-process network isolation is not certified.",
    seedExecutablePath
      ? "This verifies old-to-new packaged application data migration, not the installer or auto-update transport."
      : "This is same-package restart acceptance, not an old-to-new upgrade or installer test.",
  ];
  let application, page, child, baseUrl, token, serverPort;
  let descendants = [];
  let cleanupForced = false;
  let closePromise;
  let failure;
  const execFileAsync = promisify(execFile);
  const sleep = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));
  const hash = value => createHash("sha256").update(value).digest("hex");
  const requiredPackagedFiles = [
    "app.asar",
    "web/index.html",
    "offline-server/edgeever-server.exe",
    "sidecar/edgeever-sidecar.exe",
    "mcp-bridge/edgeever-mcp-stdio.mjs",
    "mcp-bridge/mcp-http-headers.mjs",
    "tray/trayTemplate.png",
    "tray/trayTemplate@2x.png",
    "icon.png",
    "icon.icns",
  ];
  const inspectPackagedResources = async resourcesPath => {
    for (const relativePath of requiredPackagedFiles) {
      const metadata = await stat(join(resourcesPath, relativePath)).catch(() => null);
      assert.ok(metadata?.isFile(), `Packaged resource missing: ${relativePath}`);
    }
    const migrations = await readdir(join(resourcesPath, "migrations"));
    const sqlMigrations = migrations.filter(name => name.endsWith(".sql"));
    assert.ok(sqlMigrations.length > 0, "Packaged SQL migrations are missing");
    return { resourcesPath, files: requiredPackagedFiles, sqlMigrationCount: sqlMigrations.length, expectedMigration: sqlMigrations.sort().at(-1).match(/^(\d+)/)?.[1] };
  };
  const inspectPackagedJavaScript = async resourcesPath => {
    const { default: asar } = await import("@electron/asar");
    const archive = join(resourcesPath, "app.asar");
    const sources = asar.listPackage(archive).map(path => ({ path, normalized: path.replaceAll("\\", "/") }))
      .filter(({ normalized }) => normalized.startsWith("/src/") && /\.(?:mjs|cjs)$/.test(normalized));
    for (const required of ["/src/main/index.mjs", "/src/main/offline-server.mjs", "/src/preload/index.cjs"]) {
      assert.ok(sources.some(({ normalized }) => normalized === required), `Packaged JavaScript missing: ${required}`);
    }
    for (const { path, normalized } of sources) {
      const source = asar.extractFile(archive, path.slice(1));
      assert.ok(source.length > 0, `Packaged JavaScript is empty: ${normalized}`);
      // Parse stdin only: do not execute package code or create extracted files.
      // This catches partial modules that otherwise open Electron's blocking
      // startup-error dialog before the profile or Playwright can initialize.
      const checked = spawnSync(process.execPath, ["--check", `--input-type=${normalized.endsWith(".mjs") ? "module" : "commonjs"}`], {
        input: source, encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024,
      });
      assert.equal(checked.status, 0, `Packaged JavaScript syntax error: ${normalized}\n${checked.error?.message ?? checked.stderr}`);
    }
    return { archive, checkedSourceCount: sources.length };
  };
  const alive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === "ESRCH") return false; throw error; }
  };
  const poll = async (test, message, timeout = 30_000) => {
    const deadline = Date.now() + timeout;
    do {
      if (await test()) return;
      await sleep(200);
    } while (Date.now() < deadline);
    throw new Error(message);
  };
  const portOpen = port => new Promise(resolveOpen => {
    const socket = connect({ host: "127.0.0.1", port });
    const finish = open => { socket.destroy(); resolveOpen(open); };
    socket.setTimeout(750, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
  const processTree = async pid => {
    // A fixed read-only command: never interpolate paths or tokens into PowerShell.
    const { stdout } = await execFileAsync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CreationDate) | ConvertTo-Json -Compress"],
    { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    const parsed = JSON.parse(stdout.replace(/^\uFEFF/, ""));
    const processes = Array.isArray(parsed) ? parsed : [parsed];
    if (pid === undefined) return processes;
    const found = new Set([pid]);
    let previous;
    do {
      previous = found.size;
      for (const entry of processes) if (found.has(entry.ParentProcessId)) found.add(entry.ProcessId);
    } while (found.size !== previous);
    return processes.filter(entry => found.has(entry.ProcessId));
  };
  const captureTree = async () => {
    if (!child?.pid) return;
    const current = await processTree(child.pid);
    const merged = new Map(descendants.map(entry => [entry.ProcessId, entry]));
    for (const entry of current) merged.set(entry.ProcessId, entry);
    descendants = [...merged.values()];
  };
  const api = async (path, init = {}) => {
    assert.ok(token && baseUrl, "Native session must be established before API access");
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: AbortSignal.timeout(15_000) });
    // Avoid dumping API response bodies, which may contain credentials.
    assert.ok(response.ok, `${path}: HTTP ${response.status}`);
    return response;
  };
  const json = async (path, body, method = "POST") => (await api(path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const record = async (name, action) => {
    await action();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  };
  const ready = async () => {
    await page.waitForSelector('[data-edgeever-renderer-ready="true"]', { state: "attached", timeout: 60_000 });
    await expect(page.getByPlaceholder("Search notes").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('input[autocomplete="current-password"]')).toHaveCount(0);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
  };
  const launch = async (launchExecutable = executablePath) => {
    assert.equal(application, undefined, "Previous application must exit before relaunch");
    descendants = [];
    closePromise = undefined;
    const env = { ...process.env, EDGE_EVER_DISABLE_AUTO_UPDATE: "1" };
    for (const key of ["ELECTRON_RUN_AS_NODE", "EDGE_EVER_SIDECAR_PATH", "EDGE_EVER_API_URL", "EDGE_EVER_DESKTOP_WEB_URL", "EDGE_EVER_DESKTOP_UPDATE_TEST", "EDGE_EVER_DESKTOP_UPDATE_TEST_USER_DATA"]) delete env[key];
    application = await electron.launch({ executablePath: launchExecutable, args: [`--user-data-dir=${profile}`], env, timeout: 90_000 });
    child = application.process();
    child.stdout?.on("data", () => {});
    child.stderr?.on("data", () => {});
    application.context().setDefaultTimeout(30_000);
    await application.context().route(url => {
      const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
      return ["http:", "https:"].includes(url.protocol) && !localHosts.has(url.hostname.toLowerCase());
    }, async route => {
      const requestUrl = new URL(route.request().url());
      observations.rendererEgressBlocks.push({ origin: requestUrl.origin, resourceType: route.request().resourceType() });
      await route.abort("blockedbyclient");
    });
    // setOffline()/Network.emulateNetworkConditions would also break the bundled
    // 127.0.0.1 API. Override only renderer connectivity and block external HTTP(S).
    await application.context().addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
      localStorage.setItem("edgeever.locale.preference", "en-US");
    });
    await expect.poll(() => application.windows().some(window => window.url().startsWith("edgeever-app://app/index.html")), { timeout: 90_000 }).toBe(true);
    page = application.windows().find(window => window.url().startsWith("edgeever-app://app/index.html"));
    const runtime = await application.evaluate(({ app }) => ({
      packaged: app.isPackaged, userData: app.getPath("userData"), name: app.getName(), resourcesPath: process.resourcesPath,
      version: app.getVersion(), electron: process.versions.electron, node: process.versions.node,
    }));
    assert.equal(runtime.packaged, true);
    assert.equal(runtime.name, "EdgeEver Offline", "Packaged runtime must retain the Offline product identity");
    assert.equal(resolve(runtime.userData).toLowerCase(), resolve(profile).toLowerCase(), "Native helper must honor the temporary profile");
    observations.packageResources = await inspectPackagedResources(runtime.resourcesPath);
    // Do not interrupt createWindow's initial load with the offline reload.
    await page.waitForSelector('[data-edgeever-renderer-ready="true"]', { state: "attached", timeout: 60_000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await ready();
    const bridge = await page.evaluate(() => ({
      available: window.edgeeverDesktop?.isAvailable,
      offline: window.edgeeverDesktop?.isOffline,
      url: window.edgeeverDesktop?.apiBaseUrl,
      token: window.edgeeverDesktop?.getSessionToken(),
    }));
    assert.equal(bridge.available, true);
    assert.equal(bridge.offline, true);
    const url = new URL(bridge.url);
    assert.equal(url.protocol, "http:");
    assert.equal(url.hostname, "127.0.0.1");
    assert.ok(url.port && !url.username && !url.password && !url.search && !url.hash);
    assert.ok(bridge.token, "Main process must supply an automatic local session");
    baseUrl = url.origin; token = bridge.token; serverPort = Number(url.port);
    const session = await (await api("/api/v1/auth/session")).json();
    const health = await (await api("/api/health")).json();
    assert.equal(health.ok, true);
    const expectedMigration = seedExecutablePath
      && resolve(launchExecutable).toLowerCase() === resolve(seedExecutablePath).toLowerCase()
      ? observations.seedPackageResources.expectedMigration
      : observations.packageResources.expectedMigration;
    assert.equal(health.migration, expectedMigration, "The bundled local server must apply every packaged migration before serving requests");
    assert.equal(session.authenticated, true);
    assert.ok(session.user?.id);
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem("edgeever.desktop.session") ?? "null"));
    assert.equal(cached?.authenticated, true);
    assert.equal(cached?.user?.id, session.user.id);
    const config = JSON.parse(await readFile(join(profile, "local-server/offline-instance.json"), "utf8"));
    assert.equal(config.port, serverPort);
    await captureTree();
    assert.ok(descendants.some(entry => entry.Name.toLowerCase() === "edgeever-server.exe"), "Bundled local server must be in the app process tree");
    observations.launches.push({ ...runtime, executablePath: launchExecutable, archiveSha256: hash(await readFile(join(runtime.resourcesPath, "app.asar"))), migration: health.migration, baseUrl, accountId: session.user.id, configHash: hash(JSON.stringify(config)), processes: descendants });
  };
  const quit = async () => {
    if (!application) return;
    await captureTree();
    const exiting = child;
    const port = serverPort;
    // Playwright Electron.close() invokes real app.quit() and disconnects the
    // Node inspector. Waiting for process exit before disconnecting the inspector
    // can otherwise strand Electron at "Waiting for the debugger to disconnect".
    closePromise ??= application.close().then(() => ({ ok: true }), error => ({ ok: false, error }));
    let closed;
    void closePromise.then(result => { closed = result; });
    await poll(() => Boolean(closed), "app.quit() did not close the Electron transport", 45_000);
    if (!closed.ok) throw closed.error;
    await poll(() => exiting.exitCode !== null || exiting.signalCode !== null, "app.quit() did not exit gracefully", 15_000);
    assert.equal(exiting.exitCode, 0, "Graceful app.quit() must exit with code zero");
    let remaining = [];
    try {
      await poll(async () => {
        const current = await processTree();
        remaining = descendants.filter(entry => current.some(live => live.ProcessId === entry.ProcessId && live.CreationDate === entry.CreationDate));
        return remaining.length === 0;
      }, "Electron/server/sidecar descendant remains after app.quit()", 15_000);
    } catch (error) {
      observations.remainingAfterQuit = remaining;
      throw error;
    }
    if (port) await poll(async () => !await portOpen(port), "Offline API port remains open after app.quit()", 5_000);
    observations.shutdowns.push({ pid: exiting.pid, exitCode: exiting.exitCode, processesExited: descendants.map(entry => entry.ProcessId), portClosed: port });
    application = undefined; page = undefined; child = undefined;
    descendants = []; token = undefined; serverPort = undefined;
  };
  const openMemo = async memo => {
    await page.getByRole("button", { name: "All notes", exact: true }).click();
    await page.getByPlaceholder("Search notes").first().fill(memo.title);
    const card = page.locator(`[data-memo-id="${memo.id}"]`).first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.locator("button").first().click();
    await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible();
  };
  const syncNow = () => application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("edgeever-app://app/index.html") && !window.webContents.getURL().includes("noteWindow="));
    if (!window) throw new Error("Main renderer not found");
    window.webContents.send("desktop:command", "sync-now");
  });
  const blobBytes = async id => Buffer.from(await (await api(`/api/v1/resources/${encodeURIComponent(id)}/blob`, { cache: "no-store" })).arrayBuffer());

  try {
    await record("packaged JavaScript modules are present and syntactically complete before native launch", async () => {
      const resourcesPath = join(dirname(executablePath), "resources");
      observations.packageSyntax = await inspectPackagedJavaScript(resourcesPath);
      observations.packageResources = await inspectPackagedResources(resourcesPath);
    });
    if (preflightOnly) return;
    if (seedExecutablePath) {
      await record("old packaged JavaScript modules are complete before seeding the isolated profile", async () => {
        const resourcesPath = join(dirname(seedExecutablePath), "resources");
        observations.seedPackageSyntax = await inspectPackagedJavaScript(resourcesPath);
        observations.seedPackageResources = await inspectPackagedResources(resourcesPath);
      });
    }
    await record("packaged native startup authenticates automatically with navigator.onLine=false", () => launch(seedExecutablePath ?? executablePath));
    await record("renderer external HTTPS fetch is rejected with network guards active", async () => {
      const outcome = await page.evaluate(async () => {
        try {
          await fetch("https://example.com/", { cache: "no-store", mode: "no-cors" });
          return "resolved";
        } catch {
          return "rejected";
        }
      });
      assert.equal(outcome, "rejected");
      // CSP or the product's main-process allowlist can reject before the
      // Playwright route. A missing route callback is not a network escape.
      observations.externalProbe = {
        outcome,
        automationIntercepted: observations.rendererEgressBlocks.some(request => request.origin === "https://example.com"),
      };
    });
    const original = observations.launches[0];
    const marker = randomUUID();
    const attachmentBytes = Buffer.from(`Offline attachment ${marker}\r\nUnicode: 笔记\r\n`, "utf8");
    const title = `Offline verification ${marker}`;
    const body = `Packaged offline note ${marker}`;
    const edit = `Renderer edit ${marker}`;
    let memo, resource;
    await record("local API creates a durable note and attachment, rendered in the actual workspace", async () => {
      const { notebook } = await json("/api/v1/notebooks", { name: `Offline verification ${marker}` });
      ({ memo } = await json("/api/v1/memos", { notebookId: notebook.id, title, contentMarkdown: body }));
      const form = new FormData();
      form.append("file", new Blob([attachmentBytes], { type: "text/plain" }), "offline-verification.txt");
      ({ resource } = await (await api(`/api/v1/memos/${memo.id}/resources`, { method: "POST", body: form })).json());
      const { editSession } = await json(`/api/v1/memos/${memo.id}/edit-sessions`, {});
      ({ memo } = await json(`/api/v1/memos/${memo.id}`, {
        editSessionId: editSession.id, expectedRevision: editSession.baseRevision, expectedContentHash: editSession.baseContentHash,
        contentMarkdown: `${body}\n\n[offline-verification.txt](${resource.url})`,
      }, "PATCH"));
      assert.deepEqual(await blobBytes(resource.id), attachmentBytes);
      await syncNow();
      await openMemo(memo);
      await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText(body);
      await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText("offline-verification.txt");
    });
    await record("real editor writes while navigator.onLine=false and persists through the local API", async () => {
      const editor = page.locator('.ProseMirror[contenteditable="true"]');
      // Focusing avoids clicking the attachment link at the editor's center,
      // which legitimately opens the local file in an external application.
      await editor.focus();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type(edit);
      await expect.poll(() => page.evaluate(async id => (await window.edgeeverDesktop.sidecarRequest("memo.get", { memoId: id })).memo.contentMarkdown, memo.id), { timeout: 60_000 }).toContain(edit);
      await syncNow();
      await expect.poll(async () => (await (await api(`/api/v1/memos/${memo.id}`)).json()).memo.contentMarkdown, { timeout: 60_000 }).toContain(edit);
      await page.screenshot({ path: join(directory, "before-restart.png") });
    });
    await record("first app.quit() exits the entire observed process tree and closes the local API port", quit);
    await record(seedExecutablePath ? "new package opens the old isolated profile on the same port with the same local account and configuration" : "same profile restarts on the same port with the same local account and configuration", async () => {
      await launch();
      const restarted = observations.launches[1];
      if (seedExecutablePath) {
        assert.notEqual(restarted.archiveSha256, original.archiveSha256, "Cross-package acceptance must exercise different application code");
        assert.ok(restarted.migration >= original.migration, "Applied migration version must not go backwards");
      }
      assert.equal(restarted.baseUrl, original.baseUrl);
      assert.equal(restarted.accountId, original.accountId);
      assert.equal(restarted.configHash, original.configHash);
    });
    await record("note, editor mutation and exact attachment bytes survive a full native restart", async () => {
      const persisted = (await (await api(`/api/v1/memos/${memo.id}`)).json()).memo;
      assert.equal(persisted.title, title);
      assert.ok(persisted.contentMarkdown.includes(body));
      assert.ok(persisted.contentMarkdown.includes(edit));
      assert.deepEqual(await blobBytes(resource.id), attachmentBytes);
      await openMemo(memo);
      await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText(edit);
      await expect(page.locator('.ProseMirror[contenteditable="true"]')).toContainText("offline-verification.txt");
      const rendererBytes = await page.evaluate(async id => {
        const result = await window.edgeeverDesktop.readResource(id);
        return Array.from(result.bytes);
      }, resource.id);
      assert.deepEqual(Buffer.from(rendererBytes), attachmentBytes);
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      observations.persistence = { memoId: memo.id, resourceId: resource.id, attachmentSha256: hash(attachmentBytes), attachmentSize: attachmentBytes.length };
      await page.screenshot({ path: join(directory, "after-restart.png") });
    });
    await record("final app.quit() leaves no observed child process or listening local API", quit);
  } catch (error) {
    failure = error;
    results.push({ ok: false, error: error.stack ?? String(error) });
    await page?.screenshot({ path: join(directory, "failure.png"), timeout: 5_000 }).catch(() => {});
    console.error(error);
  } finally {
    if (application) {
      await quit().catch(error => {
        failure ??= error;
        results.push({ name: "cleanup graceful quit", ok: false, error: error.stack ?? String(error) });
      });
    }
    if (child?.pid || descendants.length) {
      // Force only this run's captured processes, and never count forced exit as a pass.
      cleanupForced = true;
      failure ??= new Error("Forced process cleanup was required");
      const current = child?.pid ? await processTree(child.pid).catch(() => []) : [];
      for (const entry of current) if (!descendants.some(known => known.ProcessId === entry.ProcessId)) descendants.push(entry);
      for (const entry of descendants) {
        if (!alive(entry.ProcessId)) continue;
        // Recheck creation time before targeting a captured PID that might be reused.
        try {
          const live = (await processTree(entry.ProcessId)).find(process => process.ProcessId === entry.ProcessId);
          if (live?.CreationDate !== entry.CreationDate) continue;
          await execFileAsync("taskkill.exe", ["/PID", String(entry.ProcessId), "/T", "/F"], { windowsHide: true, timeout: 10_000 });
        } catch (error) {
          if (alive(entry.ProcessId)) results.push({ name: "forced process cleanup", ok: false, pid: entry.ProcessId, error: error.message });
        }
      }
      await poll(() => descendants.every(entry => !alive(entry.ProcessId)), "Forced cleanup left captured child processes running", 10_000).catch(error => {
        results.push({ name: "forced cleanup", ok: false, error: error.message });
      });
      if (application) {
        let transportClosed = false;
        const closing = closePromise ?? application.close().then(() => ({ ok: true }), error => ({ ok: false, error }));
        void closing.then(() => { transportClosed = true; });
        await poll(() => transportClosed, "Playwright transport did not close after process cleanup", 5_000).catch(error => {
          results.push({ name: "transport cleanup", ok: false, error: error.message });
        });
      }
    }
    let profileRemoved = false;
    if (!failure) {
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).then(() => { profileRemoved = true; }).catch(error => {
        failure = error;
        results.push({ name: "temporary profile cleanup", ok: false, error: error.message });
      });
    }
    const report = { ok: !failure, preflightOnly, directory, observations, results, cleanupForced, profileRemoved, limitations };
    await writeFile(join(directory, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Evidence: ${directory}`);
    if (failure) process.exitCode = 1;
  }
}
