import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveSelfHostedConfig } from "./self-hosted-config.mjs";

const root = resolve(import.meta.dir, "..");
const offlineEntry = join(import.meta.dir, "offline-server.mjs");
const temporaryDirectories = [];

afterAll(async () => {
  await Promise.all(temporaryDirectories.map((directory) => rm(directory, { recursive: true, force: true })));
});

const createTemporaryDirectory = async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgeever-offline-server-"));
  temporaryDirectories.push(directory);
  return directory;
};

const reserveLoopbackPort = async () => {
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port;
  await reservation.stop(true);
  return port;
};

const waitForExit = (child, timeoutMs = 15_000) => new Promise((resolveExit, reject) => {
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    reject(new Error("Offline server did not exit after shutdown."));
  }, timeoutMs);
  child.once("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.once("exit", (code, signal) => {
    clearTimeout(timer);
    resolveExit({ code, signal });
  });
});

const startOfflineServer = async (environment) => {
  const executable = process.env.EDGE_EVER_OFFLINE_SERVER_EXE || process.execPath;
  const arguments_ = executable === process.execPath ? [offlineEntry] : [];
  const child = spawn(executable, arguments_, { env: environment, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const lines = [];
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    let newline;
    while ((newline = stdout.indexOf("\n")) >= 0) {
      lines.push(stdout.slice(0, newline).replace(/\r$/, ""));
      stdout = stdout.slice(newline + 1);
    }
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  const ready = await new Promise((resolveReady, rejectReady) => {
    const timeout = setTimeout(() => rejectReady(new Error(`Timed out waiting for ready JSON. stderr: ${stderr}`)), 45_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectReady(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      rejectReady(new Error(`Offline server exited before ready (${code ?? signal}). stderr: ${stderr}`));
    });
    const checkLines = () => {
      if (!lines.length) return;
      clearTimeout(timeout);
      try {
        expect(lines).toHaveLength(1);
        resolveReady(JSON.parse(lines[0]));
      } catch (error) {
        rejectReady(new Error(`Invalid offline ready output: ${JSON.stringify(lines)}; ${error}`));
      }
    };
    child.stdout.on("data", checkLines);
  });

  return { child, ready, stderr: () => stderr, lines };
};

const requestJson = async (baseUrl, path, { token, method = "GET", body } = {}) => {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined || body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    },
    ...(method === "GET" || method === "HEAD" || body === undefined
      ? {}
      : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { response, body: json };
};

const baseEnvironment = ({ directory, port, nonce, password }) => ({
  ...process.env,
  EDGE_EVER_OFFLINE: "1",
  EDGE_EVER_OFFLINE_NONCE: nonce,
  EDGE_EVER_HOST: "127.0.0.1",
  EDGE_EVER_PORT: String(port),
  EDGE_EVER_DATA_DIR: join(directory, "persisted-data"),
  EDGE_EVER_WEB_DIR: join(directory, "web-assets"),
  EDGE_EVER_MIGRATIONS_DIR: join(directory, "migrations-copy"),
  EDGE_EVER_AUTH_USERNAME: "ignored-parent-value",
  EDGE_EVER_AUTH_PASSWORD: password,
  // These untrusted inherited values must not enable S3 or anonymous access.
  EDGE_EVER_ALLOW_UNAUTHENTICATED: "true",
  EDGE_EVER_STORAGE_BACKEND: "s3",
  EDGE_EVER_S3_BUCKET: "unexpected-bucket",
  EDGE_EVER_AUTH_PASSWORD_HASH: "unexpected-hash",
  EDGE_EVER_COMMUNITY_REGISTRY_URL: "https://registry.example.invalid/community-registry.json",
  HTTPS_PROXY: "http://127.0.0.1:9",
  PORT: "0",
});

describe("self-hosted offline server configuration", () => {
  test("retains standard defaults and honors the explicit migration directory", () => {
    const projectRoot = join(root, "offline-config-fixture");
    const migrationsDirectory = join(projectRoot, "custom-migrations");
    expect(resolveSelfHostedConfig({}, projectRoot)).toMatchObject({
      dataDirectory: join(projectRoot, ".edgeever-data"),
      databaseFile: join(projectRoot, ".edgeever-data", "edgeever.sqlite"),
      resourcesDirectory: join(projectRoot, ".edgeever-data", "resources"),
      webDirectory: join(projectRoot, "apps", "web", "dist"),
      migrationsDirectory: join(projectRoot, "migrations"),
      hostname: "0.0.0.0",
      port: 8787,
      storageBackend: "local",
    });
    expect(resolveSelfHostedConfig({ PORT: "9000", EDGE_EVER_PORT: "9001" }, projectRoot).port).toBe(9000);
    expect(resolveSelfHostedConfig({
      EDGE_EVER_OFFLINE: "1",
      EDGE_EVER_HOST: "0.0.0.0",
      PORT: "9000",
      EDGE_EVER_PORT: "9001",
      EDGE_EVER_STORAGE_BACKEND: "s3",
      EDGE_EVER_MIGRATIONS_DIR: migrationsDirectory,
    }, projectRoot)).toMatchObject({
      hostname: "127.0.0.1",
      port: 9001,
      storageBackend: "local",
      migrationsDirectory,
    });
  });

  test("rejects requests to another loopback service before contacting it", async () => {
    const directory = await createTemporaryDirectory();
    await cp(join(root, "migrations"), join(directory, "migrations-copy"), { recursive: true });
    await mkdir(join(directory, "web-assets"), { recursive: true });
    await writeFile(join(directory, "web-assets", "index.html"), "<!doctype html><title>redirect test</title>");

    const destinationRequests = [];
    const redirectRequests = [];
    let storedBody = "";
    // Both listeners stay on loopback so this regression needs no LAN interface
    // or Internet access. Redirects must be rejected before any second request.
    const destination = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        destinationRequests.push(request.method);
        if (request.method === "PUT") storedBody = await request.text();
        return new Response(request.method === "GET" ? storedBody : "ok");
      },
    });
    let redirect;
    let runtime;
    try {
      redirect = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          redirectRequests.push(request.method);
          return new Response(null, {
            status: 307,
            headers: { Location: new URL(new URL(request.url).pathname, destination.url).href },
          });
        },
      });
      const password = randomBytes(32).toString("hex");
      runtime = await startOfflineServer(baseEnvironment({
        directory,
        port: await reserveLoopbackPort(),
        nonce: "offline-redirect-test",
        password,
      }));
      const login = await requestJson(runtime.ready.url, "/api/v1/auth/login", {
        method: "POST",
        body: { username: "owner", password, deviceId: "offline-redirect-test-device" },
      });
      expect(login.response.status).toBe(200);
      expect(login.body.sessionToken).toBeTruthy();

      // The S3 test uses aws4fetch with a Request input. Even a different
      // loopback origin must be rejected before the first network request.
      const result = await requestJson(runtime.ready.url, "/api/v1/instance/object-storage/test", {
        token: login.body.sessionToken,
        method: "POST",
        body: {
          endpoint: redirect.url.href,
          region: "us-east-1",
          bucket: "offline-redirect-test",
          accessKeyId: "test-access-key",
          secretAccessKey: "test-secret-key",
          forcePathStyle: true,
          objectPrefix: "",
        },
      });
      expect(redirectRequests).toEqual([]);
      expect(destinationRequests).toEqual([]);
      expect(result.response.status).toBe(400);
      expect(result.body).toMatchObject({ error: { code: "object_storage_connection_failed" } });
    } finally {
      try {
        if (runtime && runtime.child.exitCode === null && runtime.child.signalCode === null) {
          const exited = waitForExit(runtime.child);
          runtime.child.stdin.end("shutdown\n");
          expect(await exited).toEqual({ code: 0, signal: null });
        }
      } finally {
        await redirect?.stop(true);
        await destination.stop(true);
      }
    }
  }, 30_000);

  test("migrates, authenticates, creates notes and uploads local resources across restart", async () => {
    const directory = await createTemporaryDirectory();
    const migrationDirectory = join(directory, "migrations-copy");
    await cp(join(root, "migrations"), migrationDirectory, { recursive: true });
    const webDirectory = join(directory, "web-assets");
    await mkdir(webDirectory, { recursive: true });
    await writeFile(join(webDirectory, "index.html"), "<!doctype html><title>offline test</title>");
    const latestMigration = (await readdir(migrationDirectory))
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .at(-1)
      .match(/^(\d+)/)?.[1];
    const port = await reserveLoopbackPort();
    const password = randomBytes(32).toString("hex");
    const nonce = "offline-test-nonce-1";
    const environment = baseEnvironment({ directory, port, nonce, password });

    let first = await startOfflineServer(environment);
    expect(first.ready).toEqual({
      type: "edgeever-offline-ready",
      nonce,
      url: `http://127.0.0.1:${port}/`,
    });
    expect(first.lines).toHaveLength(1);
    expect(first.stderr()).not.toContain(password);

    const health = await requestJson(first.ready.url, "/api/health");
    expect(health.response.status).toBe(200);
    expect(health.body).toMatchObject({ ok: true, runtime: "self-hosted-bun", authMode: "required" });
    expect(health.body.migration).toBe(latestMigration);
    const webRoot = await fetch(first.ready.url);
    expect(await webRoot.text()).toContain("offline test");

    const anonymous = await requestJson(first.ready.url, "/api/v1/memos");
    expect(anonymous.response.status).toBe(401);
    const wrongUsername = await requestJson(first.ready.url, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "ignored-parent-value", password, deviceId: "offline-test-device" },
    });
    expect(wrongUsername.response.status).toBe(401);
    const login = await requestJson(first.ready.url, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "owner", password, deviceId: "offline-test-device" },
    });
    expect(login.response.status).toBe(200);
    const token = login.body.sessionToken;
    expect(token).toBeTruthy();
    for (const [method, path] of [
      ["POST", "/api/v1/auth/change-password"],
      ["POST", "/api/v1/auth/logout"],
      ["POST", "/api/v1/auth/totp/setup"],
      ["DELETE", "/api/v1/auth/sessions"],
      ["PATCH", `/api/v1/users/${login.body.user.id}`],
    ]) {
      const blocked = await requestJson(first.ready.url, path, { token, method, body: {} });
      expect(blocked.response.status).toBe(403);
      expect(blocked.body).toMatchObject({ error: { code: "offline_feature_unavailable" } });
    }

    const notebook = await requestJson(first.ready.url, "/api/v1/notebooks", {
      token,
      method: "POST",
      body: { name: "Offline integration" },
    });
    expect(notebook.response.status).toBe(201);
    const memo = await requestJson(first.ready.url, "/api/v1/memos", {
      token,
      method: "POST",
      body: { notebookId: notebook.body.notebook.id, title: "Offline memo", contentMarkdown: "Saved locally" },
    });
    expect(memo.response.status).toBe(201);

    const upload = new FormData();
    upload.set("file", new File(["offline attachment bytes"], "offline.txt", { type: "text/plain" }));
    const resource = await requestJson(first.ready.url, `/api/v1/memos/${memo.body.memo.id}/resources`, {
      token,
      method: "POST",
      body: upload,
    });
    expect(resource.response.status).toBe(201);
    expect(resource.body.resource.filename).toBe("offline.txt");
    const attachment = await fetch(new URL(resource.body.resource.url, first.ready.url), {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(attachment.status).toBe(200);
    expect(await attachment.text()).toBe("offline attachment bytes");

    // A plugin route that normally contacts GitHub must fail closed immediately.
    const registryStart = Date.now();
    const blockedFetch = await requestJson(first.ready.url, "/api/v1/plugins/github/example/project/latest-manifest", { token });
    expect(blockedFetch.response.status).toBe(502);
    expect(Date.now() - registryStart).toBeLessThan(5_000);

    first.child.stdin.write("shutdown\n");
    expect(await waitForExit(first.child)).toEqual({ code: 0, signal: null });
    expect(first.lines).toHaveLength(1);
    expect(first.stderr()).not.toContain(password);

    const secondNonce = "offline-test-nonce-2";
    first = await startOfflineServer(baseEnvironment({ directory, port, nonce: secondNonce, password }));
    expect(first.ready).toMatchObject({ type: "edgeever-offline-ready", nonce: secondNonce, url: `http://127.0.0.1:${port}/` });
    const secondLogin = await requestJson(first.ready.url, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "owner", password, deviceId: "offline-test-device-after-restart" },
    });
    expect(secondLogin.response.status).toBe(200);
    const persistedMemo = await requestJson(first.ready.url, `/api/v1/memos/${memo.body.memo.id}`, {
      token: secondLogin.body.sessionToken,
    });
    expect(persistedMemo.response.status).toBe(200);
    expect(persistedMemo.body.memo.contentMarkdown).toBe("Saved locally");
    const persistedResource = await fetch(new URL(resource.body.resource.url, first.ready.url), {
      headers: { Authorization: `Bearer ${secondLogin.body.sessionToken}` },
    });
    expect(persistedResource.status).toBe(200);
    expect(await persistedResource.text()).toBe("offline attachment bytes");

    first.child.stdin.end();
    expect(await waitForExit(first.child)).toEqual({ code: 0, signal: null });
    expect(first.lines).toHaveLength(1);
    expect(first.stderr()).not.toContain(password);
  });
});
