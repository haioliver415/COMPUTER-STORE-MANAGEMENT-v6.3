const ACCESS_KEYS = ['dashboard','pos','products','inventory','suppliers','customers','repairs','after_sales','reports','settings'];
const ACTION_KEYS = [
  'product_edit','product_delete','inventory_adjust','stock_count','purchase_manage',
  'customer_manage','sale_correction','repair_manage','repair_pricing','report_export'
];

function defaultAccessForRole(role) {
  if (role === 'admin') return ACCESS_KEYS.slice();
  if (role === 'manager') return ['dashboard','pos','products','inventory','suppliers','customers','repairs','after_sales','reports'];
  if (role === 'cashier') return ['pos','customers'];
  if (role === 'technician') return ['repairs'];
  if (role === 'stock') return ['inventory','suppliers','after_sales','reports'];
  return [];
}

function defaultPermissionsForRole(role) {
  if (role === 'admin') return ACTION_KEYS.slice();
  if (role === 'manager') return ACTION_KEYS.slice();
  if (role === 'cashier') return ['customer_manage'];
  if (role === 'technician') return ['repair_manage'];
  if (role === 'stock') return ['inventory_adjust','stock_count','purchase_manage','report_export'];
  return [];
}

function parseArray(value) {
  let raw = value;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (_) { raw = null; } }
  return Array.isArray(raw) ? raw : null;
}

function normalizeAccess(value, role) {
  if (role === 'admin') return ACCESS_KEYS.slice();
  const raw = parseArray(value);
  if (!raw) return defaultAccessForRole(role);
  return Array.from(new Set(raw.filter(k => ACCESS_KEYS.includes(k))));
}

function normalizePermissions(value, role) {
  if (role === 'admin') return ACTION_KEYS.slice();
  const raw = parseArray(value);
  if (!raw) return defaultPermissionsForRole(role);
  return Array.from(new Set(raw.filter(k => ACTION_KEYS.includes(k))));
}

function hasAccess(user, key) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const source = user.access_json !== undefined && user.access_json !== null ? user.access_json : user.access;
  return normalizeAccess(source, user.role).includes(key);
}

function hasPermission(user, key) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const source = user.permission_json !== undefined && user.permission_json !== null ? user.permission_json : user.permissions;
  return normalizePermissions(source, user.role).includes(key);
}

function canViewCost(user) {
  if (!user) return false;
  return user.role === 'admin' || user.role === 'manager' || hasPermission(user, 'product_edit') || hasPermission(user, 'purchase_manage');
}

function roleHome(role, access) {
  const user = { role, access };
  const preferred = role === 'cashier'
    ? ['pos','customers']
    : role === 'technician'
      ? ['repairs']
      : role === 'stock'
        ? ['inventory','suppliers','reports','after_sales']
        : ['dashboard','pos','products','inventory','reports'];
  const candidates = preferred.concat(ACCESS_KEYS.filter(k => !preferred.includes(k)));
  const found = candidates.find(k => hasAccess(user, k));
  const map = {
    dashboard:'/dashboard', pos:'/pos', products:'/products', inventory:'/inventory',
    suppliers:'/suppliers', customers:'/customers', repairs:'/repairs',
    after_sales:'/after-sales', reports:'/reports', settings:'/settings'
  };
  return map[found] || '/auth/no-access';
}

module.exports = {
  ACCESS_KEYS,
  ACTION_KEYS,
  defaultAccessForRole,
  defaultPermissionsForRole,
  normalizeAccess,
  normalizePermissions,
  hasAccess,
  hasPermission,
  canViewCost,
  roleHome
};
