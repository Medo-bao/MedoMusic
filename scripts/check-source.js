const { readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const source = path.resolve(root, "src");

function collectTopLevelDeclarations(filePath) {
  const espree = require("espree");
  const code = readFileSync(filePath, "utf8");
  const ast = espree.parse(code, { ecmaVersion: "latest", sourceType: "script" });
  const declared = new Set();
  for (const node of ast.body) {
    if (node.type === "FunctionDeclaration" && node.id?.name) {
      declared.add(node.id.name);
    } else if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations) {
        if (declarator.id?.type === "Identifier") declared.add(declarator.id.name);
      }
    }
  }
  return declared;
}

async function main() {
  const files = readdirSync(source, { recursive: true })
    .filter((file) => file.endsWith(".js") || file.endsWith(".mjs"))
    .sort();

  for (const file of files) {
    const result = spawnSync(process.execPath, ["--check", path.join(source, file)], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }

  const { RENDERER_SCRIPT_EXPORTS } = await import(pathToFileURL(path.join(root, "eslint.config.mjs")).href);
  const missingExports = [];
  for (const [relativeFile, exportsList] of Object.entries(RENDERER_SCRIPT_EXPORTS)) {
    const declared = collectTopLevelDeclarations(path.join(root, relativeFile));
    for (const symbol of exportsList) {
      if (!declared.has(symbol)) missingExports.push(`${relativeFile}: missing top-level declaration '${symbol}'`);
    }
  }
  if (missingExports.length) {
    console.error("Cross-file renderer contract check failed:\n" + missingExports.join("\n"));
    process.exit(1);
  }

  const { ESLint } = require("eslint");
  const eslint = new ESLint({ cwd: root });
  const results = await eslint.lintFiles(["src/**/*.js", "src/**/*.mjs"]);
  const errors = results.reduce((sum, item) => sum + item.errorCount + item.fatalErrorCount, 0);
  if (errors > 0) {
    const formatter = await eslint.loadFormatter("stylish");
    console.error(formatter.format(results));
    process.exit(1);
  }

  const tscEntry = path.join(root, "node_modules", "typescript", "bin", "tsc");
  const typecheck = spawnSync(process.execPath, [tscEntry, "-p", path.join(root, "tsconfig.json")], { stdio: "inherit" });
  if (typecheck.error) throw typecheck.error;
  if (typecheck.status !== 0) process.exit(typecheck.status ?? 1);

  console.log(`Checked ${files.length} JavaScript source files (syntax + ESLint no-undef + cross-file contracts + tsc).`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
