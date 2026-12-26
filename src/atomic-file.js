const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

async function writeAtomic(filename, data, canCommit = null) {
  const temporary = path.join(path.dirname(filename), "." + path.basename(filename) + "." + randomUUID() + ".tmp");
  try {
    await fs.writeFile(temporary, data, { encoding: "utf8", flag: "wx" });
    if (canCommit) {
      // No event-loop turn between checking the revision and replacing the file.
      // The potentially large data write above stays off the main thread.
      if (canCommit()) fsSync.renameSync(temporary, filename);
    } else {
      await fs.rename(temporary, filename);
    }
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

function writeAtomicSync(filename, data) {
  const temporary = path.join(path.dirname(filename), "." + path.basename(filename) + "." + randomUUID() + ".tmp");
  try {
    fsSync.writeFileSync(temporary, data, { encoding: "utf8", flag: "wx" });
    fsSync.renameSync(temporary, filename);
  } finally {
    try { fsSync.rmSync(temporary, { force: true }); } catch {}
  }
}

module.exports = { writeAtomic, writeAtomicSync };
