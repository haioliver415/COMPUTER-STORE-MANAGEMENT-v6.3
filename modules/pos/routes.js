const express = require('express');
const router = express.Router();
const { pool } = require('../../config/db');
const { requireAuth, generateSaleCode, generateUniqueCode } = require('../../middleware/auth');
const { ensureProductCoverage, audit } = require('../../utils/inventory');
const { addMonthsClamped } = require('../../utils/dates');

const productStockSql = `SELECT p.*, c.name AS category_name
  FROM products p JOIN categories c ON p.category_id=c.id
  WHERE p.is_active=true AND p.purged_at IS NULL`;

router.get('/', requireAuth, async (req, res) => {
  try {
    const [productsResult, customersResult, categoriesResult] = await Promise.all([
      pool.query(`${productStockSql} ORDER BY p.name LIMIT 300`),
      pool.query('SELECT id, name, phone, email, due_balance FROM customers WHERE is_active=true ORDER BY name LIMIT 500'),
      pool.query('SELECT * FROM categories WHERE is_active=true ORDER BY name')
    ]);
    res.render('pos/index', {
      activePage: 'pos',
      pageTitle: res.locals.t('pos'),
      user: req.session.user,
      products: productsResult.rows,
      customers: customersResult.rows,
      settings: res.locals.settings,
      categories: categoriesResult.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading POS');
  }
});

router.get('/customers/search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const params = [];
    let where = 'WHERE is_active=true';
    if (q) {
      params.push('%' + q + '%');
      where += ` AND (name ILIKE $1 OR COALESCE(phone,'') ILIKE $1 OR COALESCE(email,'') ILIKE $1)`;
    }
    const rows = (await pool.query(`SELECT id,name,phone,email,due_balance FROM customers ${where} ORDER BY name LIMIT 500`, params)).rows;
    res.json({ success: true, customers: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const catId = Number(req.query.category_id) || null;
    const isScan = String(req.query.scan || '') === '1';

    if (isScan && q) {
      // Fast exact match for barcode, product_code, serial_number, or internal_code
      const unitMatch = await pool.query(
        `SELECT iu.id AS unit_id, iu.serial_number, iu.internal_code, p.*, c.name AS category_name
         FROM inventory_units iu
         JOIN products p ON p.id = iu.product_id
         JOIN categories c ON c.id = p.category_id
         WHERE p.is_active=true AND p.purged_at IS NULL AND iu.status='in_stock'
           AND (UPPER(COALESCE(iu.serial_number,''))=UPPER($1) OR UPPER(iu.internal_code)=UPPER($1))
         LIMIT 1`,
        [q]
      );
      if (unitMatch.rows.length) {
        const u = unitMatch.rows[0];
        return res.json({
          exact: true,
          matched_unit: { id: u.unit_id, serial_number: u.serial_number, internal_code: u.internal_code },
          product: u,
          rows: [u]
        });
      }
      const prodMatch = await pool.query(
        `${productStockSql} AND (UPPER(COALESCE(p.barcode,''))=UPPER($1) OR UPPER(COALESCE(p.product_code,''))=UPPER($1)) LIMIT 2`,
        [q]
      );
      if (prodMatch.rows.length === 1) {
        return res.json({ exact: true, matched_unit: null, product: prodMatch.rows[0], rows: prodMatch.rows });
      }
    }

    const params = [];
    let sql = productStockSql;
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (p.name ILIKE $1 OR COALESCE(p.barcode,'') ILIKE $1 OR COALESCE(p.product_code,'') ILIKE $1 OR COALESCE(p.model,'') ILIKE $1 OR EXISTS (SELECT 1 FROM inventory_units iu WHERE iu.product_id=p.id AND iu.status='in_stock' AND (COALESCE(iu.serial_number,'') ILIKE $1 OR iu.internal_code ILIKE $1)))`;
    }
    if (catId) {
      params.push(catId);
      sql += ` AND p.category_id=$${params.length}`;
    }
    sql += ' ORDER BY p.name LIMIT 150';
    res.json((await pool.query(sql, params)).rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/units/:productId', requireAuth, async (req, res) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ success: false, error: 'Invalid product ID.' });
    const product = await pool.query(`SELECT id,name,product_code,COALESCE(tracking_mode,'optional') AS tracking_mode,stock_qty FROM products WHERE id=$1 AND is_active=true AND purged_at IS NULL`, [productId]);
    if (!product.rows.length) return res.status(404).json({ success: false, error: 'Product not found.' });
    const units = await pool.query(`SELECT id,internal_code,serial_number,source_type,received_at FROM inventory_units
      WHERE product_id=$1 AND status='in_stock' ORDER BY received_at NULLS FIRST,id LIMIT 500`, [productId]);
    res.json({ success: true, product: product.rows[0], units: units.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/sale', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const incomingItems = Array.isArray(req.body.items) ? req.body.items : [];
    if (!incomingItems.length) throw new Error('Cart is empty.');
    const customerId = Number(req.body.customer_id) || null;
    const discountType = req.body.discount_type === 'percent' ? 'percent' : 'fixed';
    const rawDiscount = Math.max(0, Number(req.body.discount) || 0);
    const discountInput = discountType === 'percent' ? Math.min(100, rawDiscount) : rawDiscount;
    const validMethods = ['cash', 'card', 'mobile', 'credit'];
    const paymentMethod = validMethods.includes(req.body.payment_method) ? req.body.payment_method : 'cash';
    const notes = String(req.body.notes || '').trim() || null;

    await client.query('BEGIN');

    // Read authoritative store tax_rate from settings unless overridden cleanly
    const settingsRow = (await client.query('SELECT COALESCE(tax_rate, 0) AS tax_rate FROM settings ORDER BY id LIMIT 1')).rows[0];
    const storeTaxRate = Math.min(100, Math.max(0, Number(settingsRow && settingsRow.tax_rate) || 0));
    const taxRate = req.body.apply_tax === false ? 0 : storeTaxRate;

    if (customerId) {
      const custCheck = await client.query('SELECT id FROM customers WHERE id=$1 AND is_active=true', [customerId]);
      if (!custCheck.rows.length) throw new Error('Selected customer account was not found or is inactive.');
    }

    // Merge duplicate product_id entries & check global duplicate unit selections
    const mergedMap = new Map();
    const globalUnitSet = new Set();
    for (const raw of incomingItems) {
      const productId = Number(raw && raw.product_id);
      const quantity = parseInt(raw && raw.quantity, 10);
      if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
        throw new Error('Invalid sale item.');
      }
      const unitIds = Array.isArray(raw.unit_ids) ? raw.unit_ids.map(Number).filter(Number.isInteger) : [];
      for (const uid of unitIds) {
        if (globalUnitSet.has(uid)) throw new Error('Duplicate Serial / Unit selection in cart.');
        globalUnitSet.add(uid);
      }
      if (mergedMap.has(productId)) {
        const prev = mergedMap.get(productId);
        prev.quantity += quantity;
        prev.unitIds.push(...unitIds);
      } else {
        mergedMap.set(productId, { productId, quantity, unitIds: [...unitIds] });
      }
    }

    const validated = [];
    let subtotal = 0;
    for (const entry of mergedMap.values()) {
      const { productId, quantity, unitIds } = entry;
      const result = await client.query('SELECT * FROM products WHERE id=$1 AND is_active=true AND purged_at IS NULL FOR UPDATE', [productId]);
      if (!result.rows.length) throw new Error('A product in the cart no longer exists.');
      const product = result.rows[0];
      if (Number(product.stock_qty) < quantity) throw new Error(`${product.name}: only ${product.stock_qty} unit(s) available.`);
      await ensureProductCoverage(client, productId, Number(product.stock_qty), req.session.user.id);
      if (unitIds.length && unitIds.length !== quantity) throw new Error(`${product.name}: selected Unit count must match quantity.`);
      if ((product.tracking_mode || 'optional') === 'required' && unitIds.length !== quantity) {
        throw new Error(`${product.name}: select the exact Serial / Unit for every unit sold.`);
      }
      const unitPrice = Math.max(0, Number(product.sell_price) || 0);
      const lineSubtotal = Number((unitPrice * quantity).toFixed(2));
      subtotal = Number((subtotal + lineSubtotal).toFixed(2));
      validated.push({ product, productId, quantity, unitPrice, lineSubtotal, unitIds });
    }

    const rawDiscountAmt = discountType === 'percent' ? (subtotal * discountInput / 100) : Math.min(discountInput, subtotal);
    const discountAmount = Number(Math.min(subtotal, Math.max(0, rawDiscountAmt)).toFixed(2));
    const taxAmount = Number(Math.max(0, (subtotal - discountAmount) * taxRate / 100).toFixed(2));
    const totalAmount = Number(Math.max(0, subtotal - discountAmount + taxAmount).toFixed(2));

    if (paymentMethod === 'credit' && !customerId) throw new Error('Credit sale requires a customer account.');

    const hasExplicitPaid = req.body.paid_amount !== undefined && req.body.paid_amount !== null && String(req.body.paid_amount).trim() !== '';
    const paidInput = hasExplicitPaid ? Math.max(0, Number(req.body.paid_amount) || 0) : (paymentMethod === 'credit' ? 0 : totalAmount);

    if (paymentMethod !== 'credit' && paidInput + 0.005 < totalAmount) {
      throw new Error(`Paid amount ($${paidInput.toFixed(2)}) cannot be less than Total ($${totalAmount.toFixed(2)}) unless payment method is Credit.`);
    }

    const actualPaid = paymentMethod === 'credit' ? Number(Math.min(paidInput, totalAmount).toFixed(2)) : Number(paidInput.toFixed(2));
    const changeAmount = Number(Math.max(0, actualPaid - totalAmount).toFixed(2));
    const dueAmount = Number(Math.max(0, totalAmount - actualPaid).toFixed(2));

    const saleCode = await generateUniqueCode(client, 'sales', 'sale_code', generateSaleCode);
    const saleResult = await client.query(`INSERT INTO sales
      (sale_code,user_id,customer_id,subtotal,discount,discount_type,tax,total,paid_amount,change_amount,payment_method,status,notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'completed',$12) RETURNING id`,
      [saleCode, req.session.user.id, customerId, subtotal, discountAmount, discountType, taxAmount, totalAmount, actualPaid, changeAmount, paymentMethod, notes]);
    const saleId = saleResult.rows[0].id;

    const soldUnits = [];
    for (const item of validated) {
      const saleItemResult = await client.query(`INSERT INTO sale_items (sale_id,product_id,quantity,unit_price,subtotal,line_type)
        VALUES ($1,$2,$3,$4,$5,'sale') RETURNING id`, [saleId, item.productId, item.quantity, item.unitPrice, item.lineSubtotal]);
      const saleItemId = saleItemResult.rows[0].id;

      let unitsResult;
      if (item.unitIds.length) {
        unitsResult = await client.query(`SELECT * FROM inventory_units
          WHERE product_id=$1 AND status='in_stock' AND id=ANY($2::int[])
          ORDER BY received_at NULLS FIRST,id FOR UPDATE`, [item.productId, item.unitIds]);
        if (unitsResult.rows.length !== item.quantity) throw new Error(`${item.product.name}: one or more selected Serial / Units are no longer available.`);
        if ((item.product.tracking_mode || 'optional') === 'required' && unitsResult.rows.some(u => !u.serial_number || !String(u.serial_number).trim())) {
          throw new Error(`${item.product.name}: a selected unit is missing its required Serial Number.`);
        }
      } else {
        unitsResult = await client.query(`SELECT * FROM inventory_units
          WHERE product_id=$1 AND status='in_stock'
          ORDER BY received_at NULLS FIRST, id
          LIMIT $2 FOR UPDATE`, [item.productId, item.quantity]);
        if (unitsResult.rows.length < item.quantity) throw new Error(`${item.product.name}: stock tracking is incomplete.`);
      }

      const customerWarrantyEnd = Number(item.product.warranty_months) > 0
        ? addMonthsClamped(new Date(), Number(item.product.warranty_months))
        : null;

      for (const unit of unitsResult.rows) {
        await client.query(`UPDATE inventory_units SET status='sold', last_sale_id=$1, last_sale_item_id=$2,
          sold_at=NOW(), customer_warranty_end=$3, updated_at=NOW() WHERE id=$4`,
          [saleId, saleItemId, customerWarrantyEnd, unit.id]);
        await client.query(`INSERT INTO inventory_movements (inventory_unit_id,product_id,movement_type,quantity,sale_id,sale_item_id,reference,user_id)
          VALUES ($1,$2,'sale',-1,$3,$4,$5,$6)`, [unit.id, item.productId, saleId, saleItemId, saleCode, req.session.user.id]);
        soldUnits.push({ product: item.product.name, internal_code: unit.internal_code, serial_number: unit.serial_number });
      }
      await client.query('UPDATE products SET stock_qty=stock_qty-$1, updated_at=NOW() WHERE id=$2', [item.quantity, item.productId]);
    }

    if (customerId && dueAmount > 0) {
      await client.query('UPDATE customers SET due_balance=due_balance+$1 WHERE id=$2', [dueAmount, customerId]);
    }
    await audit(client, req.session.user.id, 'sale_complete', 'sale', saleId,
      `${saleCode}, ${validated.length} line(s), total=${totalAmount.toFixed(2)}, due=${dueAmount.toFixed(2)}`);
    await client.query('COMMIT');
    res.json({ success: true, sale_id: saleId, sale_code: saleCode, total: totalAmount, change: changeAmount, due: dueAmount, units: soldUnits });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(400).json({ success: false, error: err.message });
  } finally {
    client.release();
  }
});

router.get('/receipt/:id', requireAuth, async (req, res) => {
  try {
    const saleId = Number(req.params.id);
    if (!Number.isInteger(saleId) || saleId <= 0) return res.status(400).send('Invalid receipt ID');
    const [saleResult, itemsResult, movUnitsResult, fallbackUnitsResult] = await Promise.all([
      pool.query(`SELECT s.*, u.name AS cashier_name,
        COALESCE(c.name,'USER') AS customer_name, c.phone AS customer_phone
        FROM sales s LEFT JOIN users u ON s.user_id=u.id LEFT JOIN customers c ON s.customer_id=c.id WHERE s.id=$1`, [saleId]),
      pool.query(`SELECT si.*, p.name AS product_name, p.product_code, p.model
        FROM sale_items si JOIN products p ON si.product_id=p.id WHERE si.sale_id=$1 ORDER BY si.id`, [saleId]),
      pool.query(`SELECT DISTINCT ON (im.sale_item_id, iu.id) im.sale_item_id, iu.serial_number, iu.internal_code
        FROM inventory_movements im
        JOIN inventory_units iu ON iu.id = im.inventory_unit_id
        WHERE im.sale_id=$1 AND im.movement_type IN ('sale','sale_correction_replace','warranty_replacement_out')
        ORDER BY im.sale_item_id, iu.id`, [saleId]),
      pool.query(`SELECT iu.last_sale_item_id AS sale_item_id, iu.serial_number, iu.internal_code
        FROM inventory_units iu WHERE iu.last_sale_id=$1 ORDER BY iu.id`, [saleId])
    ]);
    if (!saleResult.rows.length) return res.status(404).send('Sale not found');

    const unitsByItem = {};
    const sourceRows = movUnitsResult.rows.length ? movUnitsResult.rows : fallbackUnitsResult.rows;
    sourceRows.forEach(u => {
      const k = String(u.sale_item_id || '');
      if (!unitsByItem[k]) unitsByItem[k] = [];
      const label = u.serial_number || u.internal_code;
      if (label && !unitsByItem[k].includes(label)) unitsByItem[k].push(label);
    });

    res.render('pos/receipt', {
      layout: false,
      sale: saleResult.rows[0],
      items: itemsResult.rows,
      unitsByItem,
      settings: res.locals.settings,
      autoPrint: req.query.print === '1'
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading receipt');
  }
});

module.exports = router;
