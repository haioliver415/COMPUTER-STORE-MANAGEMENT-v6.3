require('./config/env');
const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const methodOverride = require('method-override');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const multer = require('multer');
const expressLayouts = require('express-ejs-layouts');
const { getSessionSecret } = require('./config/database-config');
const {
  pool,
  testDatabaseConfig,
  saveAndReconnectDatabase,
  getPublicDatabaseConfig,
  setDatabaseState,
  getDatabaseState,
  getCachedSettings
} = require('./config/db');
const { PgSessionStore } = require('./config/session-store');
const { csrfProtection } = require('./middleware/csrf');
const authRoutes = require('./modules/auth/routes');
const dashboardRoutes = require('./modules/dashboard/routes');
const posRoutes = require('./modules/pos/routes');
const productRoutes = require('./modules/products/routes');
const supplierRoutes = require('./modules/suppliers/routes');
const customerRoutes = require('./modules/customers/routes');
const repairRoutes = require('./modules/repairs/routes');
const reportRoutes = require('./modules/reports/routes');
const settingsRoutes = require('./modules/settings/routes');
const inventoryRoutes = require('./modules/inventory/routes');
const afterSalesRoutes = require('./modules/after-sales/routes');
const { seedDatabase } = require('./setup');
const { translator } = require('./modules/shared/i18n');
const { roleHome, hasAccess, hasPermission, canViewCost } = require('./modules/shared/permissions');
const { requireAccess, requireAuth, wantsJson } = require('./middleware/auth');
const { audit } = require('./utils/inventory');
const { runAutoBackupIfEnabled } = require('./utils/backup');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = String(process.env.APP_HOST || '0.0.0.0');
const SETUP_TOKEN = process.env.SETUP_TOKEN || crypto.randomBytes(16).toString('hex');

const sessionStore = new PgSessionStore({ ttlMs: 24 * 60 * 60 * 1000 });

app.use(expressLayouts);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('layout', 'layouts/app');
app.use(express.static(path.join(__dirname, 'public')));
app.use(bodyParser.urlencoded({ extended: false, limit: '5mb' }));
app.use(bodyParser.json({ limit: '5mb' }));
app.use(methodOverride('_method'));
app.use(session({
  store: sessionStore,
  secret: getSessionSecret(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true'
  }
}));
app.use(csrfProtection);

const DEFAULT_SETTINGS = {
  currency_symbol: '$',
  currency_code: 'USD',
  second_currency_symbol: '៛',
  second_currency_code: 'KHR',
  exchange_rate: 4100,
  tax_rate: 0,
  language: 'en',
  store_name: 'Computer Store',
  demo_login_enabled: true
};

app.use(async (req, res, next) => {
  let settings = { ...DEFAULT_SETTINGS };
  if (getDatabaseState().ready) {
    try {
      settings = await getCachedSettings(DEFAULT_SETTINGS);
    } catch (err) {
      console.error('Settings load warning:', err.message);
    }
  }
  res.locals.settings = settings;
  res.locals.lang = settings.language === 'km' ? 'km' : 'en';
  res.locals.t = translator(res.locals.lang);
  const sym = settings.currency_symbol || '$';
  const rsym = settings.second_currency_symbol || '៛';
  const rate = Number(settings.exchange_rate) || 4100;
  res.locals.fmtUSD = (n, d) => sym + (Number(n) || 0).toLocaleString('en-US', {
    minimumFractionDigits: d === undefined ? 2 : d,
    maximumFractionDigits: d === undefined ? 2 : d
  });
  res.locals.fmtRIEL = (n) => rsym + Math.round((Number(n) || 0) * rate).toLocaleString('en-US');
  res.locals.money = res.locals.fmtUSD;
  res.locals.hasAccess = (key) => hasAccess(req.session && req.session.user, key);
  res.locals.hasPermission = (key) => hasPermission(req.session && req.session.user, key);
  res.locals.canViewCost = () => canViewCost(req.session && req.session.user);
  next();
});

function isLoopbackRequest(req) {
  const ip = String(req.ip || req.socket?.remoteAddress || '');
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function setupAccessAllowed(req) {
  if (req.session && req.session.user && req.session.user.role === 'admin') return true;
  if (getDatabaseState().ready) return false;
  if (isLoopbackRequest(req)) return true;
  const providedKey = String(req.query.setup_key || (req.body && req.body.setup_key) || req.get('x-setup-key') || '');
  return providedKey.length > 0 && providedKey === SETUP_TOKEN;
}

function parseDbPayload(body = {}) {
  return {
    host: body.host,
    port: body.port,
    user: body.user,
    password: body.password,
    clear_password: body.clear_password === true || body.clear_password === 'true' || body.clear_password === '1',
    database: body.database,
    ssl: body.ssl === true || body.ssl === 'true' || body.ssl === '1',
    ssl_reject_unauthorized: body.ssl_reject_unauthorized === undefined
      ? true
      : (body.ssl_reject_unauthorized === true || body.ssl_reject_unauthorized === 'true' || body.ssl_reject_unauthorized === '1')
  };
}

app.get('/database-setup', (req, res) => {
  if (!setupAccessAllowed(req)) {
    if (!getDatabaseState().ready) {
      return res.status(403).send('Database setup from a remote LAN browser requires opening on the server PC (127.0.0.1) or appending ?setup_key=<token> shown on the server console.');
    }
    return res.redirect('/auth/login');
  }
  const state = getDatabaseState();
  res.render('database-setup', {
    layout: false,
    dbConfig: getPublicDatabaseConfig(),
    dbReady: state.ready,
    dbError: state.error,
    setupKey: String(req.query.setup_key || '')
  });
});

app.post('/database-setup/test', async (req, res) => {
  if (!setupAccessAllowed(req)) return res.status(403).json({ success: false, message: 'Local server or Admin access required.' });
  try {
    const result = await testDatabaseConfig(parseDbPayload(req.body));
    res.json({ success: true, server: result.server });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.post('/database-setup/save', async (req, res) => {
  if (!setupAccessAllowed(req)) return res.status(403).json({ success: false, message: 'Local server or Admin access required.' });
  try {
    await saveAndReconnectDatabase(parseDbPayload(req.body));
    await seedDatabase();
    setDatabaseState(true, '');
    runMaintenance().catch(() => {});
    res.json({ success: true, message: 'Database connected and schema is ready.', redirect: '/auth/login' });
  } catch (err) {
    setDatabaseState(false, err.message);
    res.status(400).json({ success: false, message: err.message });
  }
});

app.use((req, res, next) => {
  if (getDatabaseState().ready || req.path.startsWith('/database-setup')) return next();
  if (wantsJson(req)) return res.status(503).json({ success: false, message: 'Database is not connected.' });
  return res.redirect('/database-setup');
});

// Unified searchable product lookup used by Inventory, Purchases, Repairs and After-Sales pickers.
app.get('/api/product-search', requireAuth, async (req, res) => {
  try {
    const u = req.session.user;
    const allowed = ['pos', 'products', 'inventory', 'suppliers', 'repairs', 'after_sales'].some(k => hasAccess(u, k));
    if (!allowed) return res.status(403).json({ success: false, message: 'Access Disabled' });

    const q = String(req.query.q || '').trim();
    const showAll = String(req.query.show_all || '') === '1';
    const includeCost = canViewCost(u);
    const limit = q ? 100 : (showAll ? 250 : 80);

    let rows;
    if (q) {
      const like = `%${q}%`;
      rows = (await pool.query(`
        SELECT p.id, p.name, p.product_code, p.barcode, p.brand, p.model, p.stock_qty, p.min_stock,
               ${includeCost ? 'p.buy_price,' : ''} p.sell_price, COALESCE(p.tracking_mode,'optional') AS tracking_mode,
               mu.internal_code AS matched_unit_code, mu.serial_number AS matched_serial, mu.status AS matched_unit_status
        FROM products p
        LEFT JOIN LATERAL (
          SELECT iu.internal_code, iu.serial_number, iu.status
          FROM inventory_units iu
          WHERE iu.product_id = p.id
            AND (COALESCE(iu.internal_code,'') ILIKE $1 OR COALESCE(iu.serial_number,'') ILIKE $1)
          ORDER BY (iu.status='in_stock') DESC, iu.updated_at DESC, iu.id DESC
          LIMIT 1
        ) mu ON true
        WHERE p.is_active = true AND p.purged_at IS NULL
          AND (
            p.name ILIKE $1 OR COALESCE(p.product_code,'') ILIKE $1 OR COALESCE(p.barcode,'') ILIKE $1
            OR COALESCE(p.brand,'') ILIKE $1 OR COALESCE(p.model,'') ILIKE $1
            OR mu.internal_code IS NOT NULL OR mu.serial_number IS NOT NULL
          )
        ORDER BY CASE WHEN LOWER(COALESCE(p.product_code,'')) = LOWER($2) THEN 0 ELSE 1 END, p.name
        LIMIT ${limit}
      `, [like, q])).rows;
    } else {
      rows = (await pool.query(`
        SELECT p.id, p.name, p.product_code, p.barcode, p.brand, p.model, p.stock_qty, p.min_stock,
               ${includeCost ? 'p.buy_price,' : ''} p.sell_price, COALESCE(p.tracking_mode,'optional') AS tracking_mode
        FROM products p
        WHERE p.is_active = true AND p.purged_at IS NULL
        ORDER BY p.name
        LIMIT ${limit}
      `)).rows;
    }
    res.json({ success: true, products: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Product search failed.' });
  }
});

app.get('/api/supplier-search', requireAuth, async (req, res) => {
  try {
    const u = req.session.user;
    const allowed = ['inventory', 'suppliers', 'after_sales'].some(k => hasAccess(u, k));
    if (!allowed) return res.status(403).json({ success: false, message: 'Access Disabled' });

    const q = String(req.query.q || '').trim();
    const showAll = String(req.query.show_all || '') === '1';
    const params = [];
    let where = 'WHERE is_active=true';
    if (q) {
      params.push('%' + q + '%');
      where += ` AND (name ILIKE $1 OR COALESCE(phone,'') ILIKE $1 OR COALESCE(email,'') ILIKE $1)`;
    }
    const limit = q ? 120 : (showAll ? 300 : 100);
    const rows = (await pool.query(`SELECT id,name,phone,email,address FROM suppliers ${where} ORDER BY name LIMIT ${limit}`, params)).rows;
    res.json({ success: true, suppliers: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Supplier search failed.' });
  }
});

app.use('/auth', authRoutes);
app.use('/dashboard', requireAccess('dashboard'), dashboardRoutes);
app.use('/pos', requireAccess('pos'), posRoutes);
app.use('/products', requireAccess('products'), productRoutes);
app.use('/suppliers', requireAccess('suppliers'), supplierRoutes);
app.use('/customers', requireAccess('customers'), customerRoutes);
app.use('/repairs', requireAccess('repairs'), repairRoutes);
app.use('/reports', requireAccess('reports'), reportRoutes);
app.use('/settings', requireAccess('settings'), settingsRoutes);
app.use('/inventory', requireAccess('inventory'), inventoryRoutes);
app.use('/after-sales', requireAccess('after_sales'), afterSalesRoutes);
app.get('/', (req, res) => req.session.user
  ? res.redirect(roleHome(req.session.user.role, req.session.user.access))
  : res.redirect('/auth/login'));

// Global Express Error Handler (handles Multer errors & unexpected async errors cleanly)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Unhandled request error:', err.message);
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file exceeds the size limit.' : err.message;
    if (wantsJson(req)) return res.status(400).json({ success: false, message: msg, error: msg });
    const back = req.get('referer') || '/products';
    const sep = back.includes('?') ? '&' : '?';
    return res.redirect(`${back.split('?')[0]}${sep}error=${encodeURIComponent(msg)}`);
  }
  const msg = err.message || 'Unexpected server error.';
  if (wantsJson(req)) return res.status(500).json({ success: false, message: msg, error: msg });
  res.status(500).send('Server error: ' + msg);
});

let maintenanceTimer;
async function runMaintenance() {
  if (!getDatabaseState().ready) return;
  try {
    const r = await pool.query('SELECT COALESCE(deleted_product_retention_days,30)::int AS days FROM settings ORDER BY id LIMIT 1');
    const days = Math.min(3650, Math.max(1, Number(r.rows[0] && r.rows[0].days) || 30));
    const purged = await pool.query(
      `UPDATE products SET purged_at=NOW()
       WHERE is_active=false AND COALESCE(stock_qty,0)<=0 AND deleted_at IS NOT NULL AND purged_at IS NULL
         AND deleted_at < NOW() - ($1::text || ' days')::interval
       RETURNING id`,
      [days]
    );
    if (purged.rowCount > 0) {
      await audit(pool, null, 'auto_recycle_cleanup', 'settings', 1, `Auto-archived ${purged.rowCount} expired deleted product(s)`);
    }
    await runAutoBackupIfEnabled();
  } catch (err) {
    console.error('Maintenance warning:', err.message);
  }
}

function localNetworkAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  Object.values(nets).flat().forEach(n => {
    if (n && n.family === 'IPv4' && !n.internal) out.push(n.address);
  });
  return out;
}

let server;
async function startServer() {
  if (server && server.listening) return server;
  try {
    await seedDatabase();
    setDatabaseState(true, '');
  } catch (err) {
    setDatabaseState(false, err.message);
    console.error('Database not ready:', err.message);
  }
  await runMaintenance();
  if (!maintenanceTimer) {
    maintenanceTimer = setInterval(runMaintenance, 6 * 60 * 60 * 1000);
    if (maintenanceTimer.unref) maintenanceTimer.unref();
  }
  await new Promise((resolve, reject) => {
    server = app.listen(PORT, HOST, resolve);
    server.once('error', reject);
  });
  const actualPort = (server.address() && server.address().port) || PORT;
  console.log(`Computer Store Management System V6.3 running on ${HOST}:${actualPort}`);
  console.log(`Local: http://127.0.0.1:${actualPort}`);
  localNetworkAddresses().forEach(ip => console.log(`LAN:   http://${ip}:${actualPort}`));
  if (!getDatabaseState().ready) {
    console.log(`Open http://127.0.0.1:${actualPort}/database-setup to configure PostgreSQL.`);
    console.log(`Remote LAN setup URL: http://<SERVER-IP>:${actualPort}/database-setup?setup_key=${SETUP_TOKEN}`);
  }
  return server;
}

async function stopServer() {
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
    maintenanceTimer = null;
  }
  sessionStore.close();
  if (server && server.listening) {
    await new Promise(resolve => server.close(() => resolve()));
    server = null;
  }
  await pool.end().catch(() => {});
}

if (require.main === module) {
  startServer().catch(err => {
    console.error('STARTUP FAILED:', err);
    process.exit(1);
  });
  const shutdown = () => stopServer().finally(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { app, startServer, stopServer, runMaintenance, parseDbPayload, getDatabaseState };
