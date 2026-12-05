// Phase 2: quoting. Reads the Jobcerta BOM import template (Rates list, Kits, Kit questions,
// Kit lines) into a rates list and kit definitions in Quoting's own shape, with every problem the
// estimator needs to see before anything reaches Quoting. Pure functions.
import {rowsFromGrid} from '../read-sheet.js';
import * as n from '../normalise.js';

/** Group names in the template and the Quoting line type each becomes. The workbook's Lists sheet wins. */
export const DEFAULT_GROUPS = {
  labour: 'labour', materials: 'material', consumables: 'material', plant: 'plant', transport: 'transport',
  'travel and subsistence': 'travel', subcontract: 'subcontract', 'supplier quote': 'supplier_quote',
  allowance: 'allowance', recharge: 'recharge', misc: 'misc',
};
const LINE_TYPES = new Set(['labour', 'material', 'unit', 'plant', 'transport', 'travel', 'subcontract', 'supplier_quote', 'allowance', 'recharge', 'misc']);
const QUESTION_KEY = /^[a-z_][a-z0-9_]*$/;
const EXAMPLE = /^EXAMPLE:?\s*/;

const isExampleRow = (values) => Object.values(values).some((v) => typeof v === 'string' && EXAMPLE.test(v));
const stripExample = (v) => (typeof v === 'string' ? v.replace(EXAMPLE, '') || null : v);
const clean = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, stripExample(v)]));
const k = (s) => String(s ?? '').trim().toLowerCase();

function groupsFrom(sheets) {
  const groups = {...DEFAULT_GROUPS};
  const grid = sheets.Lists;
  if (!grid) return groups;
  const {rows} = rowsFromGrid(grid, {mustHave: 'Group (BOM and rates)'});
  for (const {values} of rows) {
    const g = values['group (bom and rates)'], t = values['jobcerta quoting line type'];
    if (g && t && LINE_TYPES.has(String(t).trim())) groups[k(g)] = String(t).trim();
  }
  return groups;
}

function sheetRows(sheets, name, mustHave, includeExamples, counter) {
  const grid = sheets[name];
  if (!grid) return null;
  const {rows} = rowsFromGrid(grid, {mustHave});
  return rows.filter((r) => {
    const ex = isExampleRow(r.values);
    if (ex) counter.examples++;
    return !ex || includeExamples;
  }).map((r) => ({rowNumber: r.rowNumber, values: clean(r.values)}));
}

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);

/**
 * Reads the workbook. `known` holds price items already in Quoting (supplier lists), by lower-case
 * code: {code: {id, unit, rate, description}}, used for kit lines whose code is not on the Rates list.
 * Example rows from the template are skipped unless `includeExamples` is set.
 */
export function readBom(sheets, {known = {}, includeExamples = false, on = new Date().toISOString().slice(0, 10)} = {}) {
  const counter = {examples: 0};
  const groups = groupsFrom(sheets);
  const fileProblems = [];
  const rateRows = sheetRows(sheets, 'Rates list', 'Rate code', includeExamples, counter);
  const kitRows = sheetRows(sheets, 'Kits', 'Kit name', includeExamples, counter);
  // Questions carry no EXAMPLE marker of their own: they are examples when their kit is.
  const exampleKits = new Set();
  if (!includeExamples && sheets.Kits) {
    for (const {values} of rowsFromGrid(sheets.Kits, {mustHave: 'Kit name'}).rows) if (isExampleRow(values)) exampleKits.add(k(values['kit name']));
  }
  const questionRows = (sheetRows(sheets, 'Kit questions', 'Question key', includeExamples, counter) ?? [])
    .filter((r) => !exampleKits.has(k(r.values['kit name'])));
  const lineRows = sheetRows(sheets, 'Kit lines', 'Item or activity', includeExamples, counter);
  if (!rateRows && !kitRows && !lineRows) {
    fileProblems.push({level: 'block', message: 'This is not the Jobcerta BOM import template: no Rates list, Kits or Kit lines sheet.'});
    return {rates: [], kits: [], fileProblems, examplesSkipped: 0};
  }

  // Rates list.
  const rates = [];
  const byCode = new Map();
  for (const {rowNumber, values: v} of rateRows ?? []) {
    const problems = [];
    const add = (level, message) => problems.push({level, message});
    const code = n.text(v['rate code'], 60).value;
    const description = n.text(v.description, 300).value;
    const group = n.text(v.group, 60).value;
    const unit = n.text(v.unit, 30).value;
    const cost = n.amount(v['unit cost (£)']);
    const from = n.date(v['valid from']), to = n.date(v['valid to']);
    const confirmed = n.yesNo(v['confirmed?']);
    const titles = n.list(v['hr job titles (labour only)']).value;
    if (!code) add('block', 'Rate code is missing.');
    if (!description) add('block', 'Description is missing.');
    if (!unit) add('block', 'Unit is missing.');
    if (cost.problem) add('block', `Unit cost "${v['unit cost (£)']}" ${cost.problem}.`);
    else if (cost.value === null) add('block', 'Unit cost is missing.');
    const lineType = group ? groups[k(group)] : null;
    if (!group) add('block', 'Group is missing.');
    else if (!lineType) add('block', `Group "${group}" is not one Quoting knows (${Object.keys(groups).join(', ')}).`);
    for (const [label, d] of [['Valid from', from], ['Valid to', to]]) if (d.problem) add('block', `${label} ${d.problem}.`);
    if (confirmed.problem) add('warn', `Confirmed? ${confirmed.problem}; treated as No.`);
    if (from.value && to.value && to.value < from.value) add('block', 'Valid to is before valid from.');
    if (to.value && to.value < on) add('warn', `Expired on ${to.value}: firm quotes cannot use it until the rate is updated.`);
    const rateConfirmed = confirmed.value === true && !!from.value;
    if (!rateConfirmed) add('warn', confirmed.value === true ? 'Confirmed but with no valid-from date, so imported as unconfirmed.' : 'Unconfirmed: budget quotes only until someone confirms the rate.');
    if (lineType === 'labour' && !titles.length) add('warn', 'Labour rate with no HR job titles, so no one\'s hours are costed at it.');
    if (lineType && lineType !== 'labour' && titles.length) add('warn', 'HR job titles only apply to labour rates; ignored.');
    if (code && byCode.has(k(code))) add('block', `Rate code ${code} is on the Rates list twice (row ${byCode.get(k(code)).rowNumber}).`);
    const rate = {
      rowNumber, code, description, group, lineType, unit, rate: cost.value, validFrom: from.value, validTo: to.value,
      rateConfirmed, jobTitles: lineType === 'labour' ? titles : [], source: n.text(v['source / reference'], 300).value, problems,
    };
    if (code && !byCode.has(k(code))) byCode.set(k(code), rate);
    rates.push(rate);
  }

  // Kits and their questions.
  const kits = [];
  const kitByName = new Map();
  const newKit = (name, rowNumber, v = {}) => {
    const kit = {name, rowNumber, description: n.text(v.description, 1000).value, jobType: n.text(v['job type'], 120).value,
      questions: [], lines: [], problems: []};
    kits.push(kit); kitByName.set(k(name), kit);
    return kit;
  };
  for (const {rowNumber, values: v} of kitRows ?? []) {
    const name = n.text(v['kit name'], 200).value;
    if (!name) continue;
    if (kitByName.has(k(name))) { kitByName.get(k(name)).problems.push({level: 'block', message: `Kit "${name}" is on the Kits sheet twice (row ${rowNumber}).`}); continue; }
    newKit(name, rowNumber, v);
  }
  const kitFor = (name, rowNumber, sheet) => {
    let kit = kitByName.get(k(name));
    if (!kit) {
      kit = newKit(name, rowNumber);
      kit.problems.push({level: 'warn', message: `Kit "${name}" is on the ${sheet} sheet but not the Kits sheet; added with no description.`});
    }
    return kit;
  };
  for (const {rowNumber, values: v} of questionRows) {
    const name = n.text(v['kit name'], 200).value;
    if (!name) continue;
    const kit = kitFor(name, rowNumber, 'Kit questions');
    const key = String(v['question key'] ?? '').trim();
    const label = n.text(v['question asked'], 200).value;
    const def = num(v.default);
    const low = num(v['low case']), high = num(v['high case']);
    const where = `Kit questions row ${rowNumber}`;
    if (!QUESTION_KEY.test(key)) kit.problems.push({level: 'block', message: `${where}: question key "${key}" must be lower-case letters, digits or _, starting with a letter.`});
    else if (kit.questions.some((q) => q.key === key)) kit.problems.push({level: 'block', message: `${where}: question key ${key} is used twice in this kit.`});
    if (!label) kit.problems.push({level: 'block', message: `${where}: the question asked is missing.`});
    if (def === null) kit.problems.push({level: 'block', message: `${where}: default must be a number.`});
    for (const [lbl, val, raw] of [['low', low, v['low case']], ['high', high, v['high case']]]) {
      if (raw !== null && raw !== undefined && (val === null || val <= -100)) kit.problems.push({level: 'block', message: `${where}: the ${lbl} case must be a percentage change, such as -20 or 20.`});
    }
    kit.questions.push({key, label: label ?? key, unit: n.text(v.unit, 30).value, default: def,
      lowPct: low === null ? null : String(low), highPct: high === null ? null : String(high)});
  }

  // Kit lines.
  for (const {rowNumber, values: v} of lineRows ?? []) {
    const name = n.text(v['kit name'], 200).value;
    const item = n.text(v['item or activity'], 300).value;
    if (!name && !item) continue;
    const problems = [];
    const add = (level, message) => problems.push({level, message});
    if (!name) { fileProblems.push({level: 'block', message: `Kit lines row ${rowNumber}: kit name is missing.`}); continue; }
    const kit = kitFor(name, rowNumber, 'Kit lines');
    const group = n.text(v.group, 60).value;
    const lineType = group ? groups[k(group)] : null;
    const code = n.text(v['rate code'], 60).value;
    const status = n.text(v['status'], 60).value ?? (code ? 'Priced' : 'Pending specification');
    let unit = n.text(v.unit, 30).value;
    if (!item) add('block', 'Item or activity is missing.');
    if (!group) add('block', 'Group is missing.');
    else if (!lineType) add('block', `Group "${group}" is not one Quoting knows.`);

    const keys = new Set(kit.questions.map((q) => q.key));
    const qty = (raw, label) => {
      if (raw === null || raw === undefined || raw === '') return {expr: null, value: null};
      const x = num(raw);
      if (x !== null) {
        if (x < 0) add('block', `${label} cannot be negative.`);
        return {expr: String(x), value: x};
      }
      const key = String(raw).trim();
      if (!keys.has(key)) { add('block', `${label} "${key}" is not a number or one of this kit's questions (${[...keys].join(', ') || 'none'}).`); return {expr: null, value: null}; }
      return {expr: key, value: kit.questions.find((q) => q.key === key).default};
    };
    const count = qty(v['count'], 'Count'), per = qty(v['per count'], 'Per count');

    let price = null, priceFrom = null;
    const pending = !code;
    if (code) {
      const r = byCode.get(k(code));
      if (r) { price = {code: r.code, unit: r.unit, rate: r.rate, description: r.description}; priceFrom = 'rates'; }
      else if (known[k(code)]) { const s = known[k(code)]; price = {code, unit: s.unit, rate: s.rate, description: s.description, id: s.id}; priceFrom = 'supplier'; }
      else add('block', `Rate code ${code} is not on the Rates list or in any price list in Quoting. Pick an item or add the rate.`);
      if (!/^priced$/i.test(status)) add('warn', `Status is "${status}" but a rate code is given; imported as priced.`);
    } else if (/^priced$/i.test(status)) add('block', 'A priced line needs a rate code.');
    else add('warn', `${status}: imported as a pending allowance, so the kit can be used for budget quotes but not firm ones until priced.`);

    if (!pending && (count.expr === null || per.expr === null)) add('block', 'Count and per count are needed on a priced line.');
    if (price && unit && k(unit) !== k(price.unit)) {
      add('warn', `Unit ${unit} differs from the rate's unit (${price.unit}); Quoting uses ${price.unit}.`);
      unit = price.unit;
    }
    if (price && !unit) unit = price.unit;

    const line = {
      rowNumber, section: group, description: item, type: lineType ?? 'misc', unit,
      ...(lineType === 'labour' ? {men: count.expr, days: per.expr} : {qty: count.expr && per.expr ? `${count.expr} * ${per.expr}` : count.expr ?? per.expr}),
      rateCode: price?.code ?? null, priceFrom, priceItemId: price?.id ?? null, pending,
      itemLabel: pending ? `${item} (${status})` : price?.description ?? item,
      notes: n.text(v['quantity basis / notes'], 500).value,
      cost: price && count.value !== null && per.value !== null ? round2(Number(price.rate) * count.value * per.value) : null,
      problems,
    };
    kit.lines.push(line);
  }

  for (const kit of kits) {
    if (!kit.lines.length) kit.problems.push({level: 'warn', message: 'This kit has no lines.'});
    kit.subtotal = round2(kit.lines.reduce((s, l) => s + (l.cost ?? 0), 0));
    kit.pendingCount = kit.lines.filter((l) => l.pending).length;
    kit.blocked = kit.problems.some((p) => p.level === 'block') || kit.lines.some((l) => l.problems.some((p) => p.level === 'block'));
  }
  return {rates, kits, fileProblems, examplesSkipped: includeExamples ? 0 : counter.examples, examplesFound: counter.examples};
}

const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

/**
 * The kit as Quoting stores it (KitDefinition in Quoting's engine). `ids` maps rate codes to the
 * price-item ids Quoting returned when the rates list was committed. Kits never store prices.
 */
export function kitDefinition(kit, ids = {}) {
  return {
    questions: kit.questions.map((q) => ({key: q.key, label: q.label, ...(q.unit ? {unit: q.unit} : {}), default: String(q.default),
      ...(q.lowPct ? {lowPct: q.lowPct} : {}), ...(q.highPct ? {highPct: q.highPct} : {})})),
    lines: kit.lines.map((l) => ({
      section: l.section, description: l.description, type: l.type,
      ...(l.unit ? {unit: l.unit} : {}),
      ...(l.type === 'labour' ? {...(l.men ? {men: l.men} : {}), ...(l.days ? {days: l.days} : {})} : (l.qty ? {qty: l.qty} : {})),
      ...((l.priceItemId || ids[k(l.rateCode)]) ? {priceItemId: l.priceItemId || ids[k(l.rateCode)]} : {}),
      itemLabel: l.itemLabel,
    })),
  };
}

/** The rates list as Quoting's price items. */
export function priceItems(rates) {
  return rates.map((r) => ({
    code: r.code, description: r.description, line_type: r.lineType, category: r.group, unit: r.unit, rate: r.rate,
    rate_confirmed: r.rateConfirmed, valid_from: r.validFrom, valid_to: r.validTo, source: r.source,
    raw: {hr_job_titles: r.jobTitles, imported_by: 'Jobcerta Setup', row: r.rowNumber},
  }));
}

export {k as codeKey};
