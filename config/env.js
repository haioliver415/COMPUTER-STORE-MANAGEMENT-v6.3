const fs = require('fs');
const path = require('path');

let loaded = false;

function loadEnv(envPath = path.resolve(__dirname, '..', '.env')) {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(envPath)) return;
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('export ')) line = line.slice(7).trim();
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")) || (val.startsWith('`') && val.endsWith('`'))) {
        const quote = val[0];
        val = val.slice(1, -1);
        if (quote === '"') {
          val = val.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
      } else {
        const hashIdx = val.indexOf(' #');
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      process.env[key] = val;
    }
  } catch (err) {
    console.error('Environment file warning:', err.message);
  }
}

loadEnv();

module.exports = { loadEnv };
