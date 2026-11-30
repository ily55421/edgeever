import { createHash } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isSafeResourceId } from "./resource-url.mjs";

const validSize = value => Number.isSafeInteger(value) && value >= 0;
const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);

/** Inspect only the requested local files. Never repair, fetch, or write metadata. */
export const inspectLocalResource = async (reference, context, assertCurrent = () => {}) => {
  const { id, kind } = reference;
  if (!isSafeResourceId(id) || !["resource", "staged"].includes(kind)) throw new Error("Invalid resource reference");
  assertCurrent();
  const directory = kind === "staged" ? context.stagedDirectory : context.cacheDirectory;
  let metadata;
  try { metadata = JSON.parse(await readFile(join(directory, `${id}.json`), "utf8")); }
  catch {}
  assertCurrent();
  const path = join(directory, `${id}.bin`);
  let file;
  try {
    file = await open(path, "r");
  } catch (error) {
    assertCurrent();
    if (error.code !== "ENOENT") return { id, kind, status: "unverifiable" };
    if (kind === "staged" && metadata?.id === id && isSafeResourceId(metadata?.resourceId)) {
      return { ...await inspectLocalResource({ id: metadata.resourceId, kind: "resource" }, context, assertCurrent), id, kind };
    }
    return { id, kind, status: kind === "staged" ? "missing" : "not-cached" };
  }
  try {
    const before = await file.stat();
    if (!before.isFile()) return { id, kind, status: "unverifiable" };
    let integrity = kind === "staged" && metadata?.id === id
      ? { byteSize: metadata.size, sha256: metadata.sha256 }
      : kind === "resource" ? metadata : null;
    if (kind === "resource" && (!validSize(integrity?.byteSize) || !validHash(integrity?.sha256))) {
      const catalog = await context.getIntegrity?.(id);
      if (catalog) integrity = catalog;
    }
    assertCurrent();
    if (!validSize(integrity?.byteSize)) return { id, kind, status: "unverifiable", byteSize: before.size };
    if (before.size !== integrity.byteSize) return { id, kind, status: "size-mismatch", byteSize: before.size };
    if (!validHash(integrity.sha256)) {
      return { id, kind, status: kind === "staged" ? "staged" : "size-verified", byteSize: before.size };
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let offset = 0;
    while (offset < before.size) {
      assertCurrent();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!bytesRead) return { id, kind, status: "unverifiable", byteSize: before.size };
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await file.stat();
    const current = await stat(path).catch(() => null);
    assertCurrent();
    if (!current || current.ino !== before.ino || current.size !== before.size || current.mtimeMs !== before.mtimeMs
      || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      return { id, kind, status: "unverifiable", byteSize: before.size };
    }
    return { id, kind, status: hash.digest("hex") === integrity.sha256.toLowerCase() ? "verified" : "checksum-mismatch", byteSize: before.size };
  } finally { await file.close(); }
};

export const registerResourceIntegrityIpc = (ipcMain, { authorize, getContext }) => {
  const active = new WeakSet();
  ipcMain.handle("desktop:inspect-resources", async (event, references) => {
    authorize(event);
    if (!Array.isArray(references) || references.length > 256 || references.some(reference => !reference
      || !isSafeResourceId(reference.id) || !["resource", "staged"].includes(reference.kind))) {
      throw new Error("Invalid resource inspection request");
    }
    if (active.has(event.sender)) throw new Error("Resource inspection already running");
    const context = getContext();
    const assertCurrent = () => {
      authorize(event);
      if (context.key !== getContext().key) throw new Error("The resource inspection target changed");
    };
    active.add(event.sender);
    try {
      const results = [];
      const seen = new Set();
      for (const reference of references) {
        const key = `${reference.kind}:${reference.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(await inspectLocalResource(reference, context, assertCurrent));
      }
      assertCurrent();
      return { results, checkedCount: results.length };
    } finally { active.delete(event.sender); }
  });
};
