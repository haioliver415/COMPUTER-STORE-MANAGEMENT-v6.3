const express = require('express');
const router = express.Router();
const { pool } = require('../../config/db');
const { requireAuth } = require('../../middleware/auth');
const moment = require('moment');

router.get('/', requireAuth, async (req, res) => {
  try {
    const today = moment().format('YYYY-MM-DD');
    const monthStart = moment().startOf('month').format('YYYY-MM-DD');
    const sevenDaysAgo = moment().subtract(6, 'days').format('YYYY-MM-DD');

    const [
      todaySalesResult,
      monthSalesResult,
      totalProductsResult,
      lowStockResult,
      pendingRepairsResult,
      recentSalesResult,
      pendingRepairsResult2,
      dailySalesResult,
      paymentMethodsResult,
      bestProductsResult
    ] = await Promise.all([
      pool.query("SELECT COALESCE(SUM(total), 0) AS total_sales, COUNT(*)::int AS sale_count FROM sales WHERE status <> 'cancelled' AND created_at::date = $1::date", [today]),
      pool.query("SELECT COALESCE(SUM(total), 0) AS total_sales, COUNT(*)::int AS sale_count FROM sales WHERE status <> 'cancelled' AND created_at::date >= $1::date", [monthStart]),
      pool.query('SELECT COUNT(*)::int AS count FROM products WHERE is_active = true AND purged_at IS NULL'),
      pool.query('SELECT COUNT(*)::int AS count FROM products WHERE stock_qty <= min_stock AND is_active = true AND purged_at IS NULL'),
      pool.query("SELECT COUNT(*)::int AS count FROM repairs WHERE status NOT IN ('delivered','finished')"),
      pool.query(`SELECT s.*, u.name AS cashier_name, c.name AS customer_name FROM sales s LEFT JOIN users u ON s.user_id = u.id LEFT JOIN customers c ON s.customer_id = c.id WHERE s.status <> 'cancelled' ORDER BY s.created_at DESC LIMIT 5`),
      pool.query(`SELECT r.*, COALESCE(c.name,r.customer_name,'Walk-in User') AS customer_name, u.name AS tech_name,
        COALESCE(NULLIF(COALESCE(r.service_fee,0)+COALESCE(r.parts_cost,0),0), NULLIF(r.actual_cost,0), r.estimated_cost, 0) AS display_total
        FROM repairs r LEFT JOIN customers c ON r.customer_id = c.id LEFT JOIN users u ON r.assigned_technician_id = u.id
        WHERE r.status NOT IN ('delivered','finished') ORDER BY r.created_at DESC LIMIT 5`),
      pool.query(`SELECT TO_CHAR(created_at::date, 'YYYY-MM-DD') AS day, COALESCE(SUM(total), 0) AS revenue
        FROM sales WHERE status <> 'cancelled' AND created_at::date >= $1::date
        GROUP BY created_at::date ORDER BY created_at::date`, [sevenDaysAgo]),
      pool.query(`SELECT LOWER(COALESCE(payment_method,'cash')) AS method, COALESCE(SUM(total), 0) AS amount
        FROM sales WHERE status <> 'cancelled' AND created_at::date >= $1::date
        GROUP BY LOWER(COALESCE(payment_method,'cash'))`, [monthStart]),
      pool.query(`SELECT p.name, p.product_code,
        SUM(GREATEST(0, si.quantity - COALESCE(si.returned_quantity,0)))::int AS total_qty,
        SUM(si.unit_price * GREATEST(0, si.quantity - COALESCE(si.returned_quantity,0))) AS total_revenue
        FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
        WHERE s.status <> 'cancelled' AND COALESCE(si.line_type,'sale') IN ('sale','correction_replacement')
        GROUP BY p.id HAVING SUM(GREATEST(0, si.quantity - COALESCE(si.returned_quantity,0))) > 0
        ORDER BY total_qty DESC LIMIT 5`)
    ]);

    const dayMap = new Map(dailySalesResult.rows.map(r => [r.day, Number(r.revenue) || 0]));
    const chartDays = [];
    const chartTotals = [];
    for (let i = 6; i >= 0; i--) {
      const m = moment().subtract(i, 'days');
      const key = m.format('YYYY-MM-DD');
      chartDays.push(m.format('ddd DD'));
      chartTotals.push(dayMap.get(key) || 0);
    }

    const payOrder = ['cash', 'card', 'mobile', 'credit'];
    const payLabels = ['Cash', 'Card', 'Mobile', 'Credit'];
    const payMap = new Map(paymentMethodsResult.rows.map(r => [r.method, Number(r.amount) || 0]));
    const payValues = payOrder.map(k => payMap.get(k) || 0);

    res.render('dashboard/index', {
      user: req.session.user,
      activePage: 'dashboard',
      pageTitle: res.locals.t('dashboard'),
      todaySales: todaySalesResult.rows[0],
      monthSales: monthSalesResult.rows[0],
      totalProducts: { count: totalProductsResult.rows[0].count },
      lowStock: { count: lowStockResult.rows[0].count },
      pendingRepairs: { count: pendingRepairsResult.rows[0].count },
      recentSales: recentSalesResult.rows,
      pendingRepairsList: pendingRepairsResult2.rows,
      bestProducts: bestProductsResult.rows,
      chartData: { days: chartDays, totals: chartTotals, payLabels, payValues },
      moment
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error loading dashboard');
  }
});

module.exports = router;
