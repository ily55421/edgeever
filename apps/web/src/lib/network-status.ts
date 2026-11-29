const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);
let browserConnectivityConfirmed = false;

/** Only the native bridge can opt into local-only service connectivity. */
export const isDesktopOfflineMode = () =>
  typeof window !== "undefined" &&
  window.edgeeverDesktop?.isAvailable === true &&
  window.edgeeverDesktop.isOffline === true;

const isLoopbackOrigin = () =>
  typeof window !== "undefined" && LOOPBACK_HOSTNAMES.has(window.location.hostname);

export const isBrowserOffline = () =>
  typeof navigator !== "undefined" &&
  navigator.onLine === false &&
  !isDesktopOfflineMode() &&
  !isLoopbackOrigin() &&
  !browserConnectivityConfirmed;

export const isBrowserOnline = () => !isBrowserOffline();

export const getDesktopQueryNetworkMode = (): "always" | "offlineFirst" =>
  isDesktopOfflineMode() ? "always" : "offlineFirst";

export const verifyBrowserConnectivity = async () => {
  // The desktop shell serves its local API even with every network adapter off.
  // Never probe the renderer origin (or an external instance) in this mode.
  if (isDesktopOfflineMode()) return true;
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return true;
  }

  if (navigator.onLine || isLoopbackOrigin()) {
    browserConnectivityConfirmed = true;
    return true;
  }

  try {
    await fetch(new URL("/api/v1/auth/session", window.location.origin), {
      cache: "no-store",
      credentials: "include",
    });
    browserConnectivityConfirmed = true;
    return true;
  } catch {
    browserConnectivityConfirmed = false;
    return false;
  }
};
