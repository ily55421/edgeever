import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const executable = join(repositoryRoot, "release", "desktop-offline", "win-unpacked", "EdgeEver Offline.exe");

export const windowsOfflineCiCommands = ({
  bun = "bun",
  node = "node",
  executablePath = executable,
  buildNotBefore,
  network = "stub",
  evidenceRoot,
} = {}) => {
  if (!buildNotBefore || !Number.isFinite(Date.parse(buildNotBefore))) {
    throw new Error("A valid build start timestamp is required for packaged image acceptance.");
  }
  if (!["stub", "both"].includes(network)) throw new Error("Image acceptance network must be stub or both.");

  return [
    { name: "Build the isolated Windows Offline package", command: bun, args: ["run", "build:desktop:offline"], phase: "build" },
    {
      name: "Preflight the packaged Windows Offline application",
      command: node,
      args: ["scripts/verify-desktop-offline.mjs", executablePath, "--preflight-only"],
      phase: "preflight",
    },
    {
      name: "Run full packaged Windows Offline verification",
      command: node,
      args: ["scripts/verify-desktop-offline.mjs", executablePath],
      phase: "full",
    },
    {
      name: `Run packaged image acceptance (${network})`,
      command: node,
      args: [
        "tests/desktop-offline-images.integration.mjs",
        "--executable", executablePath,
        "--build-not-before", buildNotBefore,
        "--network", network,
        "--evidence-root", evidenceRoot,
      ],
      phase: "images",
    },
  ];
};

const evidenceDirectoryFrom = (output) => {
  const matches = [...output.matchAll(/^Evidence:\s*(.+)\s*$/gm)];
  return matches.at(-1)?.[1]?.trim();
};

export const runWindowsOfflineCi = ({
  root = repositoryRoot,
  platform = process.platform,
  arch = process.arch,
  network = process.env.EDGE_EVER_OFFLINE_CI_NETWORK ?? "stub",
  evidenceRoot = process.env.EDGE_EVER_OFFLINE_CI_ARTIFACTS ?? join(tmpdir(), `edgeever-offline-ci-${Date.now()}`),
  buildNotBefore = process.env.EDGE_EVER_OFFLINE_CI_BUILD_NOT_BEFORE ?? new Date().toISOString(),
  executablePath = executable,
  bun = "bun",
  node = "node",
  environment = process.env,
  run = spawnSync,
  log = (value) => process.stdout.write(value),
} = {}) => {
  if (platform !== "win32" || arch !== "x64") {
    throw new Error("Windows Offline CI verification must run on a Windows x64 host.");
  }
  mkdirSync(evidenceRoot, { recursive: false });
  const commands = windowsOfflineCiCommands({ bun, node, executablePath, buildNotBefore, network, evidenceRoot });
  const failures = [];

  for (const step of commands) {
    log(`[windows-offline-ci] ${step.name}\n`);
    const result = run(step.command, step.args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...environment,
        CSC_IDENTITY_AUTO_DISCOVERY: "false",
        CSC_LINK: "",
        CSC_KEY_PASSWORD: "",
        WIN_CSC_LINK: "",
        WIN_CSC_KEY_PASSWORD: "",
      },
      maxBuffer: 32 * 1024 * 1024,
      stdio: "pipe",
      windowsHide: true,
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (output) log(output);

    if (step.phase === "preflight" || step.phase === "full") {
      const source = evidenceDirectoryFrom(output);
      if (source) {
        cpSync(source, join(evidenceRoot, step.phase), { recursive: true });
      } else {
        failures.push(`${step.phase}: verifier did not report its evidence directory`);
      }
    }
    if (result.error || result.status !== 0) {
      failures.push(`${step.name}: ${result.error?.message ?? `exit ${result.status ?? result.signal ?? "unknown"}`}`);
      if (step.phase === "build") break;
    }
  }

  return { ok: failures.length === 0, failures, evidenceRoot };
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = runWindowsOfflineCi();
    if (!result.ok) {
      console.error(result.failures.join("\n"));
      process.exitCode = 1;
    }
    console.log(`[windows-offline-ci] Evidence: ${result.evidenceRoot}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
