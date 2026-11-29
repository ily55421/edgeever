import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { offlineRequestAllowed, startOfflineServer } from "./offline-server.mjs";

const root = resolve(import.meta.dir, "../../../..");
const options = (dataDirectory) => ({
  executable: join(root, "release/offline-server/edgeever-server.exe"),
  dataDirectory,
  webDirectory: join(root, "apps/web/dist"),
  migrationsDirectory: join(root, "migrations"),
});

describe("offline desktop server", () => {
  test("permits only private assets and the owned HTTP/WebSocket endpoint", () => {
    const base = "http://127.0.0.1:43210";
    for (const url of ["edgeever-app://app/index.html", "edgeever-resource://resource/id", "edgeever-staged://resource/id", "data:image/png;base64,AA==", "blob:edgeever-app://app/id", `${base}/api/health`, "ws://127.0.0.1:43210/api/poster"]) {
      expect(offlineRequestAllowed(url, base)).toBe(true);
    }
    for (const url of ["https://example.com", "http://127.0.0.1:43211", "http://localhost:43210", "http://owner:secret@127.0.0.1:43210", "file:///C:/secret", "not-a-url", "wss://127.0.0.1:43210"]) {
      expect(offlineRequestAllowed(url, base)).toBe(false);
    }
  });

  test("invalid persisted configuration is not overwritten", async () => {
    const directory = await mkdtemp(join(tmpdir(), "edgeever-manager-config-"));
    try {
      const file = join(directory, "offline-instance.json");
      await writeFile(file, "broken-config");
      await expect(startOfflineServer(options(directory))).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe("broken-config");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("missing executable fails without retaining an exit hook", async () => {
    const directory = await mkdtemp(join(tmpdir(), "edgeever-manager-missing-"));
    const listeners = process.listenerCount("exit");
    try {
      await expect(startOfflineServer({ ...options(directory), executable: join(directory, "missing.exe") })).rejects.toThrow();
      expect(process.listenerCount("exit")).toBe(listeners);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("persisted port conflict fails without contacting the unknown service or changing configuration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "edgeever-manager-conflict-"));
    let requests = 0;
    const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { requests++; return new Response("unknown"); } });
    const configuration = JSON.stringify({ port: occupied.port, password: "a".repeat(64) });
    try {
      const file = join(directory, "offline-instance.json");
      await writeFile(file, configuration);
      await expect(startOfflineServer(options(directory))).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe(configuration);
      expect(requests).toBe(0);
    } finally {
      occupied.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);

  test("compiled server automatically logs in, restarts stably and exits before stop resolves", async () => {
    const directory = await mkdtemp(join(tmpdir(), "edgeever-manager-native-"));
    let first, second;
    try {
      first = await startOfflineServer(options(directory));
      expect(first.sessionToken.length).toBeGreaterThan(10);
      const configuration = await readFile(join(directory, "offline-instance.json"), "utf8");
      await Promise.all([first.stop(), first.stop()]);
      expect(first.child.exitCode).toBe(0);
      second = await startOfflineServer(options(directory));
      expect(second.baseUrl).toBe(first.baseUrl);
      expect(second.accountId).toBe(first.accountId);
      expect(await readFile(join(directory, "offline-instance.json"), "utf8")).toBe(configuration);
      await second.stop();
      expect(second.child.exitCode).toBe(0);
    } finally {
      await first?.stop();
      await second?.stop();
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});
