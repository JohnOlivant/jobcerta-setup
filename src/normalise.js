// Turning what people type into spreadsheets into values the Jobcerta apps accept.
// Every function returns {value} or {value: null, problem} so the caller can show the row's problem
// instead of guessing. Blank input is {value: null} with no problem: whether a field is required is
// decided by the checks, not here.

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

export function text(v, max = 200) {
  if (blank(v)) return {value: null};
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (s.length > max) return {value: null, problem: `is longer than ${max} characters`};
  return {value: s};
}

/** UK National Insurance number, as HR stores it: two letters, six digits, A to D. */
export function niNumber(v) {
  if (blank(v)) return {value: null};
  const s = String(v).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{6}[A-D]$/.test(s)) return {value: null, problem: 'is not a National Insurance number (for example AB123456C)'};
  // Prefixes HMRC never issues.
  if (/^(D|F|I|Q|U|V)/.test(s[0]) || /[DFIQUVO]/.test(s[1]) || /^(BG|GB|NK|KN|TN|NT|ZZ)/.test(s.slice(0, 2))) {
    return {value: null, problem: 'has a prefix HMRC does not issue'};
  }
  return {value: s};
}

/** Unique Taxpayer Reference: ten digits (spaces and a trailing K allowed as written). */
export function utr(v) {
  if (blank(v)) return {value: null};
  const s = String(v).replace(/[\sK]/gi, '');
  if (!/^\d{10}$/.test(s)) return {value: null, problem: 'is not a ten-digit UTR'};
  return {value: s};
}

export function email(v) {
  if (blank(v)) return {value: null};
  const s = String(v).trim().toLowerCase();
  if (s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return {value: null, problem: 'is not an email address'};
  return {value: s};
}

export function phone(v) {
  if (blank(v)) return {value: null};
  let s = String(v).replace(/[^\d+]/g, '');
  // Spreadsheets drop the leading 0 of UK numbers stored as numbers.
  if (/^7\d{9}$/.test(s) || /^[12]\d{8,9}$/.test(s)) s = '0' + s;
  if (s.length < 10 || s.length > 16) return {value: null, problem: 'is not a phone number'};
  return {value: s};
}

export function postcode(v) {
  if (blank(v)) return {value: null};
  const s = String(v).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(s)) return {value: null, problem: 'is not a UK postcode'};
  return {value: `${s.slice(0, -3)} ${s.slice(-3)}`};
}

const iso = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};

/**
 * A date as YYYY-MM-DD. Accepts real spreadsheet dates, Excel serial numbers, ISO dates and UK
 * day-first dates (01/04/2025, 1.4.25, 1 Apr 2025). US month-first dates are read as UK.
 */
export function date(v) {
  if (blank(v)) return {value: null};
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return {value: null, problem: 'is not a date'};
    return {value: v.toISOString().slice(0, 10)};
  }
  if (typeof v === 'number') {
    if (v < 1 || v > 80000) return {value: null, problem: 'is not a date'};
    const ms = Math.round((v - 25569) * 86400000);
    return {value: new Date(ms).toISOString().slice(0, 10)};
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) { const r = iso(+m[1], +m[2], +m[3]); return r ? {value: r} : {value: null, problem: 'is not a real date'}; }
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/);
  if (m) {
    let y = +m[3];
    if (m[3].length === 2) y += y > 50 ? 1900 : 2000;
    const r = iso(y, +m[2], +m[1]);
    return r ? {value: r} : {value: null, problem: 'is not a real date (dates are read day first)'};
  }
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (m) {
    const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].slice(0, 3).toLowerCase());
    const r = mon >= 0 ? iso(+m[3], mon + 1, +m[1]) : null;
    return r ? {value: r} : {value: null, problem: 'is not a real date'};
  }
  return {value: null, problem: 'is not a date (use DD/MM/YYYY)'};
}

/** A non-negative amount of money or hours, as a string with no rounding (the apps use decimals). */
export function amount(v, {max = 1e9} = {}) {
  if (blank(v)) return {value: null};
  const s = typeof v === 'number' ? String(v) : String(v).replace(/[£,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return {value: null, problem: 'is not a number'};
  if (Number(s) > max) return {value: null, problem: `is more than ${max}`};
  return {value: s};
}

export function yesNo(v) {
  if (blank(v)) return {value: null};
  if (typeof v === 'boolean') return {value: v};
  const s = String(v).trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(s)) return {value: true};
  if (['no', 'n', 'false', '0'].includes(s)) return {value: false};
  return {value: null, problem: 'should be Yes or No'};
}

/** Picks one of a fixed list, matching case-insensitively against each option's words. */
export function oneOf(v, options) {
  if (blank(v)) return {value: null};
  const s = String(v).trim().toLowerCase();
  for (const [value, words] of Object.entries(options)) {
    if (value === s || words.some((w) => w.toLowerCase() === s)) return {value};
  }
  return {value: null, problem: `should be one of: ${Object.values(options).map((w) => w[0]).join(', ')}`};
}

/** A list typed into one cell, split on commas, semicolons or new lines. */
export function list(v) {
  if (blank(v)) return {value: []};
  return {value: String(v).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)};
}

export {blank};
