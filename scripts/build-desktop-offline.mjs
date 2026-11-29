import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function offlineBuildSteps(root = repositoryRoot, bun = process.execPath) {
  const desktop = join(root, "apps", "desktop");
  return [
    { name: "Prepare desktop icons", command: bun, args: ["run", "prepare:desktop:icons"] },
    {
      name: "Build isolated Offline renderer",
      command: bun,
      args: ["run", "build:web", "--outDir", join(root, "apps", "web", "dist-offline")],
    },
    { name: "Build Rust sidecar", command: bun, args: ["run", "build:desktop:sidecar"] },
    {
      name: "Compile Offline backend",
      command: bun,
      args: [
        "build", join(root, "scripts", "offline-server.mjs"),
        "--compile", "--target=bun-windows-x64",
        "--outfile", join(root, "release", "offline-server", "edgeever-server.exe"),
      ],
    },
    {
      name: "Package Offline Windows x64 installer",
      command: bun,
      args: [
        "run", "--cwd", desktop, "electron-builder",
        "--config", join(desktop, "electron-builder.offline.cjs"),
        "--win", "nsis", "--x64", "--publish", "never",
      ],
    },
  ];
}

export function buildDesktopOffline({
  root = repositoryRoot,
  platform = process.platform,
  arch = process.arch,
  environment = process.env,
  run = spawnSync,
} = {}) {
  // The inherited resource path expects a native Windows x64 Rust executable.
  if (platform !== "win32" || arch !== "x64") {
    throw new Error("The Offline installer must be built on Windows x64 (including the native Rust sidecar).");
  }
  const source = join(root, "scripts", "offline-server.mjs");
  if (!statSync(source, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Offline backend is not ready: missing ${source}. Finish the backend before building.`);
  }

  const env = { ...environment, EDGE_EVER_DESKTOP_BUILD: "1" };
  // Match the standard builder's handling of unset optional signing settings.
  for (const key of ["CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD"]) {
    if (!env[key]) delete env[key];
  }
  env.CSC_IDENTITY_AUTO_DISCOVERY ||= "false";

  mkdirSync(join(root, "release", "offline-server"), { recursive: true });
  for (const step of offlineBuildSteps(root)) {
    console.log(`[desktop-offline] ${step.name}`);
    const result = run(step.command, step.args, { cwd: root, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${step.name} failed (${result.signal || `exit ${result.status ?? "unknown"}`}).`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length > 2) {
    throw new Error("build:desktop:offline does not accept overrides; publishing is always disabled.");
  }
  buildDesktopOffline();
}
