const express = require('express');
const router = express.Router();
const {
  pool,
  testDatabaseConfig,
  saveAndReconnectDatabase,
  getPublicDatabaseConfig,
  setDatabaseState,
  invalidateSettingsCache
} = require('../../config/db');
const { seedDatabase, seedTestRoleAccounts } = require('../../setup');
const { requireAuth, requireRole, hashPassword } = require('../../middleware/auth');
const { ACCESS_KEYS, ACTION_KEYS, normalizeAccess, normalizePermissions } = require('../shared/permissions');
const { audit } = require('../../utils/inventory');
const { BACKUP_DIR, streamBackupSql, writeBackupToFile, parseAndValidateRestoreSql, runAutoBackupIfEnabled } = require('../../utils/backup');
const fs = require('fs');
const path = require('path');
const os = require('os');
const multer = require('multer');

const restoreUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 250 * 1024 * 1024 } });

const ACCESS_LABELS = {
  dashboard: 'Dashboard', pos: 'POS Sale', products: 'Products', inventory: 'Inventory & Stock', suppliers: 'Purchases / Suppliers',
  customers: 'Customers', repairs: 'Repair Service', after_sales: 'Warranty / After-Sales', reports: 'Reports', settings: 'Settings'
};
const ACTION_LABELS = {
  product_edit: 'Edit products', product_delete: 'Delete / restore products', inventory_adjust: 'Stock adjustment', stock_count: 'Physical stock count',
  purchase_manage: 'Create / receive purchases', customer_manage: 'Manage customers', sale_correction: 'Return / exchange / correct sales',
  repair_manage: 'Update repair workflow', repair_pricing: 'Edit repair fee / parts price', report_export: 'Export / print reports'
};

function parseDbBody(body = {}) {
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

async function purgeExpiredDeletedProducts() {
  const sr = await pool.query('SELECT COALESCE(deleted_product_retention_days,30)::int AS days FROM settings ORDER BY id LIMIT 1');
  const days = Math.min(3650, Math.max(1, Number(sr.rows[0] && sr.rows[0].days) || 30));
  const r = await pool.query(`UPDATE products SET purged_at=NOW()
    WHERE is_active=false AND deleted_at IS NOT NULL AND purged_at IS NULL
      AND COALESCE(stock_qty,0)<=0
      AND deleted_at < NOW() - ($1::text || ' days')::interval RETURNING id`, [days]);
  return { days, purged: r.rowCount || 0 };
}

router.get('/', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const [settingsResult, usersResult, activityResult, deletedResult, archivedResult] = await Promise.all([
      pool.query('SELECT * FROM settings ORDER BY id LIMIT 1'),
      pool.query('SELECT id,name,email,role,is_active,access_json,permission_json FROM users ORDER BY name'),
      pool.query(`SELECT a.*,u.name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.created_at DESC LIMIT 100`),
      pool.query(`SELECT p.id,p.name,p.product_code,p.model,p.stock_qty,p.deleted_at FROM products p WHERE p.is_active=false AND p.deleted_at IS NOT NULL AND p.purged_at IS NULL ORDER BY p.deleted_at DESC LIMIT 200`),
      pool.query(`SELECT COUNT(*)::int AS count FROM products WHERE is_active=false AND purged_at IS NOT NULL`)
    ]);
    const users = usersResult.rows.map(u => ({
      ...u,
      access: normalizeAccess(u.access_json, u.role),
      permissions: normalizePermissions(u.permission_json, u.role)
    }));
    res.render('settings/index', {
      activePage: 'settings',
      pageTitle: res.locals.t('settings'),
      user: req.session.user,
      settings: settingsResult.rows[0] || res.locals.settings,
      users,
      activity: activityResult.rows,
      deletedProducts: deletedResult.rows,
      archivedCount: Number(archivedResult.rows[0].count) || 0,
      accessKeys: ACCESS_KEYS,
      accessLabels: ACCESS_LABELS,
      actionKeys: ACTION_KEYS,
      actionLabels: ACTION_LABELS,
      dbConfig: getPublicDatabaseConfig(),
      success: req.query.success || '',
      errorMessage: req.query.error || ''
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading settings: ' + err.message);
  }
});

router.post('/language', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const lang = req.body.language === 'km' ? 'km' : 'en';
    await pool.query('UPDATE settings SET language=$1, updated_at=NOW() WHERE id=(SELECT id FROM settings ORDER BY id LIMIT 1)', [lang]);
    invalidateSettingsCache();
    await audit(pool, req.session.user.id, 'settings_language', 'settings', 1, `language=${lang}`);
    res.redirect('/settings?success=' + encodeURIComponent('Language updated.'));
  } catch (err) {
    console.error(err);
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/update', requireAuth, requireRole('admin'), async (req, res) => {
  const { store_name, address, phone, currency_symbol, currency_code, second_currency_symbol, second_currency_code, exchange_rate, tax_rate, language } = req.body;
  try {
    const cleanName = String(store_name || '').trim();
    if (!cleanName) throw new Error('Store name is required.');
    const rate = Math.max(1, parseFloat(exchange_rate) || 4100);
    const tax = Math.min(100, Math.max(0, parseFloat(tax_rate) || 0));
    const lang = language === 'km' ? 'km' : 'en';
    const demoLoginEnabled = req.body.demo_login_enabled === '1';

    await pool.query(
      `UPDATE settings
       SET store_name=$1, address=$2, phone=$3, currency_symbol=$4, currency_code=$5,
           second_currency_symbol=$6, second_currency_code=$7, exchange_rate=$8, tax_rate=$9,
           language=$10, demo_login_enabled=$11, updated_at=NOW()
       WHERE id=(SELECT id FROM settings ORDER BY id LIMIT 1)`,
      [
        cleanName,
        String(address || '').trim(),
        String(phone || '').trim(),
        String(currency_symbol || '$').trim() || '$',
        String(currency_code || 'USD').trim() || 'USD',
        String(second_currency_symbol || '៛').trim() || '៛',
        String(second_currency_code || 'KHR').trim() || 'KHR',
        rate,
        tax,
        lang,
        demoLoginEnabled
      ]
    );
    invalidateSettingsCache();
    await audit(pool, req.session.user.id, 'settings_update', 'settings', 1, `${cleanName}; tax=${tax}%; rate=${rate}; demoLogin=${demoLoginEnabled}`);
    res.redirect('/settings?success=' + encodeURIComponent('Store settings saved.'));
  } catch (err) {
    console.error(err);
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/seed-test-users', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    await seedTestRoleAccounts(pool, { resetPasswords: true });
    await pool.query('UPDATE settings SET demo_login_enabled=true, updated_at=NOW() WHERE id=(SELECT id FROM settings ORDER BY id LIMIT 1)');
    invalidateSettingsCache();
    await audit(pool, req.session.user.id, 'seed_test_users', 'user', null, 'Created/reset 5 test role accounts (Admin, Manager, Cashier, Technician, Stock)');
    res.redirect('/settings?success=' + encodeURIComponent('All 5 test role accounts (Admin, Manager, Cashier, Technician, Stock) are ready and Quick Test Login is enabled.'));
  } catch (err) {
    console.error(err);
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/auto-backup', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const enabled = req.body.auto_backup_enabled === '1' || req.body.auto_backup_enabled === 'true' || req.body.auto_backup_enabled === true;
    const days = Math.min(365, Math.max(1, parseInt(req.body.auto_backup_retention_days, 10) || 14));
    await pool.query(
      `UPDATE settings SET auto_backup_enabled=$1, auto_backup_retention_days=$2, updated_at=NOW()
       WHERE id=(SELECT id FROM settings ORDER BY id LIMIT 1)`,
      [enabled, days]
    );
    invalidateSettingsCache();
    if (enabled) await runAutoBackupIfEnabled();
    await audit(pool, req.session.user.id, 'auto_backup_config', 'settings', 1, `enabled=${enabled}; retention=${days}d`);
    res.redirect('/settings?success=' + encodeURIComponent(`Auto-backup ${enabled ? 'enabled' : 'disabled'} (${days} days retention).`));
  } catch (err) {
    console.error(err);
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/database/test', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await testDatabaseConfig(parseDbBody(req.body));
    res.json({ success: true, server: result.server });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/database/save', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const cfg = await saveAndReconnectDatabase(parseDbBody(req.body));
    await seedDatabase();
    setDatabaseState(true, '');
    await new Promise(resolve => req.session.destroy(() => resolve()));
    res.clearCookie('connect.sid');
    res.json({ success: true, config: cfg, message: 'Database connection saved. Sign in again using a user from the selected database.' });
  } catch (err) {
    console.error(err);
    res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/deleted-products/retention', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const days = Math.min(3650, Math.max(1, parseInt(req.body.days, 10) || 30));
    await pool.query(
      'UPDATE settings SET deleted_product_retention_days=$1, updated_at=NOW() WHERE id=(SELECT id FROM settings ORDER BY id LIMIT 1)',
      [days]
    );
    invalidateSettingsCache();
    const cleanup = await purgeExpiredDeletedProducts();
    await audit(pool, req.session.user.id, 'product_recycle_retention', 'settings', 1, `retention=${days} days; archived=${cleanup.purged}`);
    res.redirect('/settings?success=' + encodeURIComponent(`Recycle retention set to ${days} day(s). Archived ${cleanup.purged} expired item(s).`));
  } catch (err) {
    console.error(err);
    res.redirect('/settings?error=' + encodeURIComponent(err.message));
  }
});

router.post('/deleted-products/purge-now', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const result = await purgeExpiredDeletedProducts();
    await audit(pool, req.session.user.id, 'product_recycle_cleanup', 'settings', 1, `archived=${result.purged}`);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Atomic single-transaction update for both module access and action permissions
router.post('/user/:id/access-permissions', requireAuth, requireRole('admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid user.' });
    await client.query('BEGIN');
    const target = (await client.query('SELECT id, role, name FROM users WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!target) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    if (target.role === 'admin') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Admin accounts always have full access and permissions.' });
    }
    const rawAccess = Array.isArray(req.body.access) ? req.body.access : [];
    const rawPerms = Array.isArray(req.body.permissions) ? req.body.permissions : [];
    const access = Array.from(new Set(rawAccess.filter(k => ACCESS_KEYS.includes(k) && k !== 'settings')));
    const permissions = Array.from(new Set(rawPerms.filter(k => ACTION_KEYS.includes(k))));

    await client.query(
      'UPDATE users SET access_json=$1::jsonb, permission_json=$2::jsonb, updated_at=NOW() WHERE id=$3',
      [JSON.stringify(access), JSON.stringify(permissions), id]
    );
    await audit(
      client,
      req.session.user.id,
      'user_access_permissions_update',
      'user',
      id,
      `${target.name}: modules=[${access.join(',') || 'none'}]; actions=[${permissions.join(',') || 'none'}]`
    );
    await client.query('COMMIT');
    res.json({ success: true, access, permissions });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ success: false, message: err.message });
  } finally {
    client.release();
  }
});

router.post('/user/:id/access', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid user.' });
    const target = (await pool.query('SELECT id,role,name FROM users WHERE id=$1', [id])).rows[0];
    if (!target) return res.status(404).json({ success: false, message: 'User not found.' });
    if (target.role === 'admin') return res.status(400).json({ success: false, message: 'Admin accounts always have full access.' });
    const raw = Array.isArray(req.body.access) ? req.body.access : [];
    const access = Array.from(new Set(raw.filter(k => ACCESS_KEYS.includes(k) && k !== 'settings')));
    await pool.query('UPDATE users SET access_json=$1::jsonb,updated_at=NOW() WHERE id=$2', [JSON.stringify(access), id]);
    await audit(pool, req.session.user.id, 'user_access_update', 'user', id, `${target.name}: ${access.join(',') || 'no module access'}`);
    res.json({ success: true, access });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/user/:id/permissions', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid user.' });
    const target = (await pool.query('SELECT id,role,name FROM users WHERE id=$1', [id])).rows[0];
    if (!target) return res.status(404).json({ success: false, message: 'User not found.' });
    if (target.role === 'admin') return res.status(400).json({ success: false, message: 'Admin accounts always have every permission.' });
    const raw = Array.isArray(req.body.permissions) ? req.body.permissions : [];
    const permissions = Array.from(new Set(raw.filter(k => ACTION_KEYS.includes(k))));
    await pool.query('UPDATE users SET permission_json=$1::jsonb,updated_at=NOW() WHERE id=$2', [JSON.stringify(permissions), id]);
    await audit(pool, req.session.user.id, 'user_permission_update', 'user', id, `${target.name}: ${permissions.join(',') || 'no action permissions'}`);
    res.json({ success: true, permissions });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/user/:id/reset-password', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid user.' });
    const newPassword = String(req.body.new_password || '');
    if (newPassword.length < 6) return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });

    const target = (await pool.query('SELECT id, name FROM users WHERE id=$1', [id])).rows[0];
    if (!target) return res.status(404).json({ success: false, message: 'User not found.' });

    const hashed = await hashPassword(newPassword);
    await pool.query('UPDATE users SET password=$1, updated_at=NOW() WHERE id=$2', [hashed, id]);
    await audit(pool, req.session.user.id, 'admin_password_reset', 'user', id, `Admin reset password for ${target.name}`);
    res.json({ success: true, message: `Password updated for ${target.name}.` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/backup', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="computer_store_v6_3_backup_${stamp}.sql"`);
    await streamBackupSql(res);
    await audit(pool, req.session.user.id, 'database_backup', 'settings', 1, `Downloaded backup ${stamp}`).catch(() => {});
    res.end();
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).send('Backup failed: ' + err.message);
    else res.end();
  }
});

router.post('/restore', requireAuth, requireRole('admin'), restoreUpload.single('backup_file'), async (req, res) => {
  const tmp = req.file && req.file.path;
  try {
    if (!req.file) throw new Error('Choose a .sql backup file first.');
    if (path.extname(req.file.originalname).toLowerCase() !== '.sql') throw new Error('Only .sql backup files are accepted.');
    if (String(req.body.confirm_text || '').trim().toUpperCase() !== 'RESTORE') throw new Error('Type RESTORE to confirm.');

    const rawSql = fs.readFileSync(tmp, 'utf8');
    const statements = parseAndValidateRestoreSql(rawSql);

    const safetyPath = path.join(BACKUP_DIR, 'pre-restore-' + new Date().toISOString().replace(/[:.]/g, '-') + '.sql');
    await writeBackupToFile(safetyPath);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const stmt of statements) {
        await client.query(stmt);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    invalidateSettingsCache();
    await seedDatabase();
    setDatabaseState(true, '');
    await new Promise(resolve => req.session.destroy(() => resolve()));
    res.clearCookie('connect.sid');
    res.json({ success: true, message: 'Restore completed. A safety backup was created before restore. Please sign in again.' });
  } catch (err) {
    console.error('Restore failed:', err);
    res.status(400).json({ success: false, message: err.message });
  } finally {
    if (tmp) fs.unlink(tmp, () => {});
  }
});

module.exports = router;
