import { expect, test } from "bun:test";
import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { createAppQueryClient } from "./query-client";
import { getDesktopQueryNetworkMode } from "./network-status";

test("local desktop startup auth queries and mutations run when the browser is offline", async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const wasOnline = onlineManager.isOnline();
  globalThis.window = { edgeeverDesktop: { isAvailable: true, isOffline: true } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  onlineManager.setOnline(false);
  const client = createAppQueryClient();
  try {
    let authCalls = 0;
    let writes = 0;
    const query = client.fetchQuery({ queryKey: ["auth", "session"], queryFn: async () => { authCalls++; return { authenticated: true }; } });
    const mutation = new MutationObserver(client, { mutationFn: async () => { writes++; return "saved locally"; } });
    const save = mutation.mutate();
    await new Promise(resolve => setImmediate(resolve));
    expect(authCalls).toBe(1);
    expect(writes).toBe(1);
    expect(await query).toEqual({ authenticated: true });
    expect(await save).toBe("saved locally");
    expect(mutation.getCurrentResult().isPaused).toBe(false);
    let attempts = 0;
    const recovered = await client.fetchQuery({
      queryKey: ["notebooks", "retry"],
      networkMode: getDesktopQueryNetworkMode(),
      retryDelay: 0,
      queryFn: async () => {
        if (++attempts === 1) throw new Error("Temporary local failure");
        return "local query recovered";
      },
    });
    expect(recovered).toBe("local query recovered");
    expect(attempts).toBe(2);
    window.edgeeverDesktop.isOffline = false;
    expect(getDesktopQueryNetworkMode()).toBe("offlineFirst");
    const ordinaryClient = createAppQueryClient();
    expect(ordinaryClient.getDefaultOptions().queries.networkMode).toBe("online");
    expect(ordinaryClient.getDefaultOptions().mutations.networkMode).toBe("online");
    let ordinaryCalls = 0;
    const ordinaryQuery = ordinaryClient.fetchQuery({
      queryKey: ["auth", "session"],
      queryFn: async () => { ordinaryCalls++; return { authenticated: true }; },
    }).catch(() => undefined);
    await new Promise(resolve => setImmediate(resolve));
    expect(ordinaryCalls).toBe(0);
    expect(ordinaryClient.getQueryState(["auth", "session"]).fetchStatus).toBe("paused");
    await ordinaryClient.cancelQueries();
    await ordinaryQuery;
    ordinaryClient.clear();
  } finally {
    client.clear();
    onlineManager.setOnline(wasOnline);
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});
