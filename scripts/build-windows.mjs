import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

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

await import(pathToFileURL(join(dirname(builderEntry), "../cli.js")));
