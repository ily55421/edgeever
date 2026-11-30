import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("real export hooks preserve confirmation snapshots and dispose preopened PDF windows", () => {
  // Module mocks cover only export output boundaries and must not leak into the
  // rest of the Bun suite (including note-print and HTML export unit tests).
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./editor-resource-export.fixture.mjs", import.meta.url))], {
    cwd: fileURLToPath(new URL("../../../../../", import.meta.url)),
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("export confirmation lifecycle passed (30 cases)");
}, 25_000);
