import { expect, test } from "bun:test";
import { createNodePublicFetch, nodePublicFetch } from "../src/node.mjs";

test("a custom resolver cannot bypass public-address validation", async () => {
  const fetchPublic = createNodePublicFetch({
    resolve: (_hostname, _options, callback) => callback(null, [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]),
  });

  await expect(fetchPublic("https://cdn.example.com/image.png")).rejects.toThrow("exclusively to public addresses");
});

test("an aborted request never starts a custom DNS lookup", async () => {
  let resolved = false;
  const controller = new AbortController();
  controller.abort(new Error("Cancelled image import"));
  const fetchPublic = createNodePublicFetch({ resolve: () => { resolved = true; } });

  await expect(fetchPublic("https://cdn.example.com/image.png", { signal: controller.signal })).rejects.toThrow("Cancelled image import");
  expect(resolved).toBe(false);
});

test("the default transport still rejects non-public URL targets", async () => {
  await expect(nodePublicFetch("https://127.0.0.1/image.png")).rejects.toThrow("public Internet hostname");
  await expect(nodePublicFetch("http://cdn.example.com/image.png")).rejects.toThrow("public HTTPS");
});
