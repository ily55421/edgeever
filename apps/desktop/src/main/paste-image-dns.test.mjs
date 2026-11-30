import { expect, test } from "bun:test";
import { createPublicLookup } from "@edgeever/public-network/node";
import { createPasteImageResolve } from "./paste-image-dns.mjs";

const fake = [{ address: "198.18.2.152", family: 4 }];
const publicAddress = { address: "93.184.216.34", family: 4 };
const resolveWith = addresses => (_host, _options, callback) => callback(null, addresses);
const lookupAll = resolve => new Promise((accept, reject) => {
  createPublicLookup(resolve)("cdn.example.com", { all: true }, (error, addresses) => error ? reject(error) : accept(addresses));
});

test("keeps normal public DNS answers without making another DNS request", async () => {
  const resolve = createPasteImageResolve({
    resolve: resolveWith([publicAddress]),
    query: async () => { throw new Error("Unexpected public DNS request"); },
  });

  expect(await lookupAll(resolve)).toEqual([publicAddress]);
});

test("replaces only fake-IP answers and queries both address families", async () => {
  const requests = [];
  const controller = new AbortController();
  const resolve = createPasteImageResolve({
    resolve: resolveWith(fake),
    signal: controller.signal,
    query: async (host, type, signal) => {
      requests.push({ host, type, signal });
      return type === 1 ? [publicAddress] : [];
    },
  });

  expect(await lookupAll(resolve)).toEqual([publicAddress]);
  expect(requests).toEqual([
    { host: "cdn.example.com", type: 1, signal: controller.signal },
    { host: "cdn.example.com", type: 28, signal: controller.signal },
  ]);
});

test("never falls back for private or mixed system DNS answers", async () => {
  for (const addresses of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "192.168.1.1", family: 4 }],
    [...fake, publicAddress],
    [...fake, { address: "10.0.0.1", family: 4 }],
  ]) {
    let queried = false;
    const resolve = createPasteImageResolve({
      resolve: resolveWith(addresses),
      query: async () => { queried = true; return [publicAddress]; },
    });

    await expect(lookupAll(resolve)).rejects.toThrow("exclusively to public addresses");
    expect(queried).toBe(false);
  }
});

test("validates every public resolver answer before connecting", async () => {
  const resolve = createPasteImageResolve({
    resolve: resolveWith(fake),
    query: async (_host, type) => type === 1 ? [publicAddress] : [{ address: "::ffff:127.0.0.1", family: 6 }],
  });

  await expect(lookupAll(resolve)).rejects.toThrow("exclusively to public addresses");
});

test("fails closed when public DNS is unavailable or empty", async () => {
  const failed = createPasteImageResolve({ resolve: resolveWith(fake), query: async () => { throw new Error("DNS unavailable"); } });
  const empty = createPasteImageResolve({ resolve: resolveWith(fake), query: async () => [] });

  await expect(lookupAll(failed)).rejects.toThrow("DNS unavailable");
  await expect(lookupAll(empty)).rejects.toThrow("exclusively to public addresses");
});

test("preserves system DNS errors without starting another lookup", async () => {
  const resolve = createPasteImageResolve({
    resolve: (_host, _options, callback) => callback(new Error("System DNS unavailable"), []),
    query: async () => { throw new Error("Unexpected public DNS request"); },
  });

  await expect(lookupAll(resolve)).rejects.toThrow("System DNS unavailable");
});
