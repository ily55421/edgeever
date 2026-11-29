import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

for (const offlineDesktop of [false, true]) {
test(`startup refresh and queued sync remain live (offline desktop: ${offlineDesktop})`, () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./workspace-sync-lifecycle.fixture.mjs", import.meta.url)), ...(offlineDesktop ? ["--offline-desktop"] : [])], {
    cwd: fileURLToPath(new URL("../../../../", import.meta.url)), encoding: "utf8",
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("workspace lifecycle request budget passed");
});
}
