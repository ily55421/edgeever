import { isAbsolute } from "node:path";
import { createOfflineFetchGuard } from "./offline-fetch-guard.mjs";

const OFFLINE_ENVIRONMENT_KEYS = [
  "EDGE_EVER_OFFLINE",
  "EDGE_EVER_OFFLINE_NONCE",
  "EDGE_EVER_HOST",
  "EDGE_EVER_PORT",
  "EDGE_EVER_DATA_DIR",
  "EDGE_EVER_WEB_DIR",
  "EDGE_EVER_MIGRATIONS_DIR",
  "EDGE_EVER_AUTH_USERNAME",
  "EDGE_EVER_AUTH_PASSWORD",
];
const PRESERVED_OS_ENVIRONMENT_KEYS = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE"];

const requiredEnvironment = (environment, name) => {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`${name} is required by the offline server parent.`);
  return value;
};

const sanitizeEnvironment = () => {
  const inherited = { ...process.env };
  const selected = Object.fromEntries(OFFLINE_ENVIRONMENT_KEYS.map((name) => [name, inherited[name]]));
  const osEnvironment = Object.fromEntries(
    PRESERVED_OS_ENVIRONMENT_KEYS
      .filter((name) => inherited[name] !== undefined)
      .map((name) => [name, inherited[name]]),
  );

  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, osEnvironment);

  const nonce = requiredEnvironment(selected, "EDGE_EVER_OFFLINE_NONCE");
  const port = requiredEnvironment(selected, "EDGE_EVER_PORT");
  const password = requiredEnvironment(selected, "EDGE_EVER_AUTH_PASSWORD");
  if (!/^[a-f\d]{64}$/i.test(password)) {
    throw new Error("EDGE_EVER_AUTH_PASSWORD must be a parent-generated 32-byte hexadecimal secret.");
  }
  if (selected.EDGE_EVER_HOST && selected.EDGE_EVER_HOST !== "127.0.0.1") {
    throw new Error("The offline server can only bind to 127.0.0.1.");
  }

  const directories = {
    EDGE_EVER_DATA_DIR: requiredEnvironment(selected, "EDGE_EVER_DATA_DIR"),
    EDGE_EVER_WEB_DIR: requiredEnvironment(selected, "EDGE_EVER_WEB_DIR"),
    EDGE_EVER_MIGRATIONS_DIR: requiredEnvironment(selected, "EDGE_EVER_MIGRATIONS_DIR"),
  };
  for (const [name, value] of Object.entries(directories)) {
    if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path.`);
  }

  Object.assign(process.env, {
    EDGE_EVER_OFFLINE: "1",
    EDGE_EVER_OFFLINE_NONCE: nonce,
    EDGE_EVER_HOST: "127.0.0.1",
    EDGE_EVER_PORT: port,
    ...directories,
    EDGE_EVER_AUTH_USERNAME: "owner",
    EDGE_EVER_AUTH_PASSWORD: password,
    EDGE_EVER_ALLOW_UNAUTHENTICATED: "false",
    EDGE_EVER_STORAGE_BACKEND: "local",
  });
}

const installOutboundNetworkGuard = () => {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = createOfflineFetchGuard({
    origin: () => `http://127.0.0.1:${process.env.EDGE_EVER_PORT}`,
    fetchImpl: originalFetch,
  });
};

sanitizeEnvironment();
installOutboundNetworkGuard();
// Keep stdout machine-readable for the desktop parent's single-line protocol.
console.log = (...values) => console.error(...values);
console.info = (...values) => console.error(...values);
console.debug = (...values) => console.error(...values);

let serverRuntime;
let shutdownRequested = false;
let shutdownPromise;
const requestShutdown = (reason) => {
  shutdownRequested = true;
  if (!serverRuntime || shutdownPromise) return shutdownPromise;
  process.stdin.pause();
  shutdownPromise = serverRuntime.shutdown(reason).finally(() => process.stdin.destroy());
  return shutdownPromise;
};

let pendingInput = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pendingInput += chunk;
  let newline;
  while ((newline = pendingInput.indexOf("\n")) >= 0) {
    const line = pendingInput.slice(0, newline).replace(/\r$/, "");
    pendingInput = pendingInput.slice(newline + 1);
    if (line === "shutdown") void requestShutdown("stdin shutdown");
  }
});
process.stdin.on("end", () => {
  if (pendingInput.replace(/\r$/, "") === "shutdown") void requestShutdown("stdin shutdown");
  else void requestShutdown("stdin EOF");
});
process.stdin.resume();

try {
  // Install the network guard before importing the shared server and its API graph.
  const { startSelfHostedServer } = await import("./self-hosted-server.mjs");
  serverRuntime = await startSelfHostedServer();

  if (shutdownRequested) {
    await requestShutdown("stdin shutdown");
  } else {
    const ready = {
      type: "edgeever-offline-ready",
      nonce: process.env.EDGE_EVER_OFFLINE_NONCE,
      url: serverRuntime.server.url.href,
    };
    process.stdout.write(`${JSON.stringify(ready)}\n`);
  }
} catch (error) {
  process.stdin.destroy();
  throw error;
}
