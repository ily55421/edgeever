import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { restrictDirectory, restrictFile } from "./file-permissions.mjs";

const choosePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close((error) => error ? reject(error) : resolve(port));
  });
});

export const offlineRequestAllowed = (value, baseUrl) => {
  try {
    const url = new URL(typeof value === "string" ? value : value.url);
    if (["edgeever-app:", "edgeever-resource:", "edgeever-staged:", "data:", "blob:", "devtools:"].includes(url.protocol)) return true;
    if (!baseUrl || url.username || url.password) return false;
    if (url.protocol === "ws:") url.protocol = "http:";
    return url.origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
};

const isValidConfig = (config) => Boolean(
  config
  && typeof config === "object"
  && !Array.isArray(config)
  && Number.isInteger(config.port)
  && config.port >= 1024
  && config.port <= 65_535
  && typeof config.password === "string"
  && /^[a-f0-9]{64}$/.test(config.password),
);

const readInstanceConfig = async (configPath) => {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (!isValidConfig(config)) throw new Error("Invalid offline instance configuration");
  return config;
};

const persistInstanceConfig = async (configPath, config) => {
  const temporaryPath = `${configPath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(config)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await restrictFile(temporaryPath);
    await rename(temporaryPath, configPath);
    await restrictFile(configPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
};

export const startOfflineServer = async ({
  executable,
  dataDirectory,
  webDirectory,
  migrationsDirectory,
  locale = "zh-CN",
  onExit = () => {},
  onDiagnostic = () => {},
  spawnImpl = spawn,
  fetchImpl = globalThis.fetch,
}) => {
  await mkdir(dataDirectory, { recursive: true });
  await restrictDirectory(dataDirectory);
  const configPath = join(dataDirectory, "offline-instance.json");
  let config;
  try {
    config = await readInstanceConfig(configPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    config = { port: await choosePort(), password: randomBytes(32).toString("hex") };
    await persistInstanceConfig(configPath, config);
  }
  const nonce = randomBytes(32).toString("hex");
  const baseUrl = `http://127.0.0.1:${config.port}`;
  const environment = {};
  for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "PATH"]) {
    if (process.env[key]) environment[key] = process.env[key];
  }
  Object.assign(environment, {
    EDGE_EVER_OFFLINE: "1", EDGE_EVER_OFFLINE_NONCE: nonce,
    EDGE_EVER_HOST: "127.0.0.1", EDGE_EVER_PORT: String(config.port),
    EDGE_EVER_DATA_DIR: dataDirectory, EDGE_EVER_WEB_DIR: webDirectory,
    EDGE_EVER_MIGRATIONS_DIR: migrationsDirectory, EDGE_EVER_STORAGE_BACKEND: "local",
    EDGE_EVER_AUTH_USERNAME: "owner", EDGE_EVER_AUTH_PASSWORD: config.password,
  });
  const child = spawnImpl(executable, [], { env: environment, cwd: dataDirectory, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stopping = false;
  let ready = false;
  let exited = false;
  let stopPromise;
  let lastError = "";
  const exitPromise = new Promise((resolve) => {
    child.once("error", () => {
      if (!child.pid) { exited = true; resolve(); }
    });
    child.once("exit", (code, signal) => {
      exited = true;
      resolve({ code, signal });
      if (ready && !stopping) onExit({ code, signal });
    });
  });
  const killOnExit = () => { if (!exited) child.kill(); };
  process.once("exit", killOnExit);
  const waitForExit = async (milliseconds) => {
    let timer;
    try {
      await Promise.race([exitPromise, new Promise((resolve) => { timer = setTimeout(resolve, milliseconds); })]);
    } finally {
      clearTimeout(timer);
    }
    return exited;
  };
  const stop = () => stopPromise ??= (async () => {
    stopping = true;
    if (!exited) {
      child.stdin.end("shutdown\n");
      if (!await waitForExit(10_000)) {
        onDiagnostic("offline-server.force-stop", { pid: child.pid });
        child.kill("SIGKILL");
        if (!await waitForExit(5000)) throw new Error("Local server did not exit after termination");
      }
    }
    process.removeListener("exit", killOnExit);
  })();
  child.stdin.on("error", () => {});
  child.stderr.on("data", (bytes) => {
    lastError = (lastError + bytes.toString()).slice(-4000);
  });
  try {
    await new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => finish(new Error("Local server startup timed out")), 90_000);
      const onError = (error) => finish(error);
      const onClose = (code) => finish(new Error(`Local server exited (${code}) before readiness. ${lastError}`));
      const finish = (error) => {
        clearTimeout(timer);
        child.removeListener("error", onError);
        child.removeListener("exit", onClose);
        lines.removeAllListeners("line");
        if (error) reject(error);
        else resolve();
      };
      child.once("error", onError);
      child.once("exit", onClose);
      lines.on("line", (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.type !== "edgeever-offline-ready") return;
        let readyUrl;
        try { readyUrl = new URL(message.url); } catch { return finish(new Error("Local server identity did not match")); }
        if (
          message.nonce !== nonce
          || readyUrl.protocol !== "http:"
          || readyUrl.hostname !== "127.0.0.1"
          || readyUrl.username
          || readyUrl.password
          || readyUrl.origin !== baseUrl
          || readyUrl.pathname !== "/"
          || readyUrl.search
          || readyUrl.hash
        ) return finish(new Error("Local server identity did not match"));
        finish();
      });
    });
    const health = await fetchImpl(`${baseUrl}/api/health`, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!health.ok) throw new Error(`Local server health check failed (${health.status})`);
    const login = await fetchImpl(`${baseUrl}/api/v1/auth/login`, {
      method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "owner", password: config.password, deviceId: "edgeever-offline-desktop", locale }),
      signal: AbortSignal.timeout(30_000),
    });
    const session = await login.json();
    if (!login.ok || !session.authenticated || !session.sessionToken) throw new Error(`Local workspace login failed (${login.status})`);
    if (exited) throw new Error("Local server stopped during login");
    ready = true;
    onDiagnostic("offline-server.ready", { baseUrl, dataDirectory });
    return { baseUrl, sessionToken: session.sessionToken, accountId: session.user.id, child, stop };
  } catch (error) {
    await stop();
    throw error;
  }
};
