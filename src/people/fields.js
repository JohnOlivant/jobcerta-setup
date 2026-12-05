// The fields Setup collects for each person, the column names it recognises for each (from the
// Jobcerta people template, Xero Payroll's employee export and Xero's contacts export) and how each
// is cleaned. HR is the master for all of these; Setup only stages and checks them.
import * as n from '../normalise.js';

export const ENGAGEMENT = {
  paye: ['PAYE employee', 'paye', 'employee', 'employed', 'full time', 'part time', 'full-time', 'part-time'],
  apprentice: ['Apprentice', 'apprentice'],
  casual: ['Casual', 'casual', 'zero hours', 'zero-hours'],
  cis: ['CIS subcontractor', 'cis', 'subcontractor', 'self-employed', 'self employed'],
  agency: ['Agency worker', 'agency'],
};

export const PAY_BASIS = {
  hourly: ['Hourly', 'hourly', 'hour', 'per hour'],
  daily: ['Day rate', 'day rate', 'daily', 'day', 'per day'],
  salary: ['Annual salary', 'salary', 'annual', 'salaried', 'per year'],
};

export const PATTERN = {
  five_day_39: ['Five-day, 39 hours', 'five-day', '5 day', 'five day', 'mon-fri', 'monday to friday'],
  four_day: ['Four-day', 'four-day', '4 day', 'four day'],
  irregular: ['Irregular hours', 'irregular', 'irregular hours', 'variable'],
};

export const RTW_METHOD = {
  manual: ['Manual document check', 'manual', 'document', 'passport', 'manual check'],
  share_code: ['Online share code', 'share code', 'online', 'online check'],
  idvt: ['IDVT (digital ID check)', 'idvt', 'digital id'],
};

export const CIS_RATE = {'0': ['0%', '0', 'gross'], '20': ['20%', '20', 'net', 'standard'], '30': ['30%', '30', 'unmatched', 'higher']};

/** Cards and tickets the template has columns for. Each becomes an HR qualification. */
export const CARDS = [
  {code: 'CSCS', label: 'CSCS card', siteRole: true},
  {code: 'ECS', label: 'ECS card', siteRole: true},
  {code: 'SMSTS', label: 'SMSTS'},
  {code: 'SSSTS', label: 'SSSTS'},
  {code: 'IPAF', label: 'IPAF'},
  {code: 'PASMA', label: 'PASMA'},
  {code: '18TH', label: '18th Edition'},
  {code: 'FAW', label: 'First aid at work'},
];

const f = (key, label, clean, aliases = [], extra = {}) => ({key, label, clean, aliases: [label, ...aliases].map((a) => a.toLowerCase()), ...extra});

export const FIELDS = [
  f('first_name', 'First name', (v) => n.text(v, 100), ['firstname', 'forename', 'given name']),
  f('last_name', 'Last name', (v) => n.text(v, 100), ['lastname', 'surname', 'family name']),
  f('full_name', 'Full name', (v) => n.text(v, 200), ['name', 'employee name', 'employee', '*contactname', 'contactname', 'contact name'], {hidden: true}),
  f('preferred_name', 'Preferred name', (v) => n.text(v, 100), ['known as', 'nickname']),
  f('email', 'Work email', n.email, ['email', 'email address', 'emailaddress', 'work email address']),
  f('phone', 'Mobile', n.phone, ['phone', 'mobile number', 'phone number', 'mobile phone', 'phonenumber', 'mobilenumber']),
  f('date_of_birth', 'Date of birth', n.date, ['dob', 'birth date', 'date of birth (dd/mm/yyyy)']),
  f('ni_number', 'NI number', n.niNumber, ['national insurance number', 'ni no', 'nino', 'national insurance', 'ni']),
  f('address_line1', 'Address line 1', (v) => n.text(v, 200), ['address 1', 'address', 'poaddressline1', 'street']),
  f('address_line2', 'Address line 2', (v) => n.text(v, 200), ['address 2', 'poaddressline2']),
  f('town', 'Town', (v) => n.text(v, 100), ['city', 'pocity', 'town/city']),
  f('postcode', 'Postcode', n.postcode, ['post code', 'popostalcode', 'postal code', 'zip']),
  f('engagement_type', 'Engagement type', (v) => n.oneOf(v, ENGAGEMENT), ['employment type', 'contract type', 'type']),
  f('job_title', 'Job title', (v) => n.text(v, 120), ['role', 'position', 'job role', 'occupation']),
  f('department', 'Department', (v) => n.text(v, 120), ['team']),
  f('manager', 'Line manager', (v) => n.text(v, 254), ['manager', 'supervisor', 'reports to']),
  f('start_date', 'Start date', n.date, ['employment start date', 'date started', 'joined']),
  f('continuous_service_date', 'Continuous service date', n.date, ['continuous employment date']),
  f('contracted_hours', 'Contracted hours a week', (v) => n.amount(v, {max: 80}), ['contracted hours', 'hours per week', 'weekly hours']),
  f('working_pattern', 'Working pattern', (v) => n.oneOf(v, PATTERN), ['pattern', 'work pattern']),
  f('pay_basis', 'Pay basis', (v) => n.oneOf(v, PAY_BASIS), ['pay type', 'rate type', 'pay frequency type']),
  f('pay_rate', 'Pay rate (£)', (v) => n.amount(v, {max: 1000000}), ['pay rate', 'rate', 'ordinary earnings rate', 'hourly rate', 'salary', 'annual salary']),
  f('pay_grade', 'Grade', (v) => n.text(v, 60), ['pay grade', 'jib grade']),
  f('xero_employee_id', 'Xero employee ID', (v) => n.text(v, 60), ['employee id', 'employeeid', 'payroll id', 'employee number', 'payroll number']),
  f('utr', 'UTR', n.utr, ['unique taxpayer reference', 'taxnumber', 'tax number']),
  f('cis_rate', 'CIS deduction rate', (v) => n.oneOf(v, CIS_RATE), ['cis rate', 'deduction rate', 'cis deduction']),
  f('cis_verified_on', 'CIS verified on', n.date, ['cis verification date', 'verified on']),
  f('trading_name', 'Trading name', (v) => n.text(v, 200), ['company name', 'business name']),
  f('emergency_name', 'Emergency contact name', (v) => n.text(v, 120), ['emergency contact', 'next of kin']),
  f('emergency_relationship', 'Emergency contact relationship', (v) => n.text(v, 60), ['relationship']),
  f('emergency_phone', 'Emergency contact phone', n.phone, ['emergency phone', 'next of kin phone']),
  f('rtw_method', 'Right to work: method', (v) => n.oneOf(v, RTW_METHOD), ['right to work method', 'rtw method']),
  f('rtw_checked_on', 'Right to work: checked on', n.date, ['right to work checked', 'rtw checked on', 'rtw date']),
  f('rtw_expires_on', 'Right to work: expires on', n.date, ['right to work expiry', 'rtw expiry', 'visa expiry']),
  f('holiday_balance', 'Holiday left this leave year (days)', (v) => n.amount(v, {max: 60}), ['holiday balance', 'holiday remaining', 'leave balance', 'annual leave balance', 'holiday left']),
  ...CARDS.flatMap((c) => [
    f(`card_${c.code}_number`, `${c.label} number`, (v) => n.text(v, 60), [`${c.code} number`, `${c.code} card number`], {card: c.code}),
    f(`card_${c.code}_expires`, `${c.label} expiry`, n.date, [`${c.code} expiry`, `${c.code} expires`, `${c.label} expires`], {card: c.code}),
  ]),
];

export const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((x) => [x.key, x]));

/** Columns that hold bank details. They are dropped on upload and never stored: Xero Payroll already has them. */
export const BANK_COLUMN = /\b(bank|sort ?code|account ?(no|number)|iban|bic|swift|building society)\b/i;

/**
 * Works out which field each header holds. `remembered` is a mapping saved from an earlier upload of
 * a file with the same headers ({header: fieldKey | null}), which wins over the built-in names.
 */
export function mapHeaders(headers, remembered = {}) {
  const mapping = {}, unmapped = [], dropped = [];
  const used = new Set();
  for (const h of headers) {
    if (BANK_COLUMN.test(h)) { dropped.push(h); continue; }
    if (h in remembered) {
      mapping[h] = remembered[h];
      if (remembered[h]) used.add(remembered[h]);
      continue;
    }
    const field = FIELDS.find((x) => !used.has(x.key) && x.aliases.includes(h));
    if (field) { mapping[h] = field.key; used.add(field.key); } else { mapping[h] = null; unmapped.push(h); }
  }
  return {mapping, unmapped, dropped};
}

/** A stable name for a file's layout, so a mapping is remembered for the next file like it. */
export function layoutKey(headers) {
  return [...headers].filter((h) => !BANK_COLUMN.test(h)).sort().join('|');
}
