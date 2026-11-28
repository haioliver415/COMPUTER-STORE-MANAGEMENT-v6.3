const { Pool, types } = require('pg');
const {
  getDatabaseConfig,
  formatPublicConfig,
  resolveCandidatePassword,
  saveDatabaseConfig,
  normalize
} = require('./database-config');

types.setTypeParser(20, (val) => parseInt(val, 10));
types.setTypeParser(1700, (val) => parseFloat(val));

const FATAL_CONNECTION_CODES = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET',
  '57P01', '57P02', '57P03', '3D000', '28P01', '28000', '08001', '08006'
]);

let activeConfig = getDatabaseConfig();
let dbReady = false;
let dbStartError = '';
let settingsCache = { row: null, expiresAt: 0 };

function invalidateSettingsCache() {
  settingsCache = { row: null, expiresAt: 0 };
}

function setDatabaseState(ready, errorMessage = '') {
  dbReady = !!ready;
  dbStartError = ready ? '' : String(errorMessage || '');
  if (!ready) invalidateSettingsCache();
}

function getDatabaseState() {
  return { ready: dbReady, error: dbStartError };
}

function isFatalDbError(err) {
  if (!err) return false;
  if (err.code && FATAL_CONNECTION_CODES.has(String(err.code))) return true;
  const msg = String(err.message || '');
  return /ECONNREFUSED|Connection terminated unexpectedly|timeout expired|does not exist.*database|password authentication failed/i.test(msg);
}

function buildSslOption(cfg) {
  if (!cfg.ssl) return false;
  return { rejectUnauthorized: cfg.sslRejectUnauthorized !== false };
}

function createPool(cfg) {
  const p = new Pool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    ssl: buildSslOption(cfg),
    max: cfg.max || 20,
    idleTimeoutMillis: cfg.idleTimeoutMillis || 30000,
    connectionTimeoutMillis: cfg.connectionTimeoutMillis || 5000
  });
  p.on('error', (err) => {
    console.error('PostgreSQL pool error:', err.message);
    if (isFatalDbError(err)) setDatabaseState(false, err.message);
  });
  return p;
}

let activePool = createPool(activeConfig);

const pool = {
  async query(...args) {
    try {
      const res = await activePool.query(...args);
      return res;
    } catch (err) {
      if (isFatalDbError(err)) setDatabaseState(false, err.message);
      throw err;
    }
  },
  async connect(...args) {
    try {
      return await activePool.connect(...args);
    } catch (err) {
      if (isFatalDbError(err)) setDatabaseState(false, err.message);
      throw err;
    }
  },
  end(...args) { return activePool.end(...args); },
  on(...args) { return activePool.on(...args); }
};

function candidateFromInput(input = {}) {
  return normalize({
    ...activeConfig,
    ...input,
    password: resolveCandidatePassword(input, activeConfig.password),
    sslRejectUnauthorized: input && input.ssl_reject_unauthorized !== undefined
      ? input.ssl_reject_unauthorized
      : (input && input.sslRejectUnauthorized !== undefined ? input.sslRejectUnauthorized : activeConfig.sslRejectUnauthorized)
  });
}

async function testDatabaseConfig(input) {
  const cfg = candidateFromInput(input);
  const probe = createPool({ ...cfg, max: 2, connectionTimeoutMillis: 5000 });
  try {
    const result = await probe.query('SELECT current_database() AS database, current_user AS username, inet_server_addr() AS server_ip, version() AS version');
    return { ok: true, config: cfg, server: result.rows[0] };
  } finally {
    await probe.end().catch(() => {});
  }
}

async function saveAndReconnectDatabase(input) {
  const candidate = candidateFromInput(input);
  const probe = createPool({ ...candidate, max: 2, connectionTimeoutMillis: 5000 });
  try { await probe.query('SELECT 1'); }
  finally { await probe.end().catch(() => {}); }
  const saved = saveDatabaseConfig(input, activeConfig);
  const nextPool = createPool(saved);
  await nextPool.query('SELECT 1');
  const old = activePool;
  activePool = nextPool;
  activeConfig = saved;
  invalidateSettingsCache();
  old.end().catch(() => {});
  return formatPublicConfig(activeConfig);
}

function getPublicDatabaseConfig() {
  return formatPublicConfig(activeConfig);
}

function currentDatabaseConfig() {
  return { ...activeConfig };
}

async function getCachedSettings(defaults) {
  if (!dbReady) return { ...defaults };
  const now = Date.now();
  if (settingsCache.row && settingsCache.expiresAt > now) {
    return { ...defaults, ...settingsCache.row };
  }
  const r = await pool.query('SELECT * FROM settings ORDER BY id LIMIT 1');
  if (r.rows[0]) {
    settingsCache = { row: r.rows[0], expiresAt: now + 30000 };
    return { ...defaults, ...r.rows[0] };
  }
  return { ...defaults };
}

module.exports = {
  pool,
  testDatabaseConfig,
  saveAndReconnectDatabase,
  currentDatabaseConfig,
  getPublicDatabaseConfig,
  setDatabaseState,
  getDatabaseState,
  isFatalDbError,
  getCachedSettings,
  invalidateSettingsCache
};
