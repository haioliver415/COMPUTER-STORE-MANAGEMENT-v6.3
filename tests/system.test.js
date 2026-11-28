const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ejs = require('ejs');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'backups'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

const ALL_FILES = walkFiles(ROOT);

test('1. Every JS/CJS source file passes node --check syntax verification', () => {
  const jsFiles = ALL_FILES.filter(f => /\.(js|cjs)$/.test(f) && !f.includes(path.join('public', 'vendor')));
  assert.ok(jsFiles.length >= 25, 'Expected at least 25 JS files');
  for (const file of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `Syntax error in ${path.relative(ROOT, file)}: ${r.stderr}`);
  }
});

test('2. Every EJS template compiles cleanly with zero syntax errors', () => {
  const ejsFiles = ALL_FILES.filter(f => f.endsWith('.ejs'));
  assert.equal(ejsFiles.length, 23, 'Expected all 23 EJS templates');
  for (const file of ejsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotThrow(() => {
      ejs.compile(src, { filename: file });
    }, `EJS compile error in ${path.relative(ROOT, file)}`);
  }
});

test('3. Every bi-* icon class used in views & JS is defined in public/css/icons.css', () => {
  const iconsCss = fs.readFileSync(path.join(ROOT, 'public', 'css', 'icons.css'), 'utf8');
  const defined = new Set([...iconsCss.matchAll(/\.(bi-[a-z0-9-]+)::before/g)].map(m => m[1]));
  const missing = [];
  for (const file of ALL_FILES.filter(f => /\.(ejs|js)$/.test(f) && !f.includes(path.join('public', 'vendor')))) {
    const txt = fs.readFileSync(file, 'utf8');
    for (const m of txt.matchAll(/\bbi-([a-z0-9-]+)\b/g)) {
      const cls = 'bi-' + m[1];
      if (!defined.has(cls)) missing.push(`${cls} in ${path.relative(ROOT, file)}`);
    }
  }
  assert.deepEqual(missing, [], `Missing icon definitions: ${missing.join(', ')}`);
});

test('4. Zero unescaped JSON.stringify inside inline onclick attributes across all EJS views', () => {
  const risky = [];
  for (const file of ALL_FILES.filter(f => f.endsWith('.ejs'))) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/onclick\s*=\s*["'][^"']*JSON\.stringify/.test(line)) {
        risky.push(`${path.relative(ROOT, file)}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(risky, [], `Found risky inline onclick JSON.stringify at: ${risky.join(', ')}`);
});

test('5. Date utilities prevent end-of-month overflow and UTC date drift', () => {
  const { addMonthsClamped, localDateISO } = require('../utils/dates');
  assert.equal(addMonthsClamped('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonthsClamped('2024-01-31', 1), '2024-02-29'); // Leap year
  assert.equal(addMonthsClamped('2026-03-31', 1), '2026-04-30');
  assert.equal(addMonthsClamped('2026-01-15', 12), '2027-01-15');
  assert.equal(addMonthsClamped('invalid', 3), null);
  assert.match(localDateISO(new Date()), /^\d{4}-\d{2}-\d{2}$/);
});

test('6. SQL statement splitter handles quotes, dollar-quotes, comments, and database.sql', () => {
  const { splitSqlStatements } = require('../setup');
  const sample = `
    -- comment with ; semicolon
    /* multi-line
       comment ; with ; semicolons */
    INSERT INTO notes(txt) VALUES ('hello; world''s test;');
    SELECT $tag$ inner ; semicolon $tag$;
  `;
  const parts = splitSqlStatements(sample);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /INSERT INTO notes/);
  assert.match(parts[1], /\$tag\$/);

  const schemaSql = fs.readFileSync(path.join(ROOT, 'sql', 'database.sql'), 'utf8');
  const schemaStmts = splitSqlStatements(schemaSql);
  assert.ok(schemaStmts.length >= 40, 'Expected database.sql to parse into >= 40 statements');
});

test('7. Restore SQL validator accepts valid backups and blocks dangerous SQL injection commands', () => {
  const { parseAndValidateRestoreSql } = require('../utils/backup');
  const validBackup = `-- Computer Store Management System V6.3 Backup
CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY);
TRUNCATE TABLE "users" RESTART IDENTITY CASCADE;
INSERT INTO "users" ("id") VALUES (1);
SELECT setval('users_id_seq', 1, true);`;
  const parsed = parseAndValidateRestoreSql(validBackup);
  assert.equal(parsed.length, 4);

  assert.throws(() => {
    parseAndValidateRestoreSql(validBackup + '\nCOPY users TO PROGRAM \'calc.exe\';');
  }, /forbidden SQL command/i);

  assert.throws(() => {
    parseAndValidateRestoreSql(validBackup + '\nDO $$ BEGIN PERFORM pg_read_file(\'/etc/passwd\'); END $$;');
  }, /forbidden SQL command/i);

  assert.throws(() => {
    parseAndValidateRestoreSql(validBackup + '\nALTER ROLE postgres WITH SUPERUSER;');
  }, /forbidden SQL command/i);
});

test('8. RBAC permissions, role defaults, and roleHome fallback work across all roles', () => {
  const {
    defaultAccessForRole,
    defaultPermissionsForRole,
    hasAccess,
    hasPermission,
    roleHome,
    canViewCost
  } = require('../modules/shared/permissions');

  assert.deepEqual(defaultAccessForRole('cashier'), ['pos', 'customers']);
  assert.deepEqual(defaultPermissionsForRole('cashier'), ['customer_manage']);
  assert.ok(defaultAccessForRole('stock').includes('suppliers'));
  assert.ok(defaultPermissionsForRole('stock').includes('purchase_manage'));
  assert.ok(defaultPermissionsForRole('stock').includes('inventory_adjust'));
  assert.ok(defaultPermissionsForRole('stock').includes('stock_count'));

  // Custom access fallback: cashier granted ONLY 'repairs' should land on /repairs, not /auth/no-access!
  assert.equal(roleHome('cashier', ['repairs']), '/repairs');
  assert.equal(roleHome('technician', ['products']), '/products');
  assert.equal(roleHome('cashier', []), '/auth/no-access');

  // Empty array access_json explicitly revokes access
  assert.equal(hasAccess({ role: 'cashier', access_json: [] }, 'pos'), false);
  assert.equal(hasPermission({ role: 'manager', permission_json: [] }, 'product_delete'), false);
  assert.equal(canViewCost({ role: 'cashier', permission_json: [] }), false);
  assert.equal(canViewCost({ role: 'admin' }), true);
});

test('9. CSRF middleware enforces tokens on POST and allows valid header/body tokens', () => {
  const { csrfProtection } = require('../middleware/csrf');
  const reqGet = { method: 'GET', session: {}, get: () => '', path: '/dashboard' };
  const resGet = { locals: {} };
  let nextCalled = false;
  csrfProtection(reqGet, resGet, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.ok(resGet.locals.csrfToken.length >= 64);

  // Reject POST without token (JSON request)
  let statusSet = 200, jsonBody = null;
  const reqBad = {
    method: 'POST',
    session: reqGet.session,
    body: {},
    query: {},
    path: '/api/test',
    get: (h) => (h.toLowerCase() === 'accept' ? 'application/json' : '')
  };
  const resBad = {
    locals: {},
    status(c) { statusSet = c; return this; },
    json(b) { jsonBody = b; return this; }
  };
  csrfProtection(reqBad, resBad, () => {});
  assert.equal(statusSet, 403);
  assert.equal(jsonBody.success, false);

  // Accept POST with matching X-CSRF-Token
  let postPassed = false;
  const reqGood = {
    method: 'POST',
    session: reqGet.session,
    body: {},
    query: {},
    path: '/pos/sale',
    get: (h) => (h.toLowerCase() === 'x-csrf-token' ? resGet.locals.csrfToken : '')
  };
  csrfProtection(reqGood, { locals: {} }, () => { postPassed = true; });
  assert.equal(postPassed, true);
});

test('10. Khmer i18n dictionary covers every English key and every t() call in views/modules', () => {
  const { dictionaries, translator } = require('../modules/shared/i18n');
  const enKeys = Object.keys(dictionaries.en);
  const kmKeys = Object.keys(dictionaries.km);
  const missingInKm = enKeys.filter(k => !kmKeys.includes(k));
  assert.deepEqual(missingInKm, []);
  const tKm = translator('km');
  assert.equal(tKm('change_password'), 'ប្ដូរលេខសម្ងាត់');

  const missingUsed = [];
  const targetFiles = ALL_FILES.filter(f => f.endsWith('.ejs') || f.startsWith(path.join(ROOT, 'modules')));
  for (const f of targetFiles) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*['"]([a-z0-9_]+)['"]\s*\)/g)) {
      if (!dictionaries.en[m[1]] || !dictionaries.km[m[1]]) {
        missingUsed.push(`${m[1]} (${path.relative(ROOT, f)})`);
      }
    }
  }
  assert.deepEqual(missingUsed, [], `Missing i18n keys: ${missingUsed.join(', ')}`);
});

test('11. Spreadsheet export sanitizer blocks CSV/Excel formula injection while preserving numbers', () => {
  const reportsRouter = require('../modules/reports/routes');
  const { sanitizeSpreadsheetValue } = reportsRouter;
  assert.equal(sanitizeSpreadsheetValue('=cmd|\'/C calc\'!A0'), "'=cmd|'/C calc'!A0");
  assert.equal(sanitizeSpreadsheetValue('+SUM(A1:A5)'), "'+SUM(A1:A5)");
  assert.equal(sanitizeSpreadsheetValue('@HYPERLINK("http://evil")'), "'@HYPERLINK(\"http://evil\")");
  assert.equal(sanitizeSpreadsheetValue('-10+20'), "'-10+20");
  assert.equal(sanitizeSpreadsheetValue('-125.50'), '-125.50');
  assert.equal(sanitizeSpreadsheetValue(-42), -42);
  assert.equal(sanitizeSpreadsheetValue('ASUS Vivobook 15'), 'ASUS Vivobook 15');
});
