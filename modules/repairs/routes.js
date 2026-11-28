const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { pool } = require('../../config/db');
const { requireAuth, requirePermission, generateTicketCode, generateUniqueCode, wantsJson } = require('../../middleware/auth');
const { hasPermission } = require('../shared/permissions');
const { ensureProductCoverage, audit } = require('../../utils/inventory');

const VALID_STATUSES = ['received', 'diagnosing', 'repairing', 'ready', 'finished', 'delivered'];
const VALID_DEVICES = ['laptop', 'desktop', 'printer', 'phone', 'other'];

function invoiceCode() {
  return 'INV-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}
function moneyNum(v) { return Math.max(0, Number(v) || 0); }

async function logEvent(client, repairId, type, details, userId) {
  await client.query(
    'INSERT INTO repair_events(repair_id,event_type,details,user_id) VALUES($1,$2,$3,$4)',
    [repairId, type, details || null, userId || null]
  );
}

async function syncOrEnsureInvoice(client, repairId, serviceFee, partsCost, notes, createIfMissing = false) {
  const total = Number((moneyNum(serviceFee) + moneyNum(partsCost)).toFixed(2));
  const old = await client.query('SELECT * FROM repair_invoices WHERE repair_id=$1 ORDER BY generated_at DESC LIMIT 1', [repairId]);
  if (old.rows.length) {
    await client.query(
      'UPDATE repair_invoices SET service_fee=$1,parts_cost=$2,total_cost=$3,notes=COALESCE($4,notes) WHERE id=$5',
      [moneyNum(serviceFee), moneyNum(partsCost), total, notes || null, old.rows[0].id]
    );
    return old.rows[0].invoice_code;
  }
  if (!createIfMissing) return null;
  const code = invoiceCode();
  await client.query(
    'INSERT INTO repair_invoices(repair_id,invoice_code,service_fee,parts_cost,total_cost,status,notes) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [repairId, code, moneyNum(serviceFee), moneyNum(partsCost), total, 'pending', notes || null]
  );
  return code;
}

async function getStockPartsTotal(client, repairId) {
  const r = await client.query('SELECT COALESCE(SUM(subtotal), 0) AS total FROM repair_parts WHERE repair_id=$1', [repairId]);
  return Number(r.rows[0].total) || 0;
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const status = String(req.query.status || '');
    const search = String(req.query.search || '');
    let sql = `SELECT r.*,COALESCE(c.name,r.customer_name,'Walk-in User') AS display_customer_name,
      COALESCE(c.phone,r.customer_phone) AS display_customer_phone,u.name AS tech_name,
      ri.invoice_code,ri.status AS invoice_status
      FROM repairs r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.assigned_technician_id
      LEFT JOIN LATERAL (SELECT * FROM repair_invoices x WHERE x.repair_id=r.id ORDER BY x.generated_at DESC LIMIT 1) ri ON true
      WHERE 1=1`;
    const params = [];
    if (status && VALID_STATUSES.includes(status)) { params.push(status); sql += ` AND r.status=$${params.length}`; }
    if (search) {
      params.push('%' + search + '%');
      sql += ` AND (r.ticket_code ILIKE $${params.length} OR COALESCE(c.phone,r.customer_phone,'') ILIKE $${params.length} OR COALESCE(c.name,r.customer_name,'') ILIKE $${params.length} OR COALESCE(r.device_model,'') ILIKE $${params.length})`;
    }
    sql += ' ORDER BY r.created_at DESC LIMIT 300';
    const [repairs, techs] = await Promise.all([
      pool.query(sql, params),
      pool.query("SELECT id,name FROM users WHERE role='technician' AND is_active=true ORDER BY name")
    ]);
    res.render('repairs/index', {
      activePage: 'repairs',
      pageTitle: res.locals.t('repairs'),
      user: req.session.user,
      repairs: repairs.rows,
      technicians: techs.rows,
      status,
      search,
      canPrice: hasPermission(req.session.user, 'repair_pricing'),
      canManage: hasPermission(req.session.user, 'repair_manage')
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading repairs');
  }
});

router.get('/customer-suggestions', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 1) return res.json([]);
    const r = await pool.query(
      `SELECT id,name,phone,email FROM customers
       WHERE is_active=true AND (name ILIKE $1 OR COALESCE(phone,'') ILIKE $1 OR COALESCE(email,'') ILIKE $1)
       ORDER BY CASE WHEN phone=$2 THEN 0 ELSE 1 END, name LIMIT 12`,
      ['%' + q + '%', q]
    );
    res.json(r.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json([]);
  }
});

router.post('/create', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    const deviceType = VALID_DEVICES.includes(req.body.device_type) ? req.body.device_type : 'other';
    const issueDescription = String(req.body.issue_description || '').trim();
    if (!issueDescription) throw new Error('Issue description is required.');

    const customerId = Number(req.body.customer_id) || null;
    let customerName = String(req.body.customer_name || '').trim();
    let customerPhone = String(req.body.customer_phone || '').trim();

    await client.query('BEGIN');
    if (customerId) {
      const c = await client.query('SELECT name,phone FROM customers WHERE id=$1 AND is_active=true', [customerId]);
      if (c.rows.length) {
        customerName = c.rows[0].name;
        customerPhone = c.rows[0].phone || customerPhone;
      }
    }
    if (!customerName) customerName = 'Walk-in User';

    const canPrice = hasPermission(req.session.user, 'repair_pricing');
    const serviceFee = canPrice ? moneyNum(req.body.service_fee) : 0;
    const externalPartsCost = canPrice ? moneyNum(req.body.parts_cost) : 0;
    const total = Number((serviceFee + externalPartsCost).toFixed(2));
    const code = await generateUniqueCode(client, 'repairs', 'ticket_code', generateTicketCode);

    const r = await client.query(
      `INSERT INTO repairs(ticket_code,customer_id,customer_name,customer_phone,device_type,device_model,issue_description,estimated_cost,actual_cost,service_fee,parts_cost,external_parts_cost,received_items,status,created_by,assigned_technician_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$10,$11,'received',$12,$13) RETURNING *`,
      [
        code, customerId, customerName, customerPhone || null, deviceType,
        String(req.body.device_model || '').trim() || null,
        issueDescription, total, serviceFee, externalPartsCost,
        String(req.body.received_items || '').trim() || null,
        req.session.user.id,
        req.session.user.role === 'technician' ? req.session.user.id : null
      ]
    );
    await logEvent(client, r.rows[0].id, 'created', `Repair ticket received; estimate ${total.toFixed(2)} (fee ${serviceFee.toFixed(2)} + parts ${externalPartsCost.toFixed(2)})`, req.session.user.id);
    await audit(client, req.session.user.id, 'repair_create', 'repair', r.rows[0].id, code);
    await client.query('COMMIT');
    if (wantsJson(req)) return res.json({ success: true, repair: { ...r.rows[0], customer_name: customerName, customer_phone: customerPhone } });
    res.redirect('/repairs/details/' + r.rows[0].id);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    if (wantsJson(req)) return res.status(400).json({ success: false, error: err.message });
    res.status(400).send('Error creating repair: ' + err.message);
  } finally {
    client.release();
  }
});

router.get('/details/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Invalid repair ID');
    const [r, techs, invoice, events, parts, stockProducts] = await Promise.all([
      pool.query(`SELECT r.*,COALESCE(c.name,r.customer_name,'Walk-in User') AS customer_name,COALESCE(c.phone,r.customer_phone) AS customer_phone,u.name AS tech_name FROM repairs r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.assigned_technician_id WHERE r.id=$1`, [id]),
      pool.query("SELECT id,name FROM users WHERE role='technician' AND is_active=true ORDER BY name"),
      pool.query('SELECT * FROM repair_invoices WHERE repair_id=$1 ORDER BY generated_at DESC LIMIT 1', [id]),
      pool.query('SELECT e.*,u.name AS user_name FROM repair_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.repair_id=$1 ORDER BY e.created_at DESC', [id]),
      pool.query(`SELECT rp.*, p.name AS product_name, p.product_code, iu.internal_code, iu.serial_number
        FROM repair_parts rp JOIN products p ON p.id=rp.product_id
        LEFT JOIN inventory_units iu ON iu.id=rp.inventory_unit_id
        WHERE rp.repair_id=$1 ORDER BY rp.created_at ASC, rp.id ASC`, [id]),
      pool.query(`SELECT id, name, product_code, stock_qty, sell_price, buy_price, COALESCE(tracking_mode,'optional') AS tracking_mode
        FROM products WHERE is_active=true AND purged_at IS NULL AND stock_qty > 0 ORDER BY name LIMIT 400`)
    ]);
    if (!r.rows.length) return res.status(404).send('Repair not found');
    const stockPartsTotal = parts.rows.reduce((s, x) => s + (Number(x.subtotal) || 0), 0);
    res.render('repairs/details', {
      activePage: 'repairs',
      pageTitle: 'Repair Ticket',
      user: req.session.user,
      repairs: r.rows[0],
      technicians: techs.rows,
      invoice: invoice.rows[0] || null,
      events: events.rows,
      parts: parts.rows,
      stockPartsTotal,
      stockProducts: stockProducts.rows,
      canPrice: hasPermission(req.session.user, 'repair_pricing'),
      canManage: hasPermission(req.session.user, 'repair_manage'),
      success: req.query.success || '',
      errorMessage: req.query.error || ''
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading repair');
  }
});

router.get('/part-units/:productId', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ success: false, error: 'Invalid product ID.' });
    const p = await pool.query(`SELECT id,name,product_code,sell_price,COALESCE(tracking_mode,'optional') AS tracking_mode FROM products WHERE id=$1 AND is_active=true AND purged_at IS NULL`, [productId]);
    if (!p.rows.length) return res.status(404).json({ success: false, error: 'Product not found.' });
    const units = await pool.query(`SELECT id,internal_code,serial_number,source_type FROM inventory_units WHERE product_id=$1 AND status='in_stock' ORDER BY received_at NULLS FIRST,id LIMIT 300`, [productId]);
    res.json({ success: true, product: p.rows[0], units: units.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/update/:id', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    const repairId = Number(req.params.id);
    if (!Number.isInteger(repairId) || repairId <= 0) throw new Error('Invalid repair ID.');
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM repairs WHERE id=$1 FOR UPDATE', [repairId]);
    if (!current.rows.length) throw new Error('Repair not found');
    const row = current.rows[0];

    const status = req.body.status && VALID_STATUSES.includes(req.body.status) ? req.body.status : row.status;
    // Allow explicit unassign ('') vs unchanged (undefined)
    let techId = row.assigned_technician_id;
    if (req.body.assigned_technician_id !== undefined) {
      techId = String(req.body.assigned_technician_id).trim() === '' ? null : (Number(req.body.assigned_technician_id) || null);
    } else if (!techId && req.session.user.role === 'technician') {
      techId = req.session.user.id;
    }
    // Allow clearing notes to empty ('') -> null
    const notes = req.body.notes !== undefined ? (String(req.body.notes).trim() || null) : (row.notes || null);

    const canPrice = hasPermission(req.session.user, 'repair_pricing');
    const stockPartsTotal = await getStockPartsTotal(client, repairId);
    const serviceFee = canPrice && req.body.service_fee !== undefined ? moneyNum(req.body.service_fee) : moneyNum(row.service_fee);

    let externalPartsCost = moneyNum(row.external_parts_cost);
    if (canPrice) {
      if (req.body.external_parts_cost !== undefined) {
        externalPartsCost = moneyNum(req.body.external_parts_cost);
      } else if (req.body.parts_cost !== undefined) {
        externalPartsCost = Math.max(0, moneyNum(req.body.parts_cost) - stockPartsTotal);
      }
    }
    const partsCost = Number((stockPartsTotal + externalPartsCost).toFixed(2));
    const actual = Number((serviceFee + partsCost).toFixed(2));

    await client.query(
      `UPDATE repairs SET status=$1,assigned_technician_id=$2,service_fee=$3,parts_cost=$4,external_parts_cost=$5,actual_cost=$6,notes=$7,updated_at=NOW(),
       delivered_at=CASE WHEN $1='delivered' THEN COALESCE(delivered_at,NOW()) ELSE delivered_at END WHERE id=$8`,
      [status, techId, serviceFee, partsCost, externalPartsCost, actual, notes, repairId]
    );
    await logEvent(client, repairId, 'updated', `Status: ${status}; Service fee: ${serviceFee.toFixed(2)}; Parts: ${partsCost.toFixed(2)}; Total: ${actual.toFixed(2)}`, req.session.user.id);
    await syncOrEnsureInvoice(client, repairId, serviceFee, partsCost, notes, ['ready', 'finished', 'delivered'].includes(status));
    await audit(client, req.session.user.id, 'repair_update', 'repair', repairId, `status=${status}; total=${actual.toFixed(2)}`);
    await client.query('COMMIT');
    res.redirect('/repairs/details/' + repairId + '?success=' + encodeURIComponent('Repair ticket updated.'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.redirect('/repairs/details/' + req.params.id + '?error=' + encodeURIComponent(err.message));
  } finally {
    client.release();
  }
});

// Add inventory spare part to repair ticket (deducts stock & updates parts_cost automatically)
router.post('/:id/parts/add', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    const repairId = Number(req.params.id);
    const productId = Number(req.body.product_id);
    const unitId = Number(req.body.inventory_unit_id) || null;
    const qty = unitId ? 1 : Math.max(1, parseInt(req.body.quantity, 10) || 1);
    if (!Number.isInteger(repairId) || repairId <= 0) throw new Error('Invalid repair ID.');
    if (!Number.isInteger(productId) || productId <= 0) throw new Error('Select a spare part product.');

    await client.query('BEGIN');
    const repRes = await client.query('SELECT * FROM repairs WHERE id=$1 FOR UPDATE', [repairId]);
    if (!repRes.rows.length) throw new Error('Repair ticket not found.');
    const repair = repRes.rows[0];
    if (repair.status === 'delivered') throw new Error('Cannot add parts to an already delivered repair.');

    const prodRes = await client.query('SELECT * FROM products WHERE id=$1 AND is_active=true AND purged_at IS NULL FOR UPDATE', [productId]);
    if (!prodRes.rows.length) throw new Error('Spare part product not found.');
    const product = prodRes.rows[0];
    if (Number(product.stock_qty) < qty) throw new Error(`${product.name}: only ${product.stock_qty} unit(s) available in stock.`);
    await ensureProductCoverage(client, productId, Number(product.stock_qty), req.session.user.id);

    if ((product.tracking_mode || 'optional') === 'required' && (!unitId || qty !== 1)) {
      throw new Error(`${product.name} requires selecting the exact Serial / Unit (1 unit at a time).`);
    }

    const unitsRes = unitId
      ? await client.query(`SELECT * FROM inventory_units WHERE id=$1 AND product_id=$2 AND status='in_stock' FOR UPDATE`, [unitId, productId])
      : await client.query(`SELECT * FROM inventory_units WHERE product_id=$1 AND status='in_stock' ORDER BY received_at NULLS FIRST,id LIMIT $2 FOR UPDATE`, [productId, qty]);
    if (unitsRes.rows.length !== qty) throw new Error('Selected spare part unit is no longer available in stock.');

    const canPrice = hasPermission(req.session.user, 'repair_pricing');
    const defaultPrice = Number(product.sell_price) || Number(product.buy_price) || 0;
    const unitPrice = canPrice && req.body.unit_cost !== undefined && String(req.body.unit_cost).trim() !== ''
      ? moneyNum(req.body.unit_cost)
      : defaultPrice;

    for (const u of unitsRes.rows) {
      await client.query(
        `UPDATE inventory_units SET status='used_in_repair', notes=CONCAT_WS(E'\\n', NULLIF(notes,''), $1), updated_at=NOW() WHERE id=$2`,
        [`Used in repair ${repair.ticket_code}`, u.id]
      );
      await client.query(
        `INSERT INTO inventory_movements(inventory_unit_id,product_id,movement_type,quantity,reference,notes,user_id)
         VALUES($1,$2,'repair_part_use',-1,$3,$4,$5)`,
        [u.id, productId, repair.ticket_code, `Repair spare part: ${product.name}`, req.session.user.id]
      );
      await client.query(
        `INSERT INTO repair_parts(repair_id,product_id,inventory_unit_id,quantity,unit_cost,subtotal,created_by)
         VALUES($1,$2,$3,1,$4,$4,$5)`,
        [repairId, productId, u.id, unitPrice, req.session.user.id]
      );
    }
    await client.query('UPDATE products SET stock_qty=stock_qty-$1, updated_at=NOW() WHERE id=$2', [qty, productId]);

    const stockPartsTotal = await getStockPartsTotal(client, repairId);
    const partsCost = Number((stockPartsTotal + moneyNum(repair.external_parts_cost)).toFixed(2));
    const actual = Number((moneyNum(repair.service_fee) + partsCost).toFixed(2));
    await client.query('UPDATE repairs SET parts_cost=$1, actual_cost=$2, updated_at=NOW() WHERE id=$3', [partsCost, actual, repairId]);
    await syncOrEnsureInvoice(client, repairId, repair.service_fee, partsCost, repair.notes, false);
    await logEvent(client, repairId, 'part_added', `Added ${qty}x ${product.name} (@ $${unitPrice.toFixed(2)}) from stock`, req.session.user.id);
    await audit(client, req.session.user.id, 'repair_part_add', 'repair', repairId, `${repair.ticket_code}: +${qty}x ${product.name}`);
    await client.query('COMMIT');
    res.redirect('/repairs/details/' + repairId + '?success=' + encodeURIComponent(`Added ${qty}x ${product.name} from inventory.`));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.redirect('/repairs/details/' + req.params.id + '?error=' + encodeURIComponent(err.message));
  } finally {
    client.release();
  }
});

router.post('/:id/parts/:partId/remove', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    const repairId = Number(req.params.id);
    const partId = Number(req.params.partId);
    if (!Number.isInteger(repairId) || !Number.isInteger(partId)) throw new Error('Invalid part reference.');

    await client.query('BEGIN');
    const repRes = await client.query('SELECT * FROM repairs WHERE id=$1 FOR UPDATE', [repairId]);
    if (!repRes.rows.length) throw new Error('Repair ticket not found.');
    const repair = repRes.rows[0];
    if (repair.status === 'delivered') throw new Error('Cannot remove parts from a delivered repair.');

    const partRes = await client.query(
      `SELECT rp.*, p.name AS product_name FROM repair_parts rp JOIN products p ON p.id=rp.product_id
       WHERE rp.id=$1 AND rp.repair_id=$2 FOR UPDATE`,
      [partId, repairId]
    );
    if (!partRes.rows.length) throw new Error('Repair part record not found.');
    const part = partRes.rows[0];

    if (part.inventory_unit_id) {
      await client.query(`UPDATE inventory_units SET status='in_stock', updated_at=NOW() WHERE id=$1`, [part.inventory_unit_id]);
      await client.query(
        `INSERT INTO inventory_movements(inventory_unit_id,product_id,movement_type,quantity,reference,notes,user_id)
         VALUES($1,$2,'repair_part_return',1,$3,$4,$5)`,
        [part.inventory_unit_id, part.product_id, repair.ticket_code, `Returned unused part from repair`, req.session.user.id]
      );
    }
    await client.query('UPDATE products SET stock_qty=stock_qty+$1, updated_at=NOW() WHERE id=$2', [part.quantity, part.product_id]);
    await client.query('DELETE FROM repair_parts WHERE id=$1', [partId]);

    const stockPartsTotal = await getStockPartsTotal(client, repairId);
    const partsCost = Number((stockPartsTotal + moneyNum(repair.external_parts_cost)).toFixed(2));
    const actual = Number((moneyNum(repair.service_fee) + partsCost).toFixed(2));
    await client.query('UPDATE repairs SET parts_cost=$1, actual_cost=$2, updated_at=NOW() WHERE id=$3', [partsCost, actual, repairId]);
    await syncOrEnsureInvoice(client, repairId, repair.service_fee, partsCost, repair.notes, false);
    await logEvent(client, repairId, 'part_removed', `Returned ${part.quantity}x ${part.product_name} to stock`, req.session.user.id);
    await audit(client, req.session.user.id, 'repair_part_remove', 'repair', repairId, `${repair.ticket_code}: -${part.quantity}x ${part.product_name}`);
    await client.query('COMMIT');
    res.redirect('/repairs/details/' + repairId + '?success=' + encodeURIComponent(`Returned ${part.product_name} to stock.`));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.redirect('/repairs/details/' + req.params.id + '?error=' + encodeURIComponent(err.message));
  } finally {
    client.release();
  }
});

router.post('/finish/:id', requireAuth, requirePermission('repair_manage'), async (req, res) => {
  const client = await pool.connect();
  try {
    const repairId = Number(req.params.id);
    if (!Number.isInteger(repairId) || repairId <= 0) throw new Error('Invalid repair ID.');
    await client.query('BEGIN');
    const r = await client.query('SELECT * FROM repairs WHERE id=$1 FOR UPDATE', [repairId]);
    if (!r.rows.length) throw new Error('Repair not found');
    const row = r.rows[0];
    const canPrice = hasPermission(req.session.user, 'repair_pricing');
    const stockPartsTotal = await getStockPartsTotal(client, repairId);
    const serviceFee = canPrice && req.body.service_fee !== undefined ? moneyNum(req.body.service_fee) : moneyNum(row.service_fee);
    const externalPartsCost = canPrice && req.body.external_parts_cost !== undefined ? moneyNum(req.body.external_parts_cost) : moneyNum(row.external_parts_cost);
    const partsCost = Number((stockPartsTotal + externalPartsCost).toFixed(2));
    const total = Number((serviceFee + partsCost).toFixed(2));

    await client.query("UPDATE repairs SET status='finished',service_fee=$1,parts_cost=$2,external_parts_cost=$3,actual_cost=$4,updated_at=NOW() WHERE id=$5", [serviceFee, partsCost, externalPartsCost, total, repairId]);
    const inv = await syncOrEnsureInvoice(client, repairId, serviceFee, partsCost, 'Repair finished', true);
    await logEvent(client, repairId, 'finished', `Repair finished; fee ${serviceFee.toFixed(2)} + parts ${partsCost.toFixed(2)} = ${total.toFixed(2)}; invoice ${inv}`, req.session.user.id);
    await audit(client, req.session.user.id, 'repair_finish', 'repair', repairId, `${row.ticket_code}; invoice=${inv}; total=${total.toFixed(2)}`);
    await client.query('COMMIT');
    res.json({ success: true, invoice_code: inv, total });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ success: false, error: err.message });
  } finally {
    client.release();
  }
});

router.get('/print/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Invalid repair ID');
    const [r, invoice, parts] = await Promise.all([
      pool.query(`SELECT r.*,COALESCE(c.name,r.customer_name,'Walk-in User') AS customer_name,COALESCE(c.phone,r.customer_phone) AS customer_phone,u.name AS tech_name FROM repairs r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.assigned_technician_id WHERE r.id=$1`, [id]),
      pool.query('SELECT * FROM repair_invoices WHERE repair_id=$1 ORDER BY generated_at DESC LIMIT 1', [id]),
      pool.query(`SELECT rp.*, p.name AS product_name, p.product_code, iu.serial_number, iu.internal_code
        FROM repair_parts rp JOIN products p ON p.id=rp.product_id LEFT JOIN inventory_units iu ON iu.id=rp.inventory_unit_id
        WHERE rp.repair_id=$1 ORDER BY rp.id`, [id])
    ]);
    if (!r.rows.length) return res.status(404).send('Repair not found');
    res.render('repairs/print', {
      layout: false,
      repairs: r.rows[0],
      invoice: invoice.rows[0] || null,
      parts: parts.rows,
      settings: res.locals.settings,
      money: res.locals.money
    });
  } catch (err) {
    res.status(500).send(err.message);
  }
});

module.exports = router;
