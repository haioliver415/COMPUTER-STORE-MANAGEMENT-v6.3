require('./config/env');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const { pool } = require('./config/db');

const SALT_ROUNDS = 10;

// Quote-, dollar-quote-, and comment-aware SQL statement splitter
function splitSqlStatements(sqlText) {
  const out = [];
  let buf = '';
  let i = 0;
  const len = sqlText.length;
  let inSingle = false;
  let inDouble = false;
  let dollarTag = null;

  while (i < len) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (!inSingle && !inDouble && !dollarTag) {
      // Line comment --
      if (ch === '-' && next === '-') {
        while (i < len && sqlText[i] !== '\n') i++;
        continue;
      }
      // Block comment /* ... */
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < len && !(sqlText[i] === '*' && sqlText[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      // Dollar-quoted string $tag$...$tag$
      if (ch === '$') {
        const rest = sqlText.slice(i);
        const m = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
        if (m) {
          dollarTag = m[0];
          buf += dollarTag;
          i += dollarTag.length;
          continue;
        }
      }
      if (ch === "'") {
        inSingle = true;
        buf += ch;
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        buf += ch;
        i++;
        continue;
      }
      if (ch === ';') {
        const trimmed = buf.trim();
        if (trimmed) out.push(trimmed);
        buf = '';
        i++;
        continue;
      }
      buf += ch;
      i++;
      continue;
    }

    if (inSingle) {
      buf += ch;
      if (ch === "'" && next === "'") {
        buf += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }

    if (inDouble) {
      buf += ch;
      if (ch === '"' && next === '"') {
        buf += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }

    if (dollarTag) {
      if (sqlText.startsWith(dollarTag, i)) {
        buf += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      buf += ch;
      i++;
    }
  }

  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

const IDEMPOTENT_PG_CODES = new Set(['42P07', '42701', '42710', '42P16']);

async function applySchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', 'database.sql'), 'utf8');
  const statements = splitSqlStatements(sql);
  let applied = 0;
  for (const stmt of statements) {
    try {
      await pool.query(stmt);
      applied++;
    } catch (e) {
      if (e && IDEMPOTENT_PG_CODES.has(e.code)) continue;
      const msg = String(e.message || '');
      if (/already exists/i.test(msg)) continue;
      throw new Error(`Schema statement failed: ${msg}`);
    }
  }
  return applied;
}

async function runMigrationOnce(key, fn) {
  const check = await pool.query('SELECT 1 FROM schema_migrations WHERE migration_key=$1 LIMIT 1', [key]);
  if (check.rows.length) return false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const recheck = await client.query('SELECT 1 FROM schema_migrations WHERE migration_key=$1 FOR UPDATE', [key]);
    if (!recheck.rows.length) {
      await fn(client);
      await client.query('INSERT INTO schema_migrations(migration_key) VALUES($1) ON CONFLICT DO NOTHING', [key]);
    }
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function runOneTimeMigrations() {
  // 1. V6 purchase received backfill (run once, never overwrite later 0-received rows)
  await runMigrationOnce('v6_purchase_received_backfill', async (client) => {
    await client.query(`UPDATE purchase_items pi SET received_qty=pi.quantity
      WHERE COALESCE(pi.received_qty,0)=0
        AND EXISTS (SELECT 1 FROM purchases p WHERE p.id=pi.purchase_id AND COALESCE(p.order_status,'received')='received')`);
  });

  // 2. V6.3 repair service_fee + parts_cost backfill (run once so $0 waived repairs are never overwritten on restart!)
  await runMigrationOnce('v6_3_repair_pricing_backfill', async (client) => {
    await client.query(`UPDATE repairs SET service_fee=COALESCE(NULLIF(actual_cost,0),estimated_cost,0), parts_cost=0, external_parts_cost=0
      WHERE COALESCE(service_fee,0)=0 AND COALESCE(parts_cost,0)=0 AND COALESCE(NULLIF(actual_cost,0),estimated_cost,0)>0`);
    await client.query(`UPDATE repair_invoices SET service_fee=COALESCE(total_cost,0), parts_cost=0
      WHERE COALESCE(service_fee,0)=0 AND COALESCE(parts_cost,0)=0 AND COALESCE(total_cost,0)>0`);
    await client.query(`UPDATE repairs SET external_parts_cost=COALESCE(parts_cost,0) WHERE COALESCE(external_parts_cost,0)=0 AND COALESCE(parts_cost,0)>0`);
  });

  // 3. Upgrade legacy global unique constraints & CASCADE FK on products so purged barcodes/codes can be reused
  await runMigrationOnce('v6_3_product_constraints_upgrade', async (client) => {
    await client.query('DROP INDEX IF EXISTS idx_products_product_code_unique');
    await client.query('ALTER TABLE products DROP CONSTRAINT IF EXISTS products_barcode_key');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_product_code_active_unique ON products(UPPER(product_code)) WHERE product_code IS NOT NULL AND purged_at IS NULL');
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode_active_unique ON products(barcode) WHERE barcode IS NOT NULL AND purged_at IS NULL');
    // Replace ON DELETE CASCADE on products.category_id with ON DELETE RESTRICT
    const fkRows = await client.query(`
      SELECT tc.constraint_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
      JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
      WHERE tc.table_name='products' AND tc.constraint_type='FOREIGN KEY'
        AND kcu.column_name='category_id' AND rc.delete_rule='CASCADE'
    `);
    for (const r of fkRows.rows) {
      const cname = '"' + String(r.constraint_name).replace(/"/g, '""') + '"';
      await client.query(`ALTER TABLE products DROP CONSTRAINT IF EXISTS ${cname}`);
      await client.query('ALTER TABLE products ADD CONSTRAINT products_category_id_fkey FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT');
    }
  });
}

const DEFAULT_TEST_ACCOUNTS = [
  { name: 'Administrator', email: 'admin@store.local', password: 'admin123', role: 'admin', label: 'Admin' },
  { name: 'Store Manager', email: 'manager@store.local', password: 'manager123', role: 'manager', label: 'Manager' },
  { name: 'POS Cashier', email: 'cashier@store.local', password: 'cashier123', role: 'cashier', label: 'Cashier' },
  { name: 'Repair Technician', email: 'technician@store.local', password: 'technician123', role: 'technician', label: 'Technician' },
  { name: 'Stock Controller', email: 'stock@store.local', password: 'stock123', role: 'stock', label: 'Stock' }
];

async function seedTestRoleAccounts(db = pool, { resetPasswords = false } = {}) {
  for (const acc of DEFAULT_TEST_ACCOUNTS) {
    const email = acc.role === 'admin'
      ? String(process.env.FIRST_ADMIN_EMAIL || acc.email).trim().toLowerCase()
      : acc.email;
    const rawPass = acc.role === 'admin'
      ? String(process.env.FIRST_ADMIN_PASSWORD || acc.password)
      : acc.password;
    const hash = bcrypt.hashSync(rawPass, SALT_ROUNDS);
    if (resetPasswords) {
      await db.query(
        `INSERT INTO users(name,email,password,role,is_active)
         VALUES($1,$2,$3,$4,true)
         ON CONFLICT(email) DO UPDATE
         SET password=EXCLUDED.password, role=EXCLUDED.role, is_active=true, updated_at=NOW()`,
        [acc.name, email, hash, acc.role]
      );
    } else {
      await db.query(
        `INSERT INTO users(name,email,password,role,is_active)
         VALUES($1,$2,$3,$4,true)
         ON CONFLICT(email) DO NOTHING`,
        [acc.name, email, hash, acc.role]
      );
    }
  }
}

async function ensureSystemDefaults() {
  const settingsCount = await pool.query('SELECT COUNT(*)::int AS count FROM settings');
  if (Number(settingsCount.rows[0].count) === 0) {
    await pool.query(`INSERT INTO settings
      (store_name,address,phone,currency_symbol,currency_code,second_currency_symbol,second_currency_code,exchange_rate,tax_rate,language,demo_login_enabled)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)`,
      ['Computer Store', '', '', '$', 'USD', '៛', 'KHR', 4100, 0, 'en']);
  }

  const adminCount = await pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='admin'");
  if (Number(adminCount.rows[0].count) === 0) {
    const email = String(process.env.FIRST_ADMIN_EMAIL || 'admin@store.local').trim().toLowerCase();
    const password = String(process.env.FIRST_ADMIN_PASSWORD || 'admin123');
    const hash = bcrypt.hashSync(password, SALT_ROUNDS);
    await pool.query(`INSERT INTO users(name,email,password,role,is_active)
      VALUES($1,$2,$3,'admin',true) ON CONFLICT(email) DO NOTHING`, ['Administrator', email, hash]);
    console.log(`First admin ready: ${email}`);
  }

  // One-time seed of all 5 role test accounts (Admin, Manager, Cashier, Technician, Stock) unless DEMO_LOGIN=0
  if (process.env.DEMO_LOGIN !== '0') {
    await runMigrationOnce('v6_3_seed_5_role_test_accounts', async (client) => {
      await seedTestRoleAccounts(client, { resetPasswords: false });
    });
  }
}

async function ensureLegacyInventoryCoverage() {
  const { createInventoryUnit } = require('./utils/inventory');
  const deficits = await pool.query(`
    SELECT p.id, p.stock_qty, COUNT(iu.id)::int AS tracked
    FROM products p
    LEFT JOIN inventory_units iu ON iu.product_id = p.id AND iu.status = 'in_stock'
    WHERE p.is_active = true AND p.purged_at IS NULL AND COALESCE(p.stock_qty, 0) > 0
    GROUP BY p.id
    HAVING p.stock_qty > COUNT(iu.id)
    ORDER BY p.id
  `);
  if (!deficits.rows.length) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const row of deficits.rows) {
      const missing = Math.max(0, Number(row.stock_qty || 0) - Number(row.tracked || 0));
      for (let i = 0; i < missing; i++) {
        await createInventoryUnit(client, {
          productId: row.id,
          sourceType: 'legacy',
          notes: 'Migrated from legacy stock quantity',
          movementType: 'legacy_opening'
        });
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function seedDatabase() {
  await pool.query('SELECT 1');
  const applied = await applySchema();
  await runOneTimeMigrations();
  await ensureSystemDefaults();
  await ensureLegacyInventoryCoverage();
  console.log('Database ready. Schema statements processed:', applied);
  return { ready: true };
}

async function testConnection() {
  const result = await pool.query('SELECT NOW() AS now,current_database() AS database,current_user AS username');
  console.log('PostgreSQL connected:', result.rows[0]);
  return result.rows[0];
}

if (require.main === module) {
  (async () => {
    await testConnection();
    await seedDatabase();
    console.log('\nFresh installs contain no sample products, customers, suppliers, sales, purchases or repairs.');
    console.log('If this was an empty database, default admin is admin@store.local / admin123 unless FIRST_ADMIN_* env values were set.');
    await pool.end();
  })().catch(e => {
    console.error('Setup failed:', e.message);
    process.exit(1);
  });
}

module.exports = { pool, seedDatabase, testConnection, applySchema, ensureSystemDefaults, splitSqlStatements, DEFAULT_TEST_ACCOUNTS, seedTestRoleAccounts };
