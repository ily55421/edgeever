import { expect, test } from "bun:test";
import { createOfflineFetchGuard } from "./offline-fetch-guard.mjs";

test("offline fetch permits only owned origin and refuses redirects for Request inputs", async () => {
  const calls = [];
  const fetch = createOfflineFetchGuard({
    origin: "http://127.0.0.1:43210",
    fetchImpl: async (input, init) => { calls.push({ input, init }); return new Response("local"); },
  });
  for (const url of ["https://example.com", "http://127.0.0.1:43211", "http://localhost:43210", "http://owner:secret@127.0.0.1:43210", "file:///C:/secret"]) {
    await expect(fetch(new Request(url))).rejects.toThrow("Outbound network");
  }
  expect(calls).toHaveLength(0);
  const request = new Request("http://127.0.0.1:43210/api/health", { redirect: "follow" });
  expect(await (await fetch(request, { redirect: "follow" })).text()).toBe("local");
  expect(calls[0].input).toBe(request);
  expect(calls[0].init.redirect).toBe("error");
  await fetch("data:text/plain,local");
  expect(calls).toHaveLength(2);
});
