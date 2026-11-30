import { readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const BROWSER_SPEC_OWNERS = Object.freeze({
  "browser-tests.notebook-appearance": Object.freeze([
    "notebook-appearance.spec.ts",
    "memo-sort-preference.spec.ts",
    "note-focus-shortcuts.spec.ts",
    "ai-model-output-budgets.spec.ts",
    "memo-list-density.spec.ts",
    "memo-startup-selection.spec.ts",
  ]),
  "browser-tests.editor-sync-races": Object.freeze([
    "memo-sync-race.spec.ts",
    "infographic-sync-race.spec.ts",
  ]),
  "browser-tests.core-editor-media": Object.freeze([
    "chunked-table-backup.spec.ts",
    "editor-mode-shortcut.spec.ts",
    "image-alignment.spec.ts",
    "image-gallery-deletion.spec.ts",
    "local-list-cache.spec.ts",
    "local-storage-recovery.spec.ts",
    "markdown-image-paste.spec.ts",
    "markdown-loss-confirmation.spec.ts",
  ]),
  "browser-tests.full-e2e-nightly": Object.freeze(["*"]),
});

const discoverSpecs = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name);
  if (entry.isDirectory()) return discoverSpecs(path);
  return entry.isFile() && entry.name.endsWith(".spec.ts") ? [path] : [];
});

export const validateBrowserSpecOwnership = ({ root = repositoryRoot, owners = BROWSER_SPEC_OWNERS } = {}) => {
  const e2eRoot = resolve(root, "tests", "e2e");
  const discovered = discoverSpecs(e2eRoot).map((path) => relative(e2eRoot, path).split(sep).join("/"));
  const assignments = new Map();
  const errors = [];
  const nightlyOwner = "browser-tests.full-e2e-nightly";
  const hasNightlyCatchAll = owners[nightlyOwner]?.includes("*") === true;

  for (const [owner, specs] of Object.entries(owners)) {
    if (!Array.isArray(specs) || specs.length === 0) errors.push(`${owner} has no assigned specs`);
    for (const spec of specs) {
      if (spec === "*") {
        if (owner !== nightlyOwner) errors.push(`${owner} cannot own a wildcard spec set`);
        continue;
      }
      if (typeof spec !== "string" || spec.includes("..") || spec.startsWith("/")) {
        errors.push(`${owner} has an invalid spec path: ${spec}`);
        continue;
      }
      const previous = assignments.get(spec);
      if (previous) errors.push(`${spec} has multiple owners: ${previous}, ${owner}`);
      else assignments.set(spec, owner);
      if (!discovered.includes(spec)) errors.push(`${owner} references a missing E2E spec: ${spec}`);
    }
  }

  for (const spec of discovered) {
    if (assignments.has(spec)) continue;
    if (hasNightlyCatchAll) assignments.set(spec, nightlyOwner);
    else errors.push(`${spec} has no E2E run owner`);
  }

  for (const spec of assignments.keys()) {
    const path = resolve(e2eRoot, spec);
    const relativePath = relative(e2eRoot, path);
    if (relativePath.startsWith(`..${sep}`) || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
      errors.push(`Invalid assigned E2E spec: ${spec}`);
    }
  }

  return { ok: errors.length === 0, errors, assignments };
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = validateBrowserSpecOwnership();
  if (!result.ok) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else if (process.argv[2] === "--list") {
    const owner = process.argv[3];
    const specs = [...result.assignments]
      .filter(([, assignedOwner]) => assignedOwner === owner)
      .map(([spec]) => spec)
      .sort();
    if (!owner || !(owner in BROWSER_SPEC_OWNERS)) {
      console.error(`Unknown browser E2E owner: ${owner ?? "(missing)"}`);
      process.exitCode = 1;
    } else if (specs.length === 0) {
      console.error(`Browser E2E owner has no assigned specs: ${owner}`);
      process.exitCode = 1;
    } else {
      console.log(specs.map((spec) => `tests/e2e/${spec}`).join("\n"));
    }
  } else {
    console.log(`Validated ${result.assignments.size} E2E specs with exactly one runnable CI owner.`);
  }
}
