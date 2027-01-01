import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { exportWindows } from "./windows-release.mjs";

const require = createRequire(import.meta.url);
const builderEntry = require.resolve("electron-builder");
const appBuilderDir = dirname(createRequire(builderEntry).resolve("app-builder-lib"));
const { version } = JSON.parse(readFileSync(join(appBuilderDir, "../package.json"), "utf8"));

if (process.platform === "win32" && version === "27.0.0-alpha.17") {
  const load = relativePath => import(pathToFileURL(join(appBuilderDir, relativePath)));
  const { NsisTarget } = await load("targets/win/nsis/NsisTarget.js");
  const { nsisQuotePath } = await load("targets/win/nsis/nsisScriptGenerator.js");
  const { getMakeNsisPath } = await load("toolsets/nsis.js");
  const executeMakensis = NsisTarget.prototype.executeMakensis;

  // This alpha registers the compiler's own plugin directory a second time.
  // Keep any separate plugin directories supplied by the project or toolset.
  NsisTarget.prototype.executeMakensis = async function (defines, commands, script, options) {
    const { config, buildResourcesDir } = this.packager;
    const { env } = await getMakeNsisPath(config.toolsets?.nsis, buildResourcesDir, this.nsisToolsetOptions);
    if (env?.NSISDIR) {
      const architecture = this.isUnicodeEnabled ? "x86-unicode" : "x86-ansi";
      const plugins = nsisQuotePath(join(env.NSISDIR, "Plugins", architecture));
      const repeatedLine = "!addplugindir /" + architecture + " " + plugins;
      script = script.split("\n").filter(line => line !== repeatedLine).join("\n");
    }
    return executeMakensis.call(this, defines, commands, script, options);
  };
}

const hasElectronDistArg = process.argv.some(
  arg => arg === "--config.electronDist" || arg.startsWith("--config.electronDist=")
);
if (!hasElectronDistArg) {
  const localElectronCandidates = [
    resolve("node_modules", "electron", "dist"),
    resolve(".electron-dist")
  ];
  const localDist = localElectronCandidates.find(dir => existsSync(join(dir, "electron.exe")));
  if (localDist) {
    process.argv.push(`--config.electronDist=${localDist}`);
  }
}

// Keep custom output directories and prepackaged installer fixtures independent.
// Both npm run dist and the direct x64 NSIS command use the same staged export.
const argv = process.argv.slice(2);
const flag = "--config.directories.output";
const output = argv.findIndex(arg => arg === flag || arg.startsWith(flag + "="));
const separate = argv[output] === flag;
const custom = output < 0 ? null : resolve(separate ? argv[output + 1] : argv[output].slice(flag.length + 1)).toLowerCase();
const release = resolve("release").toLowerCase();
if (custom?.startsWith(release + sep)) throw new Error("Choose a build directory outside release.");
if ((custom && custom !== release) || argv.includes("--prepackaged") || argv.includes("--help") || argv.includes("--version")) {
  await import(pathToFileURL(join(dirname(builderEntry), "../cli.js")));
} else {
  if (custom) argv.splice(output, separate ? 2 : 1);
  exportWindows(argv);
}
