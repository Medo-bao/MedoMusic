const { readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const source = path.resolve(root, "src");

// A classic script sees its own lexical scope and earlier scripts. Resolve
// shadowed names such as local parameters before checking the load order.
function scriptSymbols(code) {
  const ast = require("espree").parse(code, { ecmaVersion: "latest", sourceType: "script", range: true });
  const { globalScope } = require("eslint-scope").analyze(ast, { ecmaVersion: 2024, sourceType: "script", optimistic: true });
  return {
    declared: new Set(globalScope.variables.map(variable => variable.name)),
    required: new Set(globalScope.through.map(ref => ref.identifier.name))
  };
}

function checkScriptOrder(scripts, symbols, errors, contracts) {
  const order = new Map(scripts.map((file, index) => [file, index]));
  const owners = new Map();
  for (const [file, { declared }] of symbols) {
    for (const name of declared) {
      if (owners.has(name)) errors.push(file + " redeclares " + name + " from " + owners.get(name));
      owners.set(name, file);
    }
  }
  // Every static renderer reference must point backwards, including callbacks
  // and shared constants. This rules out cycles of any length without loading the app.
  for (const file of scripts) {
    for (const name of symbols.get(file)?.required || []) {
      const provider = owners.get(name);
      if (provider && contracts && !contracts[provider].includes(name)) {
        errors.push(file + " uses undeclared export " + name + " from " + provider);
      }
      if (order.get(provider) > order.get(file)) {
        errors.push(file + " uses " + name + " from a later script " + provider);
      }
    }
  }
}

function checkStateOwners(types, writes, errors) {
  const shape = types.match(/interface AppStateShape \{([\s\S]*?)\r?\n\}/)?.[1];
  if (!shape) { errors.push("Missing AppStateShape in src/types.d.ts"); return; }
  const fields = new Map(Array.from(shape.matchAll(/^  (readonly )?(\w+)\??:/gm), match => [match[2], Boolean(match[1])]));
  const owned = new Set(Object.values(writes).flat());
  for (const path of owned) {
    if (!fields.has(path.split(".")[0])) errors.push("Writer refers to unknown AppState field " + path);
  }
  for (const [field, readonly] of fields) {
    if (!readonly && !owned.has(field)) errors.push("Missing writer for AppState." + field);
  }
}

// Each request has one matching handler. Notifications can have multiple
// senders, but both ends must agree on a named channel.
function checkIpcChannels(sources, errors) {
  const { parse, VisitorKeys } = require("espree");
  const handlers = new Map();
  const requests = new Map();
  const broadcasts = new Set();
  const subscriptions = new Set();
  for (const [file, code] of sources) {
    if (!/\b(?:ipcMain|ipcRenderer|subscribeIpc|webContents)\b/.test(code)) continue;
    visit(parse(code, { ecmaVersion: "latest", sourceType: file.endsWith(".mjs") ? "module" : "script" }));

    function visit(node) {
      if (!node) return;
      if (node.type === "CallExpression") {
        const { object, property, name } = node.callee;
        const method = property?.name;
        const main = object?.name === "ipcMain" && ["handle", "on"].includes(method);
        const request = object?.name === "ipcRenderer" && ["invoke", "send", "sendSync"].includes(method);
        const broadcast = method === "send" && (["webContents", "sender"].includes(object?.property?.name) || object?.name === "webContents");
        if (main || request || broadcast || name === "subscribeIpc") {
          const channel = node.arguments[0]?.value;
          if (typeof channel !== "string" || !channel) errors.push(file + ": expected literal IPC channel for " + (name || method));
          else if (broadcast) broadcasts.add(channel);
          else if (name === "subscribeIpc") subscriptions.add(channel);
          else {
            const targets = main ? handlers : requests;
            const kind = method === "handle" || method === "invoke" ? "handle" : "on";
            if (targets.has(channel) && (main || targets.get(channel) !== kind)) errors.push(file + ": conflicting IPC registration " + channel);
            else targets.set(channel, kind);
          }
        }
      }
      for (const key of VisitorKeys[node.type]) {
        const child = node[key];
        if (Array.isArray(child)) child.forEach(visit);
        else visit(child);
      }
    }
  }
  for (const channel of new Set([...handlers.keys(), ...requests.keys()])) {
    if (handlers.get(channel) !== requests.get(channel)) errors.push("IPC " + channel + ": preload expects " +
      (requests.get(channel) || "no handler") + ", main provides " + (handlers.get(channel) || "no handler"));
  }
  for (const channel of broadcasts) if (!subscriptions.has(channel)) errors.push("IPC notification without listener: " + channel);
  for (const channel of subscriptions) if (!broadcasts.has(channel)) errors.push("IPC notification without sender: " + channel);
}

function checkRendererContracts(files, contracts, writes) {
  const errors = [];
  const html = readFileSync(path.join(source, "index.html"), "utf8");
  checkIpcChannels(files.map(file => [file, readFileSync(path.join(source, file), "utf8")]), errors);
  const actions = Array.from(html.matchAll(/\bdata-shortcut="([^"]+)"/g), match => match[1]);
  const expectedActions = require("../src/shortcut-keys").definitions.map(item => item.type);
  if (actions.join() !== expectedActions.join()) errors.push("Shortcut settings must match shortcut-keys.js definitions");
  const scripts = Array.from(html.matchAll(/<script\s+defer\s+src="\.\/([\w-]+\.js)"/g), match => match[1])
    .filter(file => file.startsWith("renderer") || Object.hasOwn(contracts, "src/" + file));
  const expected = files.filter(file => /^renderer(?:-[\w-]+)?\.js$/.test(file));
  for (const file of new Set([...expected, ...scripts, ...Object.keys(contracts).map(file => path.basename(file))])) {
    const key = "src/" + file;
    if (scripts.filter(name => name === file).length !== 1) errors.push(key + " must load exactly once as a classic deferred script");
    if (!Object.hasOwn(contracts, key)) errors.push(key + " is missing from RENDERER_SCRIPT_EXPORTS");
  }
  const symbols = new Map();
  for (const [file, exportsList] of Object.entries(contracts)) {
    const info = scriptSymbols(readFileSync(path.join(root, file), "utf8"));
    symbols.set(file, info);
    for (const symbol of exportsList) {
      if (!info.declared.has(symbol)) errors.push(file + ": missing top-level declaration '" + symbol + "'");
    }
  }
  checkScriptOrder(scripts.map(file => "src/" + file), symbols, errors, contracts);

  // Keep the typed, literal #id selectors tied to real controls in both windows.
  const pages = html + "\n" + readFileSync(path.join(source, "lyrics.html"), "utf8");
  const tags = new Map(Array.from(pages.matchAll(/<([\w-]+)\b[^>]*?\sid=["']([^"']+)["']/g), match => [match[2], match[1]]));
  const types = readFileSync(path.join(source, "types.d.ts"), "utf8");
  checkStateOwners(types, writes, errors);
  const selectors = types.match(/interface MedoSelectors \{([\s\S]*?)\r?\n\}/)?.[1];
  if (!selectors) errors.push("Missing MedoSelectors in src/types.d.ts");
  for (const [, tag, choices] of (selectors || "").matchAll(/^  (\w+):([^;]+);/gm)) {
    for (const [, id] of choices.matchAll(/"#([\w-]+)"/g)) {
      if (tags.get(id) !== tag) errors.push("#" + id + " must be a <" + tag + "> according to src/types.d.ts");
    }
  }
  if (errors.length) throw new Error("Renderer contract check failed:\n" + errors.join("\n"));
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

  const { RENDERER_SCRIPT_EXPORTS, RENDERER_STATE_WRITES } = await import(pathToFileURL(path.join(root, "eslint.config.mjs")).href);
  checkRendererContracts(files, RENDERER_SCRIPT_EXPORTS, RENDERER_STATE_WRITES);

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
  const typecheck = spawnSync(process.execPath, [tscEntry, "-p", path.join(root, "tsconfig.json"), "--listFiles", "--pretty", "false"],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (typecheck.error) throw typecheck.error;
  const lines = typecheck.stdout.split(/\r?\n/);
  if (typecheck.status !== 0) {
    // Keep diagnostics readable even when --listFiles prints every Node declaration.
    const diagnostics = lines.filter(line => !path.isAbsolute(line) || !require("node:fs").existsSync(line));
    console.error(diagnostics.join("\n"), typecheck.stderr);
    process.exit(typecheck.status ?? 1);
  }
  const checked = new Set(lines.map(line => path.normalize(line)));
  const skipped = files.filter(file => !checked.has(path.join(source, file)));
  if (skipped.length) throw new Error("TypeScript skipped runtime scripts: " + skipped.join(", "));

  console.log(`Checked ${files.length} JavaScript source files (syntax + ESLint no-undef/state ownership + renderer contracts & dependency order + tsc coverage).`);
}

module.exports = { scriptSymbols, checkScriptOrder, checkStateOwners, checkIpcChannels };

if (require.main === module) main().catch((error) => {
  console.error(error);
  process.exit(1);
});
