const fs = require("node:fs/promises");
const path = require("node:path");

// extraResources excludes its inputs from app.asar. Keep both the in-app
// license references and a readable copy next to the installed archive.
module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== "win32") return;
  const root = packager.projectDir;
  // A local Electron distribution may still contain its sample application.
  await fs.rm(path.join(appOutDir, "resources", "default_app.asar"), { force: true });
  const output = path.join(appOutDir, "resources", "licenses");
  await fs.cp(path.join(root, "src", "licenses"), output, { recursive: true });
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    await fs.copyFile(path.join(root, name), path.join(output, name));
  }
};
