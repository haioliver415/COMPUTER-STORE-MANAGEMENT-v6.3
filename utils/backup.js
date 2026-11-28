const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');
const { splitSqlStatements } = require('../setup');
const { localDateISO } = require('./dates');

const BACKUP_DIR = path.resolve(__dirname, '..', 'backups');

const PREFERRED_TABLE_ORDER = [
  'schema_migrations', 'users', 'categories', 'suppliers', 'customers', 'settings', 'products',
  'sales', 'purchases', 'repairs', 'sale_items', 'purchase_items', 'repair_invoices', 'repair_parts',
  'stock_adjustments', 'inventory_units', 'purchase_receipts', 'purchase_receipt_items',
  'supplier_payments', 'customer_payments', 'sale_returns', 'sale_return_items',
  'stock_counts', 'stock_count_items', 'inventory_movements', 'warranty_claims',
  'sales_corrections', 'repair_events', 'audit_logs'
];

const EXCLUDED_BACKUP_TABLES = new Set(['user_sessions']);

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (Buffer.isBuffer(value)) return `'\\x${value.toString('hex')}'::bytea`;
  if (value instanceof Date) return `'${value.toISOString().replace(/'/g, "''")}'`;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'object') value = JSON.stringify(value);
  return `'${String(value).replace(/'/g, "''")}'`;
}

function writeChunk(stream, text) {
  return new Promise((resolve, reject) => {
    const ok = stream.write(text, 'utf8', (err) => {
      if (err) reject(err);
    });
    if (ok) resolve();
    else stream.once('drain', resolve);
  });
}

// Consistent REPEATABLE READ snapshot + streaming SQL writer (no 250MB RAM string buildup)
async function streamBackupSql(writable) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tablesResult = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
    const tables = tablesResult.rows
      .map(r => r.tablename)
      .filter(t => !EXCLUDED_BACKUP_TABLES.has(t));

    const schemaSql = fs.readFileSync(path.resolve(__dirname, '..', 'sql', 'database.sql'), 'utf8');
    await writeChunk(
      writable,
      `-- Computer Store Management System V6.3 Backup\n-- Generated: ${new Date().toISOString()}\n-- Full schema + data backup.\n\n${schemaSql}\n\n`
    );

    if (tables.length) {
      await writeChunk(writable, 'TRUNCATE TABLE ' + tables.map(quoteIdent).join(', ') + ' RESTART IDENTITY CASCADE;\n\n');
    }

    const ordered = PREFERRED_TABLE_ORDER.filter(t => tables.includes(t))
      .concat(tables.filter(t => !PREFERRED_TABLE_ORDER.includes(t)));

    for (const t of ordered) {
      const columnsResult = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
        [t]
      );
      const cols = columnsResult.rows.map(c => c.column_name);
      if (!cols.length) continue;

      const dataResult = await client.query(`SELECT * FROM ${quoteIdent(t)} ORDER BY 1`);
      if (!dataResult.rows.length) continue;

      await writeChunk(writable, `-- Data: ${t}\n`);
      const colList = cols.map(quoteIdent).join(', ');
      let batch = '';
      for (let i = 0; i < dataResult.rows.length; i++) {
        const row = dataResult.rows[i];
        batch += `INSERT INTO ${quoteIdent(t)} (${colList}) VALUES (${cols.map(c => sqlLiteral(row[c])).join(', ')});\n`;
        if (batch.length >= 65536) {
          await writeChunk(writable, batch);
          batch = '';
        }
      }
      if (batch) await writeChunk(writable, batch);
      await writeChunk(writable, '\n');
    }

    await writeChunk(writable, '-- Reset serial sequences\n');
    for (const t of tables) {
      const seqResult = await client.query("SELECT pg_get_serial_sequence($1,'id') AS seq", [t]);
      if (seqResult.rows[0] && seqResult.rows[0].seq) {
        await writeChunk(
          writable,
          `SELECT setval(${sqlLiteral(seqResult.rows[0].seq)}, COALESCE((SELECT MAX(id) FROM ${quoteIdent(t)}),1), COALESCE((SELECT MAX(id) FROM ${quoteIdent(t)}),0)>0);\n`
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function writeBackupToFile(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const out = fs.createWriteStream(filePath, { encoding: 'utf8', mode: 0o600 });
  try {
    await streamBackupSql(out);
    await new Promise((resolve, reject) => {
      out.end((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    out.destroy();
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
    throw err;
  }
}

const FORBIDDEN_SQL_PATTERNS = [
  /^\s*COPY\b/i,
  /\bPROGRAM\b/i,
  /^\s*DO\b/i,
  /^\s*(CREATE|ALTER|DROP)\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|LANGUAGE|EXTENSION|TRIGGER|EVENT|ROLE|USER|DATABASE|SERVER|FOREIGN|PUBLICATION|SUBSCRIPTION)\b/i,
  /^\s*(GRANT|REVOKE|ALTER\s+SYSTEM|SET\s+ROLE|SET\s+SESSION\s+AUTHORIZATION|RESET\s+ROLE|LISTEN|NOTIFY|PREPARE|EXECUTE)\b/i,
  /\b(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|dblink)\b/i
];

const ALLOWED_STATEMENT_PREFIX = /^\s*(CREATE\s+TABLE|ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+INDEX|TRUNCATE\s+TABLE|INSERT\s+INTO|UPDATE\s+|SELECT\s+setval\s*\()/i;

function parseAndValidateRestoreSql(rawSql) {
  if (!/Computer Store Management System V\d/i.test(rawSql) || !/CREATE TABLE IF NOT EXISTS users/i.test(rawSql)) {
    throw new Error('This file is not a recognized Computer Store database backup.');
  }
  const cleaned = rawSql.replace(/SET\s+session_replication_role\s*=\s*(replica|origin)\s*;/gi, '');
  const statements = splitSqlStatements(cleaned);
  if (!statements.length) throw new Error('Backup file contains no SQL statements.');

  for (const stmt of statements) {
    for (const bad of FORBIDDEN_SQL_PATTERNS) {
      if (bad.test(stmt)) {
        throw new Error('Backup rejected: forbidden SQL command detected.');
      }
    }
    if (!ALLOWED_STATEMENT_PREFIX.test(stmt)) {
      throw new Error(`Backup rejected: unsupported SQL statement (${stmt.slice(0, 50)}...).`);
    }
  }
  return statements;
}

async function runAutoBackupIfEnabled() {
  const sr = await pool.query('SELECT COALESCE(auto_backup_enabled, false) AS enabled, COALESCE(auto_backup_retention_days, 14)::int AS days FROM settings ORDER BY id LIMIT 1');
  const row = sr.rows[0];
  if (!row || !row.enabled) return { created: false };

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const today = localDateISO(new Date());
  const targetFile = path.join(BACKUP_DIR, `auto-backup-${today}.sql`);
  let created = false;
  if (!fs.existsSync(targetFile)) {
    await writeBackupToFile(targetFile);
    created = true;
  }

  // Prune expired auto-backups
  const keepDays = Math.min(365, Math.max(1, Number(row.days) || 14));
  const cutoffMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(BACKUP_DIR)) {
    if (!/^auto-backup-\d{4}-\d{2}-\d{2}\.sql$/.test(entry)) continue;
    const full = path.join(BACKUP_DIR, entry);
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoffMs) fs.unlinkSync(full);
    } catch (_) {}
  }
  return { created, path: targetFile };
}

module.exports = {
  BACKUP_DIR,
  quoteIdent,
  sqlLiteral,
  streamBackupSql,
  writeBackupToFile,
  parseAndValidateRestoreSql,
  runAutoBackupIfEnabled
};
