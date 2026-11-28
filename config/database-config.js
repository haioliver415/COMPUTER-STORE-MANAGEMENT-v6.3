require('./env');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_PATH = path.join(__dirname, 'database.json');
const SECRET_PATH = path.join(__dirname, 'session-secret.key');
const DEFAULTS = {
  host: 'localhost',
  port: 5432,
  user: 'postgres',
  password: '',
  database: 'computer_store',
  ssl: false,
  sslRejectUnauthorized: true,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
};

function readFileConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.error('Database config warning:', err.message);
    return {};
  }
}

function parseBool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  return v === true || v === 'true' || v === 1 || v === '1';
}

function normalize(input = {}) {
  const cfg = { ...DEFAULTS, ...input };
  cfg.host = String(cfg.host || 'localhost').trim();
  cfg.port = Math.max(1, Math.min(65535, Number(cfg.port) || 5432));
  cfg.user = String(cfg.user || 'postgres').trim();
  cfg.password = String(cfg.password == null ? '' : cfg.password);
  cfg.database = String(cfg.database || 'computer_store').trim();
  cfg.ssl = parseBool(cfg.ssl, false);
  cfg.sslRejectUnauthorized = parseBool(
    cfg.sslRejectUnauthorized !== undefined ? cfg.sslRejectUnauthorized : cfg.ssl_reject_unauthorized,
    true
  );
  cfg.max = Math.max(2, Math.min(100, Number(cfg.max) || 20));
  cfg.idleTimeoutMillis = Math.max(1000, Number(cfg.idleTimeoutMillis) || 30000);
  cfg.connectionTimeoutMillis = Math.max(1000, Number(cfg.connectionTimeoutMillis) || 5000);
  return cfg;
}

function hasEnvOverride() {
  return !!(process.env.DB_HOST || process.env.DB_PORT || process.env.DB_USER || process.env.DB_PASS !== undefined || process.env.DB_NAME || process.env.DB_SSL !== undefined);
}

function getDatabaseConfig() {
  const file = readFileConfig();
  return normalize({
    ...file,
    host: process.env.DB_HOST || file.host,
    port: process.env.DB_PORT || file.port,
    user: process.env.DB_USER || file.user,
    password: process.env.DB_PASS !== undefined ? process.env.DB_PASS : file.password,
    database: process.env.DB_NAME || file.database,
    ssl: process.env.DB_SSL !== undefined ? process.env.DB_SSL : file.ssl,
    sslRejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== undefined
      ? process.env.DB_SSL_REJECT_UNAUTHORIZED
      : file.sslRejectUnauthorized,
    max: process.env.DB_POOL_MAX || file.max
  });
}

function formatPublicConfig(cfg) {
  const source = hasEnvOverride() ? 'env' : (fs.existsSync(CONFIG_PATH) ? 'file' : 'default');
  return {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    database: cfg.database,
    ssl: !!cfg.ssl,
    sslRejectUnauthorized: cfg.sslRejectUnauthorized !== false,
    max: cfg.max,
    hasPassword: cfg.password !== '',
    environmentOverride: hasEnvOverride(),
    source
  };
}

function getPublicDatabaseConfig() {
  return formatPublicConfig(getDatabaseConfig());
}

function resolveCandidatePassword(input, currentPassword) {
  if (input && (input.clear_password === true || input.clear_password === 'true' || input.clear_password === '1')) {
    return '';
  }
  if (input && input.password !== undefined && input.password !== '') {
    return String(input.password);
  }
  return currentPassword || '';
}

function saveDatabaseConfig(input = {}, baseConfig = null) {
  const current = baseConfig || getDatabaseConfig();
  const cfg = normalize({
    ...current,
    host: input.host !== undefined ? input.host : current.host,
    port: input.port !== undefined ? input.port : current.port,
    user: input.user !== undefined ? input.user : current.user,
    password: resolveCandidatePassword(input, current.password),
    database: input.database !== undefined ? input.database : current.database,
    ssl: input.ssl !== undefined ? input.ssl : current.ssl,
    sslRejectUnauthorized: input.ssl_reject_unauthorized !== undefined
      ? input.ssl_reject_unauthorized
      : (input.sslRejectUnauthorized !== undefined ? input.sslRejectUnauthorized : current.sslRejectUnauthorized),
    max: input.max || current.max
  });
  const persisted = {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    ssl: cfg.ssl,
    sslRejectUnauthorized: cfg.sslRejectUnauthorized,
    max: cfg.max
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(persisted, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch (_) {}
  return cfg;
}

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'CHANGE_THIS_TO_A_LONG_RANDOM_VALUE') {
    return process.env.SESSION_SECRET;
  }
  try {
    if (fs.existsSync(SECRET_PATH)) {
      const existing = fs.readFileSync(SECRET_PATH, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(SECRET_PATH, generated + '\n', { mode: 0o600 });
    try { fs.chmodSync(SECRET_PATH, 0o600); } catch (_) {}
    return generated;
  } catch (_) {
    return crypto.randomBytes(48).toString('hex');
  }
}

module.exports = {
  CONFIG_PATH,
  SECRET_PATH,
  DEFAULTS,
  getDatabaseConfig,
  getPublicDatabaseConfig,
  formatPublicConfig,
  resolveCandidatePassword,
  saveDatabaseConfig,
  getSessionSecret,
  normalize
};
