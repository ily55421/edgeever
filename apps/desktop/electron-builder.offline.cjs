const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join } = require("node:path");

// Resolve the YAML parser already used by electron-builder, without adding a dependency.
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const appBuilderRequire = createRequire(builderRequire.resolve("app-builder-lib/package.json"));
const { load } = appBuilderRequire("js-yaml");
const base = load(readFileSync(join(__dirname, "electron-builder.yml"), "utf8"));

// Inherit in code: electron-builder's `extends` concatenates arrays, including
// empty protocols/fileAssociations, and would also package the standard Web build.
module.exports = {
  ...base,
  extends: null,
  appId: "org.edgeever.offline",
  productName: "EdgeEver Offline",
  executableName: "EdgeEver Offline",
  extraMetadata: { ...base.extraMetadata, edgeeverOffline: true, name: "edgeever-offline" },
  publish: null,
  protocols: [],
  fileAssociations: [],
  directories: { ...base.directories, output: "../../release/desktop-offline" },
  extraResources: [
    ...base.extraResources.map(resource => resource.to === "web"
      ? { ...resource, from: "../web/dist-offline" }
      : resource),
    {
      from: "../../release/offline-server/edgeever-server.exe",
      to: "offline-server/edgeever-server.exe",
    },
  ],
  win: { ...base.win, artifactName: "EdgeEver-Offline-${version}-windows-${arch}.exe" },
  nsis: { ...base.nsis, include: "nsis/offline-installer.nsh" },
};
