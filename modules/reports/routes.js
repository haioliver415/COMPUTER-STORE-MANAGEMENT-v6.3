const express = require('express');
const ExcelJS = require('exceljs');
const router = express.Router();
const { pool } = require('../../config/db');
const { requireAuth, requirePermission } = require('../../middleware/auth');
const { canViewCost, hasAccess } = require('../shared/permissions');

const stockColumns = {
  no: ['No.', '__row_no'],
  product_code: ['Product Code', 'product_code'],
  name: ['Product Name', 'name'],
  model: ['Model', 'model'],
  category: ['Category', 'category_name'],
  tracking: ['Tracking', 'tracking_mode'],
  system_qty: ['System Qty', 'stock_qty'],
  min_stock: ['Min Stock', 'min_stock'],
  status: ['Status', 'stock_status'],
  own: ['Own Stock', 'own_stock'],
  dealer: ['Dealer Stock', 'dealer_stock'],
  legacy: ['Legacy Stock', 'legacy_stock'],
  damaged: ['Damaged', 'damaged_stock'],
  lost: ['Lost', 'lost_stock'],
  buy_price: ['Buy Price', 'buy_price'],
  sell_price: ['Sell Price', 'sell_price']
};

const salesColumns = {
  sale_code: ['Sale Code', 'sale_code'],
  date: ['Date', 'created_at'],
  customer: ['Customer', 'customer_name'],
  cashier: ['Cashier', 'cashier_name'],
  subtotal: ['Subtotal', 'subtotal'],
  discount: ['Discount', 'discount'],
  tax: ['Tax', 'tax'],
  total: ['Total', 'total'],
  payment: ['Payment', 'payment_method'],
  status: ['Status', 'status']
};

const repairColumns = {
  ticket: ['Ticket', 'ticket_code'],
  date: ['Date', 'created_at'],
  customer: ['Customer', 'customer_name'],
  phone: ['Phone', 'customer_phone'],
  device: ['Device', 'device_type'],
  model: ['Model', 'device_model'],
  status: ['Status', 'status'],
  technician: ['Technician', 'tech_name'],
  service_fee: ['Service Fee', 'service_fee'],
  parts_cost: ['Parts Cost', 'parts_cost'],
  total: ['Total Cost', 'display_total']
};

function canSeeStoreReports(user) {
  if (!user) return false;
  return ['admin', 'manager'].includes(user.role) || hasAccess(user, 'pos') || hasAccess(user, 'dashboard');
}

function stockColumnMapFor(user) {
  if (!canViewCost(user)) {
    const safe = { ...stockColumns };
    delete safe.buy_price;
    return safe;
  }
  return stockColumns;
}

function picked(req, map) {
  const raw = String(req.query.columns || '').split(',').filter(Boolean);
  const keys = raw.filter(k => map[k]);
  return (keys.length ? keys : Object.keys(map)).map(k => ({ key: k, label: map[k][0], field: map[k][1] }));
}

// Neutralize CSV / Excel formula injection (=, +, -, @, tab, CR) while keeping negative numbers intact
function sanitizeSpreadsheetValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const str = String(value);
  const trimmed = str.trimStart();
  if (/^[=+\-@\t\r]/.test(trimmed) && !/^-\d+(\.\d+)?$/.test(trimmed)) {
    return "'" + str;
  }
  return str;
}

function buildSalesDateFilter(query) {
  let where = "WHERE s.status <> 'cancelled'";
  const params = [];
  const period = String(query.period || '');
  if (query.start_date) {
    params.push(String(query.start_date));
    where += ` AND s.created_at::date >= $${params.length}::date`;
  }
  if (query.end_date) {
    params.push(String(query.end_date));
    where += ` AND s.created_at::date <= $${params.length}::date`;
  }
  if (!query.start_date && !query.end_date) {
    if (period === 'today') where += ' AND s.created_at::date = CURRENT_DATE';
    else if (period === 'week') where += " AND s.created_at >= date_trunc('week', CURRENT_DATE)";
    else if (period === 'month') where += " AND s.created_at >= date_trunc('month', CURRENT_DATE)";
  }
  return { where, params };
}

async function stockRows() {
  const r = await pool.query(`SELECT p.id, p.product_code, p.name, p.model, c.name AS category_name, COALESCE(p.tracking_mode,'optional') AS tracking_mode,
    p.stock_qty, p.min_stock, p.buy_price, p.sell_price,
    CASE WHEN p.stock_qty<=0 THEN 'OUT STOCK' WHEN p.stock_qty<=p.min_stock THEN 'LOW' ELSE 'OK' END AS stock_status,
    COUNT(iu.id) FILTER(WHERE iu.status='in_stock' AND iu.source_type='own')::int AS own_stock,
    COUNT(iu.id) FILTER(WHERE iu.status='in_stock' AND iu.source_type='dealer')::int AS dealer_stock,
    COUNT(iu.id) FILTER(WHERE iu.status='in_stock' AND iu.source_type='legacy')::int AS legacy_stock,
    COUNT(iu.id) FILTER(WHERE iu.status='damaged')::int AS damaged_stock,
    COUNT(iu.id) FILTER(WHERE iu.status='lost')::int AS lost_stock
    FROM products p JOIN categories c ON c.id=p.category_id LEFT JOIN inventory_units iu ON iu.product_id=p.id
    WHERE p.is_active=true AND p.purged_at IS NULL GROUP BY p.id,c.name ORDER BY c.name,p.name`);
  return r.rows;
}

async function saleRows(query = {}) {
  const { where, params } = buildSalesDateFilter(query);
  return (await pool.query(
    `SELECT s.*, COALESCE(c.name,'USER') AS customer_name, u.name AS cashier_name
     FROM sales s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.user_id
     ${where} ORDER BY s.created_at DESC`,
    params
  )).rows;
}

async function repairRows() {
  return (await pool.query(
    `SELECT r.*, COALESCE(c.name,r.customer_name,'Walk-in User') AS customer_name,
            COALESCE(c.phone,r.customer_phone) AS customer_phone, u.name AS tech_name,
            (COALESCE(r.service_fee,0) + COALESCE(r.parts_cost,0)) AS display_total
     FROM repairs r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.assigned_technician_id
     ORDER BY r.created_at DESC`
  )).rows;
}

function validateReportType(req, res, next) {
  const type = String(req.params.type || '');
  if (!['stock', 'sales', 'repairs'].includes(type)) {
    return res.status(400).send('Invalid report type.');
  }
  if (!canSeeStoreReports(req.session.user) && type !== 'stock') {
    return res.status(403).send('Your role can export Stock Report only.');
  }
  next();
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const stock = await stockRows();
    const showFullReports = canSeeStoreReports(req.session.user);
    const repairs = showFullReports ? await repairRows() : [];
    res.render('reports/index', {
      activePage: 'reports',
      pageTitle: res.locals.t('reports'),
      user: req.session.user,
      showFullReports,
      stock,
      repairs,
      stockColumnOptions: stockColumnMapFor(req.session.user)
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading reports');
  }
});

router.get('/api/sales', requireAuth, async (req, res) => {
  try {
    if (!canSeeStoreReports(req.session.user)) return res.status(403).json({ error: 'Access Disabled' });
    const { where, params } = buildSalesDateFilter(req.query);
    const rows = (await pool.query(
      `SELECT s.*, COALESCE(c.name,'USER') AS customer_name
       FROM sales s LEFT JOIN customers c ON c.id=s.customer_id
       ${where} ORDER BY s.created_at DESC`,
      params
    )).rows;

    // Accurate net profit using historical unit cost_price (fallback p.buy_price) minus sale-level discounts
    const profitRes = await pool.query(`
      WITH sale_gross AS (
        SELECT
          s.id,
          COALESCE(s.discount, 0) AS discount,
          SUM(
            CASE WHEN COALESCE(si.line_type,'sale') IN ('sale','correction_replacement')
              THEN (si.unit_price - COALESCE(uc.avg_unit_cost, p.buy_price, 0)) * GREATEST(0, si.quantity - COALESCE(si.returned_quantity, 0))
              ELSE 0
            END
          ) AS line_margin
        FROM sales s
        LEFT JOIN sale_items si ON si.sale_id = s.id
        LEFT JOIN products p ON p.id = si.product_id
        LEFT JOIN LATERAL (
          SELECT AVG(NULLIF(iu.cost_price, 0)) AS avg_unit_cost
          FROM inventory_movements im
          JOIN inventory_units iu ON iu.id = im.inventory_unit_id
          WHERE im.sale_item_id = si.id AND im.movement_type IN ('sale','sale_correction_replace')
        ) uc ON true
        ${where}
        GROUP BY s.id, s.discount
      )
      SELECT COALESCE(SUM(line_margin - discount), 0) AS profit FROM sale_gross
    `, params);

    res.json({ sales: rows, profit: Number(profitRes.rows[0].profit) || 0 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/best-products', requireAuth, async (req, res) => {
  try {
    if (!canSeeStoreReports(req.session.user)) return res.status(403).json({ error: 'Access Disabled' });
    const r = await pool.query(`
      SELECT p.name,
        SUM(GREATEST(0, si.quantity - COALESCE(si.returned_quantity, 0)))::int AS total_qty,
        SUM(si.unit_price * GREATEST(0, si.quantity - COALESCE(si.returned_quantity, 0))) AS total_revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      JOIN products p ON p.id = si.product_id
      WHERE s.status <> 'cancelled' AND COALESCE(si.line_type,'sale') IN ('sale','correction_replacement')
      GROUP BY p.id
      HAVING SUM(GREATEST(0, si.quantity - COALESCE(si.returned_quantity, 0))) > 0
      ORDER BY total_qty DESC LIMIT 10
    `);
    res.json(r.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/stock-audit/print', requireAuth, requirePermission('report_export'), async (req, res) => {
  try {
    const columns = picked(req, stockColumnMapFor(req.session.user));
    const rows = await stockRows();
    res.render('reports/stock-audit-print', { layout: false, settings: res.locals.settings, columns, rows });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error generating stock count sheet');
  }
});

router.get('/export/:type', requireAuth, requirePermission('report_export'), validateReportType, async (req, res) => {
  try {
    const type = req.params.type;
    let map, rows;
    if (type === 'stock') { map = stockColumnMapFor(req.session.user); rows = await stockRows(); }
    else if (type === 'repairs') { map = repairColumns; rows = await repairRows(); }
    else { map = salesColumns; rows = await saleRows(req.query); }

    const cols = picked(req, map);
    const escCsv = v => '"' + String(sanitizeSpreadsheetValue(v)).replace(/"/g, '""') + '"';
    let csv = '\ufeff' + cols.map(c => escCsv(c.label)).join(',') + '\n';
    rows.forEach((row, index) => {
      csv += cols.map(c => {
        const v = c.field === '__row_no' ? index + 1 : row[c.field];
        return escCsv(v);
      }).join(',') + '\n';
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${type}-report.csv"`);
    res.send(csv);
  } catch (err) {
    console.error(err);
    res.status(500).send(err.message);
  }
});

router.get('/export-excel/:type', requireAuth, requirePermission('report_export'), validateReportType, async (req, res) => {
  try {
    const type = req.params.type;
    let map, rows;
    if (type === 'stock') { map = stockColumnMapFor(req.session.user); rows = await stockRows(); }
    else if (type === 'repairs') { map = repairColumns; rows = await repairRows(); }
    else { map = salesColumns; rows = await saleRows(req.query); }

    const cols = picked(req, map);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Report');
    ws.columns = cols.map(c => ({ header: c.label, key: c.key, width: Math.max(12, c.label.length + 4) }));
    rows.forEach((row, index) => {
      const out = {};
      cols.forEach(c => {
        const rawVal = c.field === '__row_no' ? index + 1 : row[c.field];
        out[c.key] = sanitizeSpreadsheetValue(rawVal);
      });
      const r = ws.addRow(out);
      r.height = 18;
      r.alignment = { vertical: 'middle', wrapText: false };
    });
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).height = 20;
    ws.getRow(1).alignment = { vertical: 'middle', wrapText: false };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${type}-report.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send(err.message);
  }
});

router.sanitizeSpreadsheetValue = sanitizeSpreadsheetValue;
module.exports = router;
