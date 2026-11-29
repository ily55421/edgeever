import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let moduleId = 0;
const withNetwork = async (run) => {
  const originals = Object.fromEntries(["window", "navigator", "fetch"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  globalThis.window = {
    location: { hostname: "desktop.edgeever", origin: "edgeever://desktop" },
    edgeeverDesktop: { isAvailable: true, isOffline: true },
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  try {
    const network = await import(`./network-status.ts?connectivity-${++moduleId}`);
    await run(network);
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
};

test("preload exposes a frozen offline boolean only from the synchronous main response", () => {
  const source = readFileSync(new URL("../../../desktop/src/preload/index.cjs", import.meta.url), "utf8");
  for (const response of [true, false, undefined, "true", 1]) {
    let bridge;
    const channels = [];
    runInNewContext(source, {
      process: { platform: "linux" },
      require: name => {
        expect(name).toBe("electron");
        return {
          contextBridge: { exposeInMainWorld: (name, value) => { expect(name).toBe("edgeeverDesktop"); bridge = value; } },
          ipcRenderer: { sendSync: channel => { channels.push(channel); return channel === "desktop:offline-mode-sync" ? response : undefined; } },
        };
      },
    });
    expect(channels.filter(channel => channel === "desktop:offline-mode-sync")).toHaveLength(1);
    expect(bridge.isOffline).toBe(response === true);
    expect(Object.isFrozen(bridge)).toBe(true);
  }
});

test("trusted local mode remains reachable without an adapter and never sends a connectivity probe", async () => {
  await withNetwork(async ({ isDesktopOfflineMode, isBrowserOffline, isBrowserOnline, verifyBrowserConnectivity }) => {
    const requests = [];
    globalThis.fetch = async url => { requests.push(String(url)); throw new Error("No external request allowed"); };
    expect(isDesktopOfflineMode()).toBe(true);
    expect(isBrowserOffline()).toBe(false);
    expect(isBrowserOnline()).toBe(true);
    expect(await verifyBrowserConnectivity()).toBe(true);
    expect(requests).toEqual([]);
    // Local connectivity must not be remembered as proof of an online instance.
    window.edgeeverDesktop.isOffline = false;
    expect(isBrowserOffline()).toBe(true);
  });
});

test("ordinary web/desktop mode still requires network or an existing loopback origin", async () => {
  await withNetwork(async ({ isDesktopOfflineMode, isBrowserOffline, verifyBrowserConnectivity }) => {
    for (const bridge of [undefined, { isAvailable: false, isOffline: true }, { isAvailable: true, isOffline: "true" }, { isAvailable: true, isOffline: false }]) {
      window.edgeeverDesktop = bridge;
      expect(isDesktopOfflineMode()).toBe(false);
      expect(isBrowserOffline()).toBe(true);
    }
    window.location = { hostname: "notes.example.com", origin: "https://notes.example.com" };
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new TypeError("No network"); };
    expect(await verifyBrowserConnectivity()).toBe(false);
    expect(requests).toBe(1);
    navigator.onLine = true;
    expect(isBrowserOffline()).toBe(false);
    navigator.onLine = false;
    window.location = { hostname: "127.0.0.1", origin: "http://127.0.0.1:8787" };
    expect(isBrowserOffline()).toBe(false);
    expect(await verifyBrowserConnectivity()).toBe(true);
    expect(requests).toBe(1);
  });
});
