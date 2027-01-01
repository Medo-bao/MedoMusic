import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractFile, listPackage } from "@electron/asar";

const unpacked = "win-unpacked";
const executable = path.join(unpacked, "MedoMusic.exe");
const archive = path.join(unpacked, "resources", "app.asar");
const setup = /^MedoMusic-Setup-\d+\.\d+\.\d+-x64\.exe$/i;
const diagnostics = ["builder-debug.yml", "builder-effective-config.yaml"];

function directory(folder) {
  const stat = fs.lstatSync(folder);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink() && !path.relative(folder, fs.realpathSync(folder)),
    "Expected a local build directory: " + folder);
}

function checkOutput(folder) {
  directory(folder);
  const entries = fs.readdirSync(folder, { recursive: true, withFileTypes: true });
  const names = new Set();
  for (const entry of entries) {
    assert.ok(entry.isFile() || entry.isDirectory(), "Unexpected link or device in " + folder);
    names.add(path.relative(folder, path.join(entry.parentPath, entry.name)));
  }
  if (names.size) {
    assert.ok(names.has(executable) && names.has(archive) && [...names].some(name => setup.test(name)),
      "Unrecognized release directory: " + folder);
  }
  return names;
}

function checkIdle(folder) {
  if (process.platform !== "win32") return;
  const running = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-Process | Where-Object { $_.ProcessName -eq 'MedoMusic' -and $_.Path -eq $env:MEDO_RELEASE_EXE } | Select-Object -ExpandProperty Id"
  ], { windowsHide: true, encoding: "utf8", env: { ...process.env, MEDO_RELEASE_EXE: path.join(folder, executable) } });
  if (running.trim()) throw new Error("请先关闭从 release/win-unpacked 运行的 MedoMusic，旧版本已保留。");
}

// Keep both renames on the same volume. Never delete a previous release on
// failure, even if another process prevents restoring its original name.
export function stagedRelease(root, build, verify) {
  const live = path.join(root, "release");
  const out = path.join(root, "out");
  directory(root);
  if (fs.existsSync(live)) checkIdle(live);
  const created = !fs.existsSync(out);
  if (created) fs.mkdirSync(out);
  directory(out);
  const job = fs.mkdtempSync(path.join(out, "windows-"));
  const next = path.join(job, "candidate");
  const previous = path.join(job, "previous");
  try {
    build(next);
    const files = checkOutput(next);
    assert.ok(files.size, "Empty build");
    for (const name of diagnostics) {
      if (files.delete(name)) fs.unlinkSync(path.join(next, name));
    }
    verify(next);
    if (fs.existsSync(live)) {
      for (const name of checkOutput(live)) {
        assert.ok(files.has(name) || diagnostics.includes(name) || setup.test(name) ||
          (name.endsWith(".blockmap") && setup.test(name.slice(0, -9))),
          "Unmanaged release entry, kept in place: " + name);
      }
      checkIdle(live);
      fs.renameSync(live, previous);
    }
    try {
      fs.renameSync(next, live);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, live);
      throw error;
    }
    if (fs.existsSync(previous)) {
      directory(previous);
      fs.rmSync(previous, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  } finally {
    directory(job);
    if (fs.existsSync(previous)) {
      console.error("Previous release retained at " + previous);
    } else {
      fs.rmSync(job, { recursive: true, maxRetries: 5, retryDelay: 200 });
      if (created && !fs.readdirSync(out).length) fs.rmdirSync(out);
    }
  }
}

export function exportWindows(args) {
  const root = fs.realpathSync(path.join(import.meta.dirname, ".."));
  assert.equal(path.relative(root, process.cwd()), "", "Run the build from the project root");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const installer = manifest.build.nsis.artifactName.replace("${version}", manifest.version)
    .replace("${arch}", "x64").replace("${ext}", "exe");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = (command, options = {}) => execFileSync(process.execPath, command, {
    cwd: root, stdio: "inherit", windowsHide: true, env, ...options
  });
  stagedRelease(root, next => {
    run([path.join(root, "scripts/build-windows.mjs"), ...args, "--config.directories.output=" + next]);
  }, next => {
    assert.match(installer, setup);
    assert.deepEqual(fs.readdirSync(next).sort(), [installer, unpacked].sort());
    assert.ok(fs.statSync(path.join(next, installer)).size > 0);
    const worklet = "tests/sound-worklet.cjs";
    if (manifest.scripts["test:sound"] || fs.existsSync(worklet)) {
      run([worklet, "--packaged", "--installer"], { env: { ...env, MEDO_TEST_RELEASE: next } });
    }
    // Check against the working tree at handoff, even in a public source
    // snapshot without the private Electron tests.
    const asar = path.join(next, archive);
    assert.equal(JSON.parse(extractFile(asar, "package.json")).version, manifest.version);
    const entries = listPackage(asar).map(file => file.split(path.sep).join("/"));
    assert.deepEqual(entries.filter(file => /\/(?:tests|eslint|typescript|playwright|playwright-core)(?:\/|$)|\.d\.ts$/i.test(file)), []);
    const expected = [];
    for (const file of fs.readdirSync("src", { recursive: true, withFileTypes: true })) {
      if (file.name.endsWith(".d.ts")) continue;
      const source = path.join(file.parentPath, file.name);
      expected.push("/" + source.split(path.sep).join("/"));
      if (file.isFile()) assert.ok(extractFile(asar, source).equals(fs.readFileSync(source)), "Missing or stale packaged file: " + source);
    }
    assert.deepEqual(entries.filter(file => file.startsWith("/src/")).sort(), expected.sort());
  });
  const bytes = fs.readFileSync(path.join(root, "release", installer));
  console.log(installer, bytes.length, "bytes, SHA256", createHash("sha256").update(bytes).digest("hex"));
}
