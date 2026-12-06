const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

async function writeAtomic(filename, data) {
  const temporary = path.join(path.dirname(filename), "." + path.basename(filename) + "." + randomUUID() + ".tmp");
  try {
    await fs.writeFile(temporary, data, { encoding: "utf8", flag: "wx" });
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

module.exports = { writeAtomic };
