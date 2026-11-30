import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectLocalResource, registerResourceIntegrityIpc } from "./resource-integrity.mjs";

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "edgeever-integrity-"));
  directories.push(root);
  const context = { key: "scope_1", cacheDirectory: join(root, "cache"), stagedDirectory: join(root, "staged") };
  await mkdir(context.cacheDirectory);
  await mkdir(context.stagedDirectory);
  const put = async (id, bytes, metadata, kind = "resource") => {
    const directory = kind === "staged" ? context.stagedDirectory : context.cacheDirectory;
    await writeFile(join(directory, `${id}.bin`), bytes);
    if (metadata) await writeFile(join(directory, `${id}.json`), JSON.stringify(metadata));
  };
  return { context, put };
};

test("inspection verifies hash without altering files or repairing metadata", async () => {
  const { context, put } = await fixture();
  const bytes = "correct image bytes";
  const metadata = { byteSize: Buffer.byteLength(bytes), sha256: createHash("sha256").update(bytes).digest("hex") };
  await put("resource_1", bytes, metadata);
  const before = await readFile(join(context.cacheDirectory, "resource_1.json"));
  expect((await inspectLocalResource({ id: "resource_1", kind: "resource" }, context)).status).toBe("verified");
  expect(await readFile(join(context.cacheDirectory, "resource_1.json"))).toEqual(before);
  expect((await readdir(context.cacheDirectory)).sort()).toEqual(["resource_1.bin", "resource_1.json"]);
});

test("missing cache is not incorrectly reported as a missing server resource", async () => {
  const { context } = await fixture();
  expect((await inspectLocalResource({ id: "resource_1", kind: "resource" }, context)).status).toBe("not-cached");
  expect((await inspectLocalResource({ id: "staged_1", kind: "staged" }, context)).status).toBe("missing");
});

test("size-only legacy files are not claimed hash verified and catalog reads never write", async () => {
  const { context, put } = await fixture();
  await put("legacy", "hello", { contentType: "image/png" });
  expect((await inspectLocalResource({ id: "legacy", kind: "resource" }, context)).status).toBe("unverifiable");
  context.getIntegrity = async () => ({ byteSize: 5, sha256: null });
  expect((await inspectLocalResource({ id: "legacy", kind: "resource" }, context)).status).toBe("size-verified");
  expect(JSON.parse(await readFile(join(context.cacheDirectory, "legacy.json"), "utf8"))).toEqual({ contentType: "image/png" });
});

test("inspection distinguishes damaged bytes, staged data and uploaded staged aliases", async () => {
  const { context, put } = await fixture();
  await put("short", "x", { byteSize: 2 });
  await put("corrupt", "x", { byteSize: 1, sha256: "0".repeat(64) });
  await put("staged_1", "hello", { id: "staged_1", size: 5 }, "staged");
  await writeFile(join(context.stagedDirectory, "alias.json"), JSON.stringify({ id: "alias", resourceId: "corrupt" }));
  expect((await inspectLocalResource({ id: "short", kind: "resource" }, context)).status).toBe("size-mismatch");
  expect((await inspectLocalResource({ id: "corrupt", kind: "resource" }, context)).status).toBe("checksum-mismatch");
  expect((await inspectLocalResource({ id: "staged_1", kind: "staged" }, context)).status).toBe("staged");
  expect((await inspectLocalResource({ id: "alias", kind: "staged" }, context)).status).toBe("checksum-mismatch");
});

test("mismatched staged metadata cannot redirect an inspection to another resource", async () => {
  const { context, put } = await fixture();
  await put("unrelated", "x", { byteSize: 1, sha256: "0".repeat(64) });
  await writeFile(join(context.stagedDirectory, "staged_1.json"), JSON.stringify({ id: "other", resourceId: "unrelated" }));
  expect((await inspectLocalResource({ id: "staged_1", kind: "staged" }, context)).status).toBe("missing");
});

test("invalid resource IDs and request budgets are rejected", async () => {
  const { context } = await fixture();
  await expect(inspectLocalResource({ id: "../outside", kind: "resource" }, context)).rejects.toThrow("Invalid resource");
  let handle;
  registerResourceIntegrityIpc({ handle: (_channel, fn) => { handle = fn; } }, { authorize: () => {}, getContext: () => context });
  await expect(handle({ sender: {} }, Array.from({ length: 257 }, () => ({ id: "ok", kind: "resource" })))).rejects.toThrow("Invalid resource inspection");
});

test("IPC authorizes the sender and rejects results from a changed instance", async () => {
  const { context } = await fixture();
  let handle;
  let scope = "before";
  const dependencies = {
    authorize: event => { if (!event.allowed) throw new Error("Forbidden"); },
    getContext: () => ({ ...context, key: scope }),
  };
  registerResourceIntegrityIpc({ handle: (_channel, fn) => { handle = fn; } }, dependencies);
  await expect(handle({ sender: {}, allowed: false }, [])).rejects.toThrow("Forbidden");
  const pending = handle({ sender: {}, allowed: true }, [{ id: "resource_1", kind: "resource" }]);
  scope = "after";
  await expect(pending).rejects.toThrow("target changed");
});
