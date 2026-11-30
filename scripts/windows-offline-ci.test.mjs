import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { runWindowsOfflineCi, windowsOfflineCiCommands } from "./windows-offline-ci.mjs";

const fixture = mkdtempSync(join(tmpdir(), "edgeever-windows-offline-ci-"));
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

describe("Windows Offline CI command ownership", () => {
  test("runs package build, preflight, full verifier, then timestamp-gated deterministic image acceptance", () => {
    const commands = windowsOfflineCiCommands({
      bun: "bun-fixture",
      node: "node-fixture",
      executablePath: "fixture.exe",
      buildNotBefore: "2026-10-31T03:00:00.000Z",
      network: "stub",
      evidenceRoot: "artifacts",
    });

    expect(commands.map(({ phase }) => phase)).toEqual(["build", "preflight", "full", "images"]);
    expect(commands[0]).toMatchObject({ command: "bun-fixture", args: ["run", "build:desktop:offline"] });
    expect(commands[1].args).toEqual(["scripts/verify-desktop-offline.mjs", "fixture.exe", "--preflight-only"]);
    expect(commands[2].args).toEqual(["scripts/verify-desktop-offline.mjs", "fixture.exe"]);
    expect(commands[3].args).toContain("--build-not-before");
    expect(commands[3].args).toContain("2026-10-31T03:00:00.000Z");
    expect(commands[3].args).toContain("stub");
    expect(commands[3].args).toContain("artifacts");
    expect(() => windowsOfflineCiCommands({ buildNotBefore: "invalid" })).toThrow();
    expect(windowsOfflineCiCommands({ buildNotBefore: "2026-10-31T03:00:00.000Z", network: "both", evidenceRoot: "artifacts" })[3].args).toContain("both");
    expect(() => windowsOfflineCiCommands({ buildNotBefore: "2026-10-31T03:00:00.000Z", network: "real" })).toThrow();
  });

  test("runs under isolated Windows x64 CI identity and retains preflight/full JSON evidence", () => {
    const root = join(fixture, "repo");
    const evidenceRoot = join(fixture, "evidence");
    const preflightEvidence = join(fixture, "preflight-run");
    const fullEvidence = join(fixture, "full-run");
    mkdirSync(root);
    mkdirSync(preflightEvidence);
    mkdirSync(fullEvidence);
    writeFileSync(join(preflightEvidence, "results.json"), JSON.stringify({ ok: true, preflightOnly: true }));
    writeFileSync(join(fullEvidence, "results.json"), JSON.stringify({ ok: true, preflightOnly: false }));
    const calls = [];
    const result = runWindowsOfflineCi({
      root,
      platform: "win32",
      arch: "x64",
      executablePath: "offline-fixture.exe",
      buildNotBefore: "2026-10-31T03:00:00.000Z",
      evidenceRoot,
      environment: { CSC_LINK: "secret-path", CSC_KEY_PASSWORD: "secret", WIN_CSC_LINK: "secret-path" },
      log: () => {},
      run: (command, args, options) => {
        calls.push({ command, args, options });
        if (args.includes("--preflight-only")) return { status: 0, stdout: `Evidence: ${preflightEvidence}\n`, stderr: "" };
        if (args.some(arg => arg.endsWith("verify-desktop-offline.mjs"))) return { status: 0, stdout: `Evidence: ${fullEvidence}\n`, stderr: "" };
        return { status: 0, stdout: "", stderr: "" };
      },
    });

    expect(result).toMatchObject({ ok: true, failures: [] });
    expect(calls).toHaveLength(4);
    expect(calls[0].options.env).toMatchObject({
      CSC_LINK: "",
      CSC_KEY_PASSWORD: "",
      WIN_CSC_LINK: "",
      WIN_CSC_KEY_PASSWORD: "",
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
    });
    expect(JSON.parse(readFileSync(join(evidenceRoot, "preflight", "results.json"), "utf8"))).toMatchObject({ preflightOnly: true });
    expect(JSON.parse(readFileSync(join(evidenceRoot, "full", "results.json"), "utf8"))).toMatchObject({ preflightOnly: false });
    expect(calls[3].args).toContain("stub");
  });

  test("refuses to run on non-Windows hosts", () => {
    expect(() => runWindowsOfflineCi({ platform: "linux", arch: "x64", evidenceRoot: join(fixture, "not-run") })).toThrow("Windows x64 host");
  });
});
