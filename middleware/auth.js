const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool } = require('../config/db');
const { hasAccess, hasPermission, normalizeAccess, normalizePermissions } = require('../modules/shared/permissions');
const { localCompactDate } = require('../utils/dates');

const SALT_ROUNDS = 10;

async function hashPassword(password) { return await bcrypt.hash(password, SALT_ROUNDS); }
async function comparePassword(password, hash) { return await bcrypt.compare(password, hash); }

function randomSuffix() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function generateSaleCode() { return `SALE-${localCompactDate()}-${randomSuffix()}`; }
function generatePurchaseCode() { return `PUR-${localCompactDate()}-${randomSuffix()}`; }
function generateTicketCode() { return `RPL-${localCompactDate()}-${randomSuffix()}`; }

async function generateUniqueCode(client, table, column, generatorFn) {
  for (let i = 0; i < 12; i++) {
    const code = generatorFn();
    const res = await client.query(`SELECT 1 FROM ${table} WHERE ${column}=$1 LIMIT 1`, [code]);
    if (!res.rows.length) return code;
  }
  throw new Error(`Could not generate unique code for ${table}.`);
}

function wantsJson(req) {
  const accept = String(req.get('accept') || '');
  const ctype = String(req.get('content-type') || '');
  return (
    req.xhr ||
    accept.includes('application/json') ||
    ctype.includes('application/json') ||
    req.path.startsWith('/api/') ||
    /\/(delete|restore|finish|receive|pay|confirm|cancel|access|permissions|test|save|purge-now)(\/|$)/.test(req.path)
  );
}

function sendUnauthorized(req, res) {
  if (wantsJson(req)) {
    return res.status(401).json({ success: false, message: 'Authentication required. Please sign in again.', error: 'Authentication required.' });
  }
  return res.redirect('/auth/login');
}

function sendForbidden(req, res, title = 'Permission Disabled') {
  if (wantsJson(req)) {
    return res.status(403).json({ success: false, message: title, error: title });
  }
  return res.status(403).render('errors/403', { user: req.session.user, activePage: '', pageTitle: title, error: null });
}

async function refreshSessionUser(req, res) {
  if (!req.session || !req.session.user) return false;
  if (req._authRefreshed) return true;
  const r = await pool.query('SELECT id,name,email,role,is_active,access_json,permission_json FROM users WHERE id=$1 LIMIT 1', [req.session.user.id]);
  const u = r.rows[0];
  if (!u || !u.is_active) {
    await new Promise(resolve => req.session.destroy(() => resolve()));
    res.clearCookie('connect.sid');
    return false;
  }
  req.session.user = {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    access: normalizeAccess(u.access_json, u.role),
    access_json: u.access_json,
    permissions: normalizePermissions(u.permission_json, u.role),
    permission_json: u.permission_json
  };
  req._authRefreshed = true;
  return true;
}

async function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) return sendUnauthorized(req, res);
  try {
    if (!(await refreshSessionUser(req, res))) return sendUnauthorized(req, res);
    return next();
  } catch (err) {
    console.error('Auth refresh failed:', err.message);
    if (wantsJson(req)) return res.status(503).json({ success: false, message: 'Authentication check failed.', error: 'Authentication check failed.' });
    return res.status(503).send('Authentication check failed.');
  }
}

function requireRole(...roles) {
  return async (req, res, next) => {
    if (!req.session || !req.session.user) return sendUnauthorized(req, res);
    try {
      if (!(await refreshSessionUser(req, res))) return sendUnauthorized(req, res);
      if (!roles.includes(req.session.user.role)) {
        return sendForbidden(req, res, 'Access Denied');
      }
      return next();
    } catch (err) {
      console.error('Role refresh failed:', err.message);
      if (wantsJson(req)) return res.status(503).json({ success: false, message: 'Role check failed.', error: 'Role check failed.' });
      return res.status(503).send('Role check failed.');
    }
  };
}

function requireAccess(key) {
  return async (req, res, next) => {
    if (!req.session || !req.session.user) return sendUnauthorized(req, res);
    try {
      if (!(await refreshSessionUser(req, res))) return sendUnauthorized(req, res);
      if (!hasAccess(req.session.user, key)) {
        return sendForbidden(req, res, 'Access Disabled');
      }
      return next();
    } catch (err) {
      console.error('Access refresh failed:', err.message);
      if (wantsJson(req)) return res.status(503).json({ success: false, message: 'Access check failed.', error: 'Access check failed.' });
      return res.status(503).send('Access check failed.');
    }
  };
}

function requirePermission(key) {
  return async (req, res, next) => {
    if (!req.session || !req.session.user) return sendUnauthorized(req, res);
    try {
      if (!(await refreshSessionUser(req, res))) return sendUnauthorized(req, res);
      if (!hasPermission(req.session.user, key)) {
        return sendForbidden(req, res, 'Permission Disabled');
      }
      return next();
    } catch (err) {
      console.error('Permission refresh failed:', err.message);
      if (wantsJson(req)) return res.status(503).json({ success: false, message: 'Permission check failed.', error: 'Permission check failed.' });
      return res.status(503).send('Permission check failed.');
    }
  };
}

module.exports = {
  hashPassword,
  comparePassword,
  generateSaleCode,
  generatePurchaseCode,
  generateTicketCode,
  generateUniqueCode,
  wantsJson,
  requireAuth,
  requireRole,
  requireAccess,
  requirePermission
};
