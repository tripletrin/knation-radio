const path = require("path");
const fs = require("fs");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : (fs.existsSync("/data") ? "/data" : path.join(__dirname, "..", "data"));

try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* ok */ }

module.exports = { PORT, DATA_DIR };
