// Phase 1: people. Turns uploaded files into one staged record per person, checked against HR's
// rules, ready for review. Pure functions: storage and the HR call live elsewhere.
import {rowsFromGrid} from '../read-sheet.js';
import {FIELDS, FIELD_BY_KEY, CARDS, mapHeaders, layoutKey} from './fields.js';

export const SOURCES = {
  xero_payroll: {label: 'Xero Payroll employees', defaults: {}},
  xero_contacts: {label: 'Xero contacts (CIS subcontractors)', defaults: {engagement_type: 'cis'}},
  template: {label: 'Jobcerta people template', defaults: {}},
  own: {label: "The firm's own people list", defaults: {}},
};

// Which source wins when two disagree. Xero holds the payroll truth (identity, tax, pay); the
// template and the firm's own list hold what Xero does not (role, manager, cards).
const XERO_FIRST = new Set(['first_name', 'last_name', 'ni_number', 'date_of_birth', 'start_date', 'address_line1', 'address_line2',
  'town', 'postcode', 'xero_employee_id', 'pay_rate', 'pay_basis', 'utr', 'cis_rate', 'cis_verified_on', 'trading_name']);
const RANK = {xero_payroll: 0, xero_contacts: 1, template: 2, own: 3};

const REQUIRED = ['first_name', 'last_name', 'engagement_type', 'job_title', 'start_date'];

/** Picks the sheet that holds people: "People" in the template, otherwise the first sheet with a header row. */
export function pickSheet(sheets) {
  if (sheets.People) return {name: 'People', grid: sheets.People};
  for (const [name, grid] of Object.entries(sheets)) {
    if (name === 'Read me' || name === 'Lists') continue;
    const {rows} = rowsFromGrid(grid);
    if (rows.length) return {name, grid};
  }
  return null;
}

/**
 * Reads one uploaded people file: finds the sheet and header row, works out the column mapping and
 * keeps each row's values. Bank columns are dropped here, before anything is stored.
 */
export function readPeopleFile(sheets, source, remembered = {}) {
  if (!SOURCES[source]) throw new Error(`Unknown people source ${source}.`);
  const sheet = pickSheet(sheets);
  if (!sheet) return {sheet: null, source, layout: '', headers: [], mapping: {}, unmapped: [], dropped: [], rows: []};
  const {headers, rows} = rowsFromGrid(sheet.grid, {mustHave: sheets.People ? 'First name' : undefined});
  const {mapping, unmapped, dropped} = mapHeaders(headers, remembered);
  const kept = rows.map(({rowNumber, values}) => ({rowNumber, raw: Object.fromEntries(Object.entries(values)
    .filter(([h]) => !dropped.includes(h))
    .map(([h, v]) => [h, v instanceof Date ? v.toISOString().slice(0, 10) : v]))}));
  return {sheet: sheet.name, source, layout: layoutKey(headers), headers: headers.filter((h) => !dropped.includes(h)), mapping, unmapped, dropped, rows: kept};
}

/** Cleans a read file's rows into candidates, one per row, with the problems found on each. */
export function candidatesFrom(file) {
  const candidates = [];
  for (const {rowNumber, raw} of file.rows) {
    if (String(Object.values(raw)[0] ?? '').startsWith('EXAMPLE')) continue;
    const fields = {...SOURCES[file.source].defaults};
    const problems = [];
    for (const [header, key] of Object.entries(file.mapping)) {
      if (!key || !FIELD_BY_KEY[key]) continue;
      const def = FIELD_BY_KEY[key];
      const {value, problem} = def.clean(raw[header]);
      if (problem) problems.push({field: key, level: REQUIRED.includes(key) ? 'block' : 'warn',
        message: `${def.label} "${raw[header]}" ${problem}${REQUIRED.includes(key) ? '' : '; left blank'}.`});
      if (value !== null && value !== undefined) fields[key] = value;
    }
    if ((!fields.first_name || !fields.last_name) && fields.full_name) {
      const parts = fields.full_name.split(' ');
      if (parts.length >= 2) {
        fields.first_name ??= parts.slice(0, -1).join(' ');
        fields.last_name ??= parts.at(-1);
      }
    }
    delete fields.full_name;
    candidates.push({source: file.source, sheet: file.sheet, rowNumber, fields, problems, raw});
  }
  return candidates;
}

/** A person's stable reference across uploads: NI number, else work email, else name and date of birth. */
export function personRef(f) {
  if (f.ni_number) return `ni:${f.ni_number}`;
  if (f.email) return `email:${f.email}`;
  return `name:${(f.first_name || '').toLowerCase()}|${(f.last_name || '').toLowerCase()}|${f.date_of_birth || ''}`;
}

const nameKey = (x) => `${(x.first_name || '').toLowerCase()}|${(x.last_name || '').toLowerCase()}`;

/**
 * Merges candidates from every source into one record per person: matched on NI number, then work
 * email, then name and date of birth. Same name without a date of birth is not merged automatically
 * but flagged as a possible duplicate.
 */
export function mergePeople(candidates) {
  const people = [];
  const sorted = [...candidates].sort((a, b) => RANK[a.source] - RANK[b.source] || a.rowNumber - b.rowNumber);
  for (const c of sorted) {
    const f = c.fields;
    let hit = null, how = null;
    if (f.ni_number) { hit = people.find((p) => p.fields.ni_number === f.ni_number); how = 'NI number'; }
    if (!hit && f.email) { hit = people.find((p) => p.fields.email === f.email); how = 'work email'; }
    if (!hit && f.date_of_birth && f.first_name && f.last_name) {
      hit = people.find((p) => p.fields.date_of_birth === f.date_of_birth && nameKey(p.fields) === nameKey(f)); how = 'name and date of birth';
    }
    if (!hit) {
      people.push({fields: {...f}, sources: [{source: c.source, sheet: c.sheet, rowNumber: c.rowNumber, raw: c.raw}],
        problems: c.problems.map((p) => ({...p, source: c.source, rowNumber: c.rowNumber})), conflicts: [], matchedOn: []});
      continue;
    }
    hit.sources.push({source: c.source, sheet: c.sheet, rowNumber: c.rowNumber, raw: c.raw});
    hit.matchedOn.push(how);
    hit.problems.push(...c.problems.map((p) => ({...p, source: c.source, rowNumber: c.rowNumber})));
    const hitRank = Math.min(...hit.sources.slice(0, -1).map((s) => RANK[s.source]));
    for (const [k, v] of Object.entries(f)) {
      const cur = hit.fields[k];
      if (cur === undefined || cur === null) { hit.fields[k] = v; continue; }
      if (String(cur) === String(v)) continue;
      // Both have it and they differ: Xero wins for payroll fields, the template for the rest.
      const newWins = XERO_FIRST.has(k) ? RANK[c.source] < hitRank : RANK[c.source] > hitRank;
      const kept = newWins ? v : cur, lost = newWins ? cur : v;
      hit.fields[k] = kept;
      hit.conflicts.push({field: k, kept, other: lost});
    }
  }
  return people;
}

/** Finds the person a line-manager cell refers to: by work email, then full or preferred name. */
export function findManager(text, people, existing = []) {
  const t = String(text).trim().toLowerCase();
  const byPerson = people.filter((p) => p.fields.email === t
    || `${p.fields.first_name} ${p.fields.last_name}`.toLowerCase() === t
    || (p.fields.preferred_name && `${p.fields.preferred_name} ${p.fields.last_name}`.toLowerCase() === t));
  if (byPerson.length === 1) return {staged: byPerson[0]};
  if (byPerson.length > 1) return {ambiguous: true};
  const inHr = existing.filter((e) => e.email === t || `${e.first_name} ${e.last_name}`.toLowerCase() === t);
  if (inHr.length === 1) return {existing: inHr[0]};
  if (inHr.length > 1) return {ambiguous: true};
  return {};
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Checks every merged person against HR's rules and the import rules, matches them to people
 * already in HR (`existing`, from integration.people_v1), and works out the catch-up tasks.
 * Adds `outcome` (new, merge or failed), `targetId`, `problems` and `catchUp` to each person.
 */
export function checkPeople(people, existing = [], {on = today()} = {}) {
  const emails = new Map();
  for (const p of people) if (p.fields.email) emails.set(p.fields.email, (emails.get(p.fields.email) || 0) + 1);

  for (const p of people) {
    const f = p.fields;
    const add = (level, field, message) => p.problems.push({level, field, message});
    for (const k of REQUIRED) {
      if (!f[k] && !p.problems.some((x) => x.field === k)) add('block', k, `${FIELD_BY_KEY[k].label} is missing.`);
    }
    if (f.start_date && f.start_date > on) add('block', 'start_date', `Starts on ${f.start_date}, after today. Add future starters in HR as new starters instead.`);
    if (f.email && emails.get(f.email) > 1) add('block', 'email', `Work email ${f.email} is used by more than one person.`);
    if (!f.email) add('warn', 'email', 'No work email, so no sign-in can be made. Add one now or later in HR.');
    if (['paye', 'apprentice'].includes(f.engagement_type) && !f.ni_number) add('warn', 'ni_number', 'No NI number for an employee.');
    if (f.engagement_type === 'cis' && !f.utr) add('warn', 'utr', 'CIS subcontractor with no UTR: payroll will be asked for it.');
    if (f.engagement_type === 'cis' && !f.cis_rate) add('warn', 'cis_rate', 'CIS subcontractor with no deduction rate: verify with HMRC before the first payment.');
    if (f.pay_rate && !f.pay_basis) add('warn', 'pay_basis', 'Pay rate given without a pay basis (hourly, day rate or salary), so the rate is not imported.');
    if (f.pay_rate && f.pay_basis) {
      const amt = Number(f.pay_rate);
      const odd = (f.pay_basis === 'salary' && amt < 5000) || (f.pay_basis === 'hourly' && amt > 200) || (f.pay_basis === 'daily' && (amt < 40 || amt > 2000));
      if (odd) add('block', 'pay_rate', `Pay rate £${f.pay_rate} does not look like ${f.pay_basis === 'salary' ? 'an annual salary' : f.pay_basis === 'hourly' ? 'an hourly rate' : 'a day rate'}. Check the rate or the pay basis.`);
    }
    if (['paye', 'apprentice'].includes(f.engagement_type) && f.holiday_balance === undefined) {
      add('warn', 'holiday_balance', 'No holiday balance. It is needed before holiday moves to HR.');
    }
    for (const c of p.conflicts) {
      add('warn', c.field, `${FIELD_BY_KEY[c.field]?.label ?? c.field}: kept "${c.kept}", the other file says "${c.other}".`);
    }
    if (f.manager) {
      const m = findManager(f.manager, people, existing);
      if (m.ambiguous) add('block', 'manager', `Line manager "${f.manager}" matches more than one person. Use their work email.`);
      else if (m.staged === p) add('block', 'manager', 'A person cannot be their own line manager.');
      else if (!m.staged && !m.existing) add('block', 'manager', `Line manager "${f.manager}" is not in this import or in HR.`);
      p.managerRef = m.staged ? {staged: m.staged} : m.existing ? {personId: m.existing.person_id} : null;
    }

    // Already in HR? Match on email, then exact name.
    const inHr = (f.email && existing.find((e) => e.email === f.email))
      || existing.filter((e) => nameKey(e) === nameKey(f)).at(0);
    p.targetId = inHr?.person_id ?? null;
    if (inHr && !f.email) add('warn', 'first_name', `Matched to ${inHr.first_name} ${inHr.last_name} in HR by name only. Check it is the same person.`);

    // Possible duplicates: same name, not merged.
    const twins = people.filter((o) => o !== p && nameKey(o.fields) === nameKey(f));
    if (twins.length) add('warn', 'last_name', 'Another person in this import has the same name. Check they are not the same person.');

    p.catchUp = catchUpTasks(f, on);
    p.outcome = p.problems.some((x) => x.level === 'block') ? 'failed' : p.targetId ? 'merge' : 'new';
  }
  return people;
}

/**
 * Imported staff go straight to Active. What would have blocked a new starter becomes a catch-up
 * task on their HR onboarding checklist instead (decision 5 Dec 2026).
 */
export function catchUpTasks(f, on = today()) {
  const tasks = [];
  if (['paye', 'apprentice', 'casual', 'agency'].includes(f.engagement_type)) {
    if (!f.rtw_checked_on) tasks.push({code: 'right_to_work', text: 'Record the right to work check and upload the evidence.'});
    else if (f.rtw_expires_on && f.rtw_expires_on < on) tasks.push({code: 'right_to_work', text: `Right to work ended on ${f.rtw_expires_on}: check it again now.`});
  }
  const siteCard = CARDS.filter((c) => c.siteRole).some((c) => f[`card_${c.code}_number`]);
  if (!siteCard) tasks.push({code: 'site_card', text: 'Record a CSCS or ECS card if this person works on site.'});
  for (const c of CARDS) {
    const exp = f[`card_${c.code}_expires`];
    if (f[`card_${c.code}_number`] && exp && exp < on) tasks.push({code: `card_${c.code}`, text: `${c.label} expired on ${exp}: renew it.`});
  }
  if (f.engagement_type !== 'cis' && f.engagement_type !== 'agency') tasks.push({code: 'contract', text: 'Upload the signed contract or written statement.'});
  tasks.push({code: 'policies', text: 'Acknowledge the current policies.'});
  return tasks;
}

/** Orders people so every line manager is committed before the people who report to them. */
export function commitOrder(people) {
  const out = [], seen = new Set(), visiting = new Set();
  const visit = (p) => {
    if (seen.has(p)) return;
    if (visiting.has(p)) throw new Error(`Line managers go round in a circle at ${p.fields.first_name} ${p.fields.last_name}.`);
    visiting.add(p);
    if (p.managerRef?.staged) visit(p.managerRef.staged);
    visiting.delete(p);
    seen.add(p);
    out.push(p);
  };
  people.forEach(visit);
  return out;
}

/** What Setup sends HR for one person (see docs/APP-CONTRACTS.md, HR import). */
export function hrPayload(p, managerPersonId) {
  const f = p.fields;
  const cards = CARDS.filter((c) => f[`card_${c.code}_number`]).map((c) => ({
    type_code: c.code, number: f[`card_${c.code}_number`], expires_on: f[`card_${c.code}_expires`] ?? null,
  }));
  return {
    setup_ref: p.setupRef,
    person_id: p.targetId,
    status: 'active',
    imported: true,
    person: pick(f, ['first_name', 'last_name', 'preferred_name', 'email', 'phone', 'date_of_birth', 'ni_number',
      'address_line1', 'address_line2', 'town', 'postcode']),
    employment: pick(f, ['engagement_type', 'start_date', 'continuous_service_date']),
    position: {...pick(f, ['job_title', 'department', 'contracted_hours', 'working_pattern']), manager_person_id: managerPersonId ?? null,
      effective_from: f.start_date},
    pay_rate: f.pay_rate && f.pay_basis ? {basis: f.pay_basis, amount: f.pay_rate, grade: f.pay_grade ?? null, effective_from: f.start_date} : null,
    payroll: f.xero_employee_id ? {xero_employee_id: f.xero_employee_id} : null,
    cis: f.engagement_type === 'cis' ? pick(f, ['utr', 'cis_rate', 'cis_verified_on', 'trading_name']) : null,
    emergency_contacts: f.emergency_name && f.emergency_phone
      ? [{name: f.emergency_name, relationship: f.emergency_relationship ?? null, phone: f.emergency_phone}] : [],
    right_to_work: f.rtw_checked_on ? {method: f.rtw_method ?? 'manual', checked_on: f.rtw_checked_on, expires_on: f.rtw_expires_on ?? null} : null,
    qualifications: cards,
    leave: f.holiday_balance !== undefined ? {opening_balance_days: f.holiday_balance} : null,
    catch_up: p.catchUp,
  };
}

function pick(o, keys) {
  return Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));
}

export {REQUIRED, FIELDS};
