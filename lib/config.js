const path = require("path");
const fs = require("fs");

const PORT = Number(process.env.PORT) || 3000;

function resolverDataDir() {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (fs.existsSync("/data")) {
    try {
      fs.accessSync("/data", fs.constants.W_OK);
      return "/data";
    } catch { /* sin permisos de escritura en /data -> usar carpeta local */ }
  }
  return path.join(__dirname, "..", "data");
}

const DATA_DIR = resolverDataDir();

try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* ok */ }

module.exports = { PORT, DATA_DIR };
