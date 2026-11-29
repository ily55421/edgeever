import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPassword } from "./auth-crypto.ts";
import { sha256 } from "./hash-utils.ts";
import { fetchEdgeEverApp } from "./index.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";

const databases = [];
const resourceDirectories = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of resourceDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const executionContext = { waitUntil() {}, passThroughOnException() {} };
const password = "launcher-generated-password";
const token = "offline-desktop-session";
const ownerId = "usr_offline_owner";

const createFixture = async (offline = "1") => {
  const sqlite = new Database(":memory:");
  databases.push(sqlite);
  const migrations = new URL("../../../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  const passwordHash = await hashPassword(password);
  sqlite.query("INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)")
    .run(ownerId, "owner", passwordHash);
  sqlite.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)")
    .run("ws_default", ownerId, "owner");
  sqlite.query("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .run("session_offline", ownerId, await sha256(token), new Date(Date.now() + 86_400_000).toISOString());
  const resourcesDirectory = mkdtempSync(join(tmpdir(), "edgeever-offline-account-policy-"));
  resourceDirectories.push(resourcesDirectory);
  const environment = {
    EDGE_EVER_OFFLINE: offline,
    EDGE_EVER_AUTH_USERNAME: "owner",
    EDGE_EVER_AUTH_PASSWORD: password,
    storage: createSelfHostedStorageAdapter(sqlite, resourcesDirectory),
  };
  const request = (path, { method = "GET", body, headers } = {}) => fetchEdgeEverApp(
    new Request(`http://127.0.0.1:43210${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
    environment,
    executionContext,
  );
  return { sqlite, request, passwordHash };
};

describe("offline account policy", () => {
  test("blocks direct auth/admin requests before they can alter launcher credentials or sessions", async () => {
    const { sqlite, request, passwordHash } = await createFixture();
    const deniedRequests = [
      ["POST", "/api/v1/auth/change-password", { currentPassword: password, newPassword: "replacement-password", confirmPassword: "replacement-password" }],
      ["POST", "/api/v1/auth/logout"],
      ["GET", "/api/v1/auth/totp"],
      ["POST", "/api/v1/auth/totp/setup", { password }],
      ["POST", "/api/v1/auth/totp/setup/verify", {}],
      ["POST", "/api/v1/auth/totp/setup/confirm", {}],
      ["POST", "/api/v1/auth/totp/recovery-codes", {}],
      ["POST", "/api/v1/auth/totp/recovery-codes/confirm", {}],
      ["POST", "/api/v1/auth/totp/disable", {}],
      ["POST", "/api/v1/auth/login/mfa", {}],
      ["GET", "/api/v1/auth/sessions"],
      ["PATCH", "/api/v1/auth/sessions/session_offline", { label: "changed" }],
      ["DELETE", "/api/v1/auth/sessions"],
      ["DELETE", "/api/v1/auth/sessions/session_offline"],
      ["GET", "/api/v1/users"],
      ["POST", "/api/v1/users", { username: "another", password: "another-password" }],
      ["PATCH", `/api/v1/users/${ownerId}`, { password: "replacement-password" }],
      ["GET", "/api/v1/auth/login"],
      ["POST", "/api/v1/auth/session"],
      ["POST", "/api/v1/auth/future-security-route"],
    ];
    for (const [method, path, body] of deniedRequests) {
      const response = await request(path, { method, body, headers: { Origin: "edgeever-app://app" } });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "offline_feature_unavailable" } });
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("edgeever-app://app");
    }
    expect(sqlite.query("SELECT password_hash FROM users WHERE id = ?").get(ownerId).password_hash).toBe(passwordHash);
    expect(sqlite.query("SELECT revoked_at FROM sessions WHERE id = 'session_offline'").get().revoked_at).toBeNull();
    expect(sqlite.query("SELECT COUNT(*) AS count FROM users").get().count).toBe(1);
    const session = await request("/api/v1/auth/session");
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ authenticated: true, user: { id: ownerId } });
    const login = await request("/api/v1/auth/login", { method: "POST", body: { username: "owner", password, deviceId: "offline-launcher" } });
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({ authenticated: true, sessionToken: expect.any(String) });
  });

  test("preserves preflight for blocked account endpoints", async () => {
    const { request } = await createFixture();
    const response = await request(`/api/v1/users/${ownerId}`, {
      method: "OPTIONS",
      headers: { Origin: "edgeever-app://app", "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("edgeever-app://app");
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain("PATCH");
  });

  test.each([undefined, "0"])("keeps normal user administration available when offline is %s", async (offline) => {
    const { request } = await createFixture(offline ?? "");
    const response = await request(`/api/v1/users/${ownerId}`, { method: "PATCH", body: { password: "replacement-password" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { id: ownerId } });
  });
});
