const express = require('express');
const router = express.Router();
const { pool } = require('../../config/db');
const { requireAuth, requireRole, hashPassword, comparePassword, wantsJson } = require('../../middleware/auth');
const { audit } = require('../../utils/inventory');
const { roleHome, normalizeAccess, normalizePermissions } = require('../shared/permissions');
const { DEFAULT_TEST_ACCOUNTS } = require('../../setup');

async function buildLoginRenderProps(res, extra = {}) {
  const demoAllowed = process.env.DEMO_LOGIN !== '0' && res.locals.settings?.demo_login_enabled !== false;
  let demoAccounts = [];
  if (demoAllowed) {
    const candidates = DEFAULT_TEST_ACCOUNTS.map(acc => ({
      ...acc,
      email: acc.role === 'admin'
        ? String(process.env.FIRST_ADMIN_EMAIL || acc.email).trim().toLowerCase()
        : acc.email,
      password: acc.role === 'admin'
        ? String(process.env.FIRST_ADMIN_PASSWORD || acc.password)
        : acc.password
    }));
    try {
      const emails = candidates.map(c => c.email.toLowerCase());
      const activeRes = await pool.query(
        'SELECT LOWER(email) AS email FROM users WHERE is_active = true AND LOWER(email) = ANY($1)',
        [emails]
      );
      const activeSet = new Set(activeRes.rows.map(r => r.email));
      demoAccounts = candidates.filter(c => activeSet.has(c.email.toLowerCase()));
    } catch (_) {
      demoAccounts = candidates;
    }
  }
  return {
    layout: 'layouts/login',
    pageTitle: 'Login',
    error: null,
    email: '',
    demoAccounts,
    ...extra
  };
}

// In-memory brute-force rate limiter per IP + email
const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 8;
const LOCK_WINDOW_MS = 10 * 60 * 1000;

function attemptKey(req, email) {
  return `${req.ip || 'unknown'}|${email}`;
}

function checkLoginLock(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return null;
  if (Date.now() - rec.firstAt > LOCK_WINDOW_MS) {
    loginAttempts.delete(key);
    return null;
  }
  if (rec.count >= MAX_LOGIN_ATTEMPTS) {
    const minsLeft = Math.max(1, Math.ceil((LOCK_WINDOW_MS - (Date.now() - rec.firstAt)) / 60000));
    return `Too many failed login attempts. Please wait ${minsLeft} minute(s) and try again.`;
  }
  return null;
}

function recordFailedLogin(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now - rec.firstAt > LOCK_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, firstAt: now });
  } else {
    rec.count += 1;
  }
}

router.get('/login', async (req, res) => {
  if (req.session.user) return res.redirect(roleHome(req.session.user.role, req.session.user.access));
  res.render('auth/login', await buildLoginRenderProps(res));
});

router.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const key = attemptKey(req, email);
  const lockMsg = checkLoginLock(key);
  if (lockMsg) {
    return res.status(429).render('auth/login', await buildLoginRenderProps(res, { error: lockMsg, email }));
  }

  try {
    const result = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1 AND is_active = true', [email]);
    const user = result.rows[0];
    if (!user || !(await comparePassword(password, user.password))) {
      recordFailedLogin(key);
      return res.status(401).render('auth/login', await buildLoginRenderProps(res, { error: 'Invalid email or password', email }));
    }
    loginAttempts.delete(key);
    const oldCsrf = req.session.csrfToken;
    req.session.regenerate(async (err) => {
      if (err) return res.render('auth/login', await buildLoginRenderProps(res, { error: 'Unable to create login session', email }));
      const access = normalizeAccess(user.access_json, user.role);
      const permissions = normalizePermissions(user.permission_json, user.role);
      req.session.csrfToken = oldCsrf;
      req.session.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        access,
        access_json: user.access_json,
        permissions,
        permission_json: user.permission_json
      };
      req.session.save(async (saveErr) => {
        if (saveErr) return res.render('auth/login', await buildLoginRenderProps(res, { error: 'Unable to save login session', email }));
        try { await audit(pool, user.id, 'login', 'user', user.id, 'User signed in'); } catch (_) {}
        res.redirect(roleHome(user.role, access));
      });
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('auth/login', await buildLoginRenderProps(res, { error: 'Server error', email }));
  }
});

router.get('/register', requireAuth, requireRole('admin'), async (req, res) => {
  res.render('auth/register', { layout: 'layouts/login', pageTitle: 'Register', user: req.session.user, error: null, form: {} });
});

router.post('/register', requireAuth, requireRole('admin'), async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const role = String(req.body.role || '');
  const allowed = ['admin', 'manager', 'cashier', 'technician', 'stock'];

  try {
    if (!name) throw new Error('Full name is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
    if (password.length < 6) throw new Error('Password must be at least 6 characters.');
    if (!allowed.includes(role)) throw new Error('Select a valid role.');

    const hashed = await hashPassword(password);
    const created = await pool.query(
      'INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, email, hashed, role]
    );
    await audit(pool, req.session.user.id, 'user_create', 'user', created.rows[0].id, `${name} (${email}) role=${role}`);
    res.redirect('/settings?success=' + encodeURIComponent(`Account created for ${name}.`));
  } catch (err) {
    const msg = err && err.code === '23505' ? 'Email address is already in use.' : err.message;
    res.status(400).render('auth/register', {
      layout: 'layouts/login',
      pageTitle: 'Register',
      user: req.session.user,
      error: msg,
      form: { name, email, role }
    });
  }
});

router.post('/toggle/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) throw new Error('Invalid user ID.');
    if (targetId === Number(req.session.user.id)) throw new Error('You cannot disable your own active account.');

    const targetRes = await pool.query('SELECT id, name, role, is_active FROM users WHERE id=$1', [targetId]);
    if (!targetRes.rows.length) throw new Error('User not found.');
    const target = targetRes.rows[0];

    if (target.role === 'admin' && target.is_active) {
      const admins = await pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='admin' AND is_active=true");
      if (Number(admins.rows[0].count) <= 1) {
        throw new Error('Cannot disable the last active admin account.');
      }
    }

    const updated = await pool.query('UPDATE users SET is_active = NOT is_active, updated_at = NOW() WHERE id = $1 RETURNING is_active', [targetId]);
    const stateLabel = updated.rows[0].is_active ? 'enabled' : 'disabled';
    await audit(pool, req.session.user.id, 'user_toggle', 'user', targetId, `${target.name}: ${stateLabel}`);
    if (wantsJson(req)) return res.json({ success: true, is_active: updated.rows[0].is_active });
    res.redirect('/settings?success=' + encodeURIComponent(`User ${target.name} ${stateLabel}.`));
  } catch (err) {
    console.error(err);
    if (wantsJson(req)) return res.status(400).json({ success: false, message: err.message });
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const currentPassword = String(req.body.current_password || '');
    const newPassword = String(req.body.new_password || '');
    const confirmPassword = String(req.body.confirm_password || '');
    if (!currentPassword || !newPassword) throw new Error('Enter both your current password and new password.');
    if (newPassword.length < 6) throw new Error('New password must be at least 6 characters.');
    if (newPassword !== confirmPassword) throw new Error('New password and confirmation do not match.');

    const userRes = await pool.query('SELECT id, password FROM users WHERE id=$1 AND is_active=true', [req.session.user.id]);
    if (!userRes.rows.length) throw new Error('Account not found.');
    if (!(await comparePassword(currentPassword, userRes.rows[0].password))) {
      throw new Error('Current password is incorrect.');
    }

    const hashed = await hashPassword(newPassword);
    await pool.query('UPDATE users SET password=$1, updated_at=NOW() WHERE id=$2', [hashed, req.session.user.id]);
    await audit(pool, req.session.user.id, 'password_change', 'user', req.session.user.id, 'User changed own password');
    res.json({ success: true, message: 'Password updated successfully.' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/no-access', requireAuth, (req, res) => {
  res.status(403).render('errors/403', { user: req.session.user, activePage: '', pageTitle: 'No Module Access', error: null });
});

router.post('/logout', requireAuth, (req, res) => {
  const userId = req.session && req.session.user ? req.session.user.id : null;
  if (userId) audit(pool, userId, 'logout', 'user', userId, 'User signed out').catch(() => {});
  req.session.destroy((err) => {
    if (err) console.error('Logout error:', err);
    res.clearCookie('connect.sid');
    res.redirect('/auth/login');
  });
});

module.exports = router;
