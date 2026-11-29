export const createOfflineFetchGuard = ({ origin, fetchImpl = globalThis.fetch }) => {
  const resolveOrigin = () => {
    const value = typeof origin === "function" ? origin() : origin;
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) {
      throw new TypeError("Offline fetch requires the owned loopback server origin.");
    }
    return parsed.origin;
  };

  return (input, init) => {
    let url;
    try {
      const value = typeof input === "string" || input instanceof URL ? input : input.url;
      url = new URL(value);
    } catch {
      return Promise.reject(new TypeError("Offline fetch requires an absolute URL."));
    }

    let allowed = url.protocol === "data:";
    if (!allowed) {
      try {
        allowed = !url.username && !url.password && url.origin === resolveOrigin();
      } catch {
        allowed = false;
      }
    }
    if (!allowed) return Promise.reject(new TypeError("Outbound network is disabled in offline mode."));

    // A permitted local endpoint must not redirect the server into making an
    // outbound request. Apply this even when the input is an existing Request.
    return fetchImpl(input, { ...init, redirect: "error" });
  };
};
