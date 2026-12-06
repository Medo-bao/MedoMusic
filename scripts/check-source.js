const { readdirSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const source = path.resolve(__dirname, "../src");
const files = readdirSync(source, { recursive: true }).filter(file => file.endsWith(".js")).sort();
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", path.join(source, file)], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log("Checked " + files.length + " JavaScript source files.");
