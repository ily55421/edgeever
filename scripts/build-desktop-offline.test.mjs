import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "bun:test";
import { buildDesktopOffline, offlineBuildSteps } from "./build-desktop-offline.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = join(root, "apps", "desktop");
const desktopRequire = createRequire(join(desktop, "package.json"));
const builderRequire = createRequire(desktopRequire.resolve("electron-builder/package.json"));
const { getConfig, validateConfiguration } = builderRequire("app-builder-lib/out/util/config/config.js");
const { DebugLogger } = builderRequire("builder-util");
const base = await getConfig(desktop, "electron-builder.yml");
const offline = await getConfig(desktop, "electron-builder.offline.cjs");

const fixture = mkdtempSync(join(tmpdir(), "edgeever-offline-build-"));
mkdirSync(join(fixture, "scripts"));
writeFileSync(join(fixture, "scripts", "offline-server.mjs"), "// Build runner fixture; never executed.\n");
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

describe("Offline desktop packaging configuration", () => {
  test("loads through the real builder and passes its schema validation", async () => {
    await validateConfiguration(offline, new DebugLogger(false));
    expect(offline.appId).toBe("org.edgeever.offline");
    expect(offline.productName).toBe("EdgeEver Offline");
    expect(offline.executableName).toBe("EdgeEver Offline");
    expect(offline.extraMetadata).toEqual({ edgeeverOffline: true, name: "edgeever-offline" });
    expect(offline.directories.output).toBe("../../release/desktop-offline");
    expect(offline.win.target).toEqual(["nsis"]);
    expect(offline.win.artifactName).toBe("EdgeEver-Offline-${version}-windows-${arch}.exe");
  });

  test("retains every inherited resource while replacing the Web build and adding the backend", () => {
    const expected = structuredClone(base.extraResources);
    const web = expected.find(resource => resource.to === "web");
    expect(web.from).toBe("../web/dist");
    web.from = "../web/dist-offline";
    expected.push({
      from: "../../release/offline-server/edgeever-server.exe",
      to: "offline-server/edgeever-server.exe",
    });
    expect(offline.extraResources).toEqual(expected);
    expect(offline.files).toEqual(base.files);
    expect(offline.beforePack).toBe(base.beforePack);
    expect(offline.beforePack).toBe("./scripts/prepare-backup-worker.cjs");
  });

  test("isolates publishing, associations and custom installer registry hooks", () => {
    expect(offline.publish).toBeNull();
    expect(offline.protocols).toEqual([]);
    expect(offline.fileAssociations).toEqual([]);
    expect(offline.nsis).toEqual({ ...base.nsis, include: "nsis/offline-installer.nsh" });
    const include = readFileSync(join(desktop, offline.nsis.include), "utf8");
    expect(include).not.toMatch(/\b(?:WriteReg\w*|DeleteReg\w*)\b|^\s*!include/im);
    expect(base.appId).toBe("org.edgeever.desktop");
    expect(base.publish.provider).toBe("github");
    expect(base.protocols[0].schemes).toContain("edgeever");
    expect(base.fileAssociations.length).toBeGreaterThan(0);
    expect(base.nsis.include).toBe("nsis/installer.nsh");
  });
});

describe("Offline desktop build command", () => {
  test("uses separate renderer output, a compiled Windows backend, and an explicit no-publish package step", () => {
    const steps = offlineBuildSteps(root, "bun");
    expect(steps).toHaveLength(5);
    expect(steps[0].args).toEqual(["run", "prepare:desktop:icons"]);
    expect(steps[1].args).toEqual(["run", "build:web", "--outDir", join(root, "apps", "web", "dist-offline")]);
    expect(isAbsolute(steps[1].args.at(-1))).toBe(true);
    expect(steps[2].args).toEqual(["run", "build:desktop:sidecar"]);
    expect(steps[3].args).toEqual([
      "build", join(root, "scripts", "offline-server.mjs"),
      "--compile", "--target=bun-windows-x64",
      "--outfile", join(root, "release", "offline-server", "edgeever-server.exe"),
    ]);
    expect(steps[4].args).toEqual([
      "run", "--cwd", desktop, "electron-builder",
      "--config", join(desktop, "electron-builder.offline.cjs"),
      "--win", "nsis", "--x64", "--publish", "never",
    ]);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts["build:desktop:offline"]).toBe("bun scripts/build-desktop-offline.mjs");
  });

  test("sets desktop renderer mode for the entire pipeline without changing caller environment", () => {
    const calls = [];
    const environment = { EDGE_EVER_DESKTOP_BUILD: "0", WIN_CSC_LINK: "", CSC_KEY_PASSWORD: "" };
    buildDesktopOffline({
      root: fixture, platform: "win32", arch: "x64", environment,
      run: (...args) => { calls.push(args); return { status: 0 }; },
    });
    expect(calls).toHaveLength(5);
    for (const [, , options] of calls) {
      expect(options.cwd).toBe(fixture);
      expect(options.env.EDGE_EVER_DESKTOP_BUILD).toBe("1");
      expect(options.env.CSC_IDENTITY_AUTO_DISCOVERY).toBe("false");
      expect(options.env.WIN_CSC_LINK).toBeUndefined();
      expect(options.env.CSC_KEY_PASSWORD).toBeUndefined();
    }
    expect(environment.EDGE_EVER_DESKTOP_BUILD).toBe("0");
    expect(environment.WIN_CSC_LINK).toBe("");
  });

  test("refuses to start without a backend source or a native Windows x64 build host", () => {
    const run = () => { throw new Error("A real build must never run in this test"); };
    expect(() => buildDesktopOffline({ root: join(fixture, "missing"), platform: "win32", arch: "x64", run }))
      .toThrow("Offline backend is not ready");
    for (const [platform, arch] of [["linux", "x64"], ["darwin", "arm64"], ["win32", "arm64"]]) {
      expect(() => buildDesktopOffline({ root: fixture, platform, arch, run })).toThrow("Windows x64");
    }
  });

  test("stops after a failed prerequisite and never reaches compilation or packaging", () => {
    const calls = [];
    expect(() => buildDesktopOffline({
      root: fixture, platform: "win32", arch: "x64", environment: {},
      run: (_command, args) => { calls.push(args); return { status: calls.length === 2 ? 1 : 0 }; },
    })).toThrow("Build isolated Offline renderer failed (exit 1)");
    expect(calls).toHaveLength(2);
  });
});
