import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER_SPEC_OWNERS, validateBrowserSpecOwnership } from "./browser-spec-ownership.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

describe("browser E2E spec ownership", () => {
  test("every discovered spec has exactly one concrete or nightly wildcard owner", () => {
    const result = validateBrowserSpecOwnership({ root });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.assignments.size).toBeGreaterThanOrEqual(Object.values(BROWSER_SPEC_OWNERS).flat().filter((spec) => spec !== "*").length);
    expect(result.assignments.get("markdown-loss-confirmation.spec.ts")).toBe("browser-tests.core-editor-media");
    expect(result.assignments.get("local-list-cache.spec.ts")).toBe("browser-tests.core-editor-media");
  });

  test("core browser workflow owns image, restore, recovery and Markdown preview specs", () => {
    const workflow = readFileSync(`${root}/.github/workflows/browser-tests.yml`, "utf8");
    for (const spec of BROWSER_SPEC_OWNERS["browser-tests.core-editor-media"]) {
      expect(workflow).toContain(spec);
    }
    expect(workflow).toContain("bun run verify:browser-spec-ownership");
    expect(workflow).toContain("browser-tests.full-e2e-nightly");
    expect(workflow).toContain("bun run test:e2e --project=chromium --retries=0");
  });

  test("fails when a newly discovered E2E spec has no CI owner and covers it with nightly wildcard", () => {
    const fixture = mkdtempSync(join(tmpdir(), "edgeever-spec-owners-"));
    try {
      const e2e = join(fixture, "tests", "e2e");
      mkdirSync(e2e, { recursive: true });
      writeFileSync(join(e2e, "owned.spec.ts"), "");
      writeFileSync(join(e2e, "new-spec-without-owner.spec.ts"), "");
      const explicit = { core: ["owned.spec.ts"] };
      const missingOwner = validateBrowserSpecOwnership({ root: fixture, owners: explicit });
      expect(missingOwner.ok).toBe(false);
      expect(missingOwner.errors).toContain("new-spec-without-owner.spec.ts has no E2E run owner");

      const covered = validateBrowserSpecOwnership({
        root: fixture,
        owners: { ...explicit, "browser-tests.full-e2e-nightly": ["*"] },
      });
      expect(covered.ok).toBe(true);
      expect(covered.assignments.get("new-spec-without-owner.spec.ts")).toBe("browser-tests.full-e2e-nightly");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  test("reports missing and multiply owned explicit assignments", () => {
    const result = validateBrowserSpecOwnership({
      root,
      owners: {
        first: ["editor-mode-shortcut.spec.ts", "missing.spec.ts"],
        second: ["editor-mode-shortcut.spec.ts"],
        "browser-tests.full-e2e-nightly": ["*"],
      },
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("editor-mode-shortcut.spec.ts has multiple owners: first, second");
    expect(result.errors).toContain("first references a missing E2E spec: missing.spec.ts");
  });
});
