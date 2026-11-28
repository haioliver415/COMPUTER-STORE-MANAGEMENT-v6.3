function pad2(n) {
  return String(n).padStart(2, '0');
}

function toLocalDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const str = String(value).trim();
  const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]) - 1;
    const d = Number(dateOnly[3]);
    const dt = new Date(y, m, d);
    if (dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d) return dt;
    return null;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

function localDateISO(value = new Date()) {
  const dt = toLocalDate(value);
  if (!dt) return null;
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function localCompactDate(value = new Date()) {
  const iso = localDateISO(value) || localDateISO(new Date());
  return iso.replace(/-/g, '');
}

function addMonthsClamped(value, months) {
  const count = Number(months);
  if (!value || !Number.isFinite(count) || count <= 0) return null;
  const start = toLocalDate(value);
  if (!start) return null;
  const origDay = start.getDate();
  const targetMonthIndex = start.getMonth() + Math.trunc(count);
  const targetYear = start.getFullYear() + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTarget = new Date(targetYear, normalizedMonth + 1, 0).getDate();
  const clampedDay = Math.min(origDay, lastDayOfTarget);
  return localDateISO(new Date(targetYear, normalizedMonth, clampedDay));
}

function isValidDateInput(value) {
  if (!value) return false;
  return Boolean(toLocalDate(value));
}

module.exports = {
  localDateISO,
  localCompactDate,
  addMonthsClamped,
  toLocalDate,
  isValidDateInput
};
