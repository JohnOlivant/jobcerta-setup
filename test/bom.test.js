import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWorkbook} from '../src/read-sheet.js';
import {readBom, kitDefinition, priceItems} from '../src/quoting/bom.js';
import {bomTemplate} from './fixtures.js';

const sheets = async () => (await readWorkbook(bomTemplate())).sheets;

test('example rows are skipped unless asked for', async () => {
  const r = readBom(await sheets());
  assert.equal(r.rates.length, 0);
  assert.equal(r.kits.length, 0);
  assert.ok(r.examplesSkipped > 20);
});

test('the Davlav sample prices to its own £26,800 subtotal', async () => {
  const r = readBom(await sheets(), {includeExamples: true, on: '2026-12-05'});
  assert.equal(r.rates.length, 12);
  assert.equal(r.kits.length, 1);
  const kit = r.kits[0];
  assert.equal(kit.name, '12-module installation, overseas');
  assert.equal(kit.subtotal, 26800);
  assert.equal(kit.pendingCount, 5);
  assert.equal(kit.blocked, false);
  assert.deepEqual(kit.questions.map((q) => q.key), ['units', 'crew', 'build_days', 'install_crew', 'install_days']);
  // Four unit mismatches, each switched to the rate's unit.
  const mism = kit.lines.filter((l) => l.problems.some((p) => /differs from the rate's unit/.test(p.message)));
  assert.equal(mism.length, 4);
  assert.equal(kit.lines.find((l) => l.description === 'Build modular units on site').unit, 'day');
  // "Source" kept without the EXAMPLE marker; installer linked to the HR job title.
  const inst = r.rates.find((x) => x.code === 'LR-INSTALLER-INTL');
  assert.deepEqual(inst.jobTitles, ['Installer']);
  assert.equal(inst.source, 'davlav-rates-list-2026-10.xlsx');
  assert.equal(inst.rateConfirmed, false);
});

test('kit definition is in Quoting\'s shape and stores no prices', async () => {
  const r = readBom(await sheets(), {includeExamples: true});
  const ids = Object.fromEntries(r.rates.map((x) => [x.code.toLowerCase(), `id-${x.code}`]));
  const def = kitDefinition(r.kits[0], ids);
  const build = def.lines.find((l) => l.description === 'Build modular units on site');
  assert.deepEqual(build, {section: 'Labour', description: 'Build modular units on site', type: 'labour', unit: 'day', men: 'crew', days: 'build_days',
    priceItemId: 'id-LR-INSTALLER-INTL', itemLabel: 'Installer, overseas'});
  const pending = def.lines.find((l) => l.description === 'Door sets');
  assert.equal(pending.priceItemId, undefined);
  assert.equal(pending.qty, 'units * 1');
  assert.match(pending.itemLabel, /Pending supplier price/);
  assert.ok(!JSON.stringify(def).includes('"rate"'));
  assert.equal(def.questions[0].default, '12');
  const items = priceItems(r.rates);
  assert.equal(items.find((i) => i.code === 'PT-PODIUM').line_type, 'plant');
  assert.equal(items.find((i) => i.code === 'PT-PPE-CONSUMABLES').line_type, 'material');
});

function grid(rows) { return rows; }

test('problems: unknown question keys, unknown codes, priced line without a code, duplicates', () => {
  const sheets = {
    'Rates list': grid([['Rate code *', 'Description *', 'Group *', 'Unit *', 'Unit cost (£) *', 'Valid from', 'Valid to', 'Confirmed?', 'HR job titles (labour only)', 'Source / reference'],
      ['LAB-1', 'Electrician day', 'Labour', 'day', 280, '2026-01-01', null, 'Yes', 'Approved electrician; Electrician', null],
      ['LAB-1', 'Duplicate', 'Labour', 'day', 1, null, null, null, null, null],
      ['PL-1', 'Scissor lift', 'Plant hire', 'week', 'cheap', null, null, null, null, null]]),
    Kits: grid([['Kit name *', 'Description', 'Job type'], ['Board change', 'Consumer unit change', 'Electrical']]),
    'Kit questions': grid([['Kit name *', 'Question key *', 'Question asked *', 'Default *', 'Low case', 'High case', 'Unit'],
      ['Board change', 'boards', 'How many boards?', 1, -50, 100, 'board'], ['Board change', 'Bad Key', 'x', 'two', null, null, null]]),
    'Kit lines': grid([['Kit name *', 'Group *', 'Item or activity *', 'Rate code', 'Count *', 'Per count *', 'Unit *', 'Status *'],
      ['Board change', 'Labour', 'Change board', 'LAB-1', 'boards', 1, 'day', 'Priced'],
      ['Board change', 'Materials', 'Consumer unit', 'CU-18WAY', 'boards', 1, 'each', 'Priced'],
      ['Board change', 'Materials', 'RCBOs', 'RCBO-B32', 'circuits', 1, 'each', 'Priced'],
      ['Board change', 'Materials', 'Sundries', null, 1, 1, 'item', 'Priced']]),
  };
  const r = readBom(sheets, {known: {'cu-18way': {id: 'sup-1', unit: 'each', rate: '95.00', description: '18-way consumer unit'}}});
  const [lab, dup, plant] = r.rates;
  assert.equal(lab.rateConfirmed, true);
  assert.deepEqual(lab.jobTitles, ['Approved electrician', 'Electrician']);
  assert.ok(dup.problems.some((p) => /twice/.test(p.message)));
  assert.ok(plant.problems.some((p) => /Unit cost/.test(p.message)));
  assert.ok(plant.problems.some((p) => /Group "Plant hire"/.test(p.message)));
  const kit = r.kits[0];
  assert.ok(kit.blocked);
  assert.ok(kit.problems.some((p) => /Bad Key/.test(p.message)));
  assert.ok(kit.problems.some((p) => /default must be a number/.test(p.message)));
  const [change, cu, rcbo, sundries] = kit.lines;
  assert.equal(change.problems.length, 0);
  assert.equal(cu.priceFrom, 'supplier');
  assert.equal(cu.priceItemId, 'sup-1');
  assert.ok(rcbo.problems.some((p) => /RCBO-B32 is not on the Rates list or in any price list/.test(p.message)));
  assert.ok(rcbo.problems.some((p) => /"circuits" is not a number or one of this kit's questions/.test(p.message)));
  assert.ok(sundries.problems.some((p) => /priced line needs a rate code/.test(p.message)));
});

test('a file that is not the template says so', () => {
  const r = readBom({Sheet1: [['a', 'b', 'c'], [1, 2, 3]]});
  assert.match(r.fileProblems[0].message, /not the Jobcerta BOM import template/);
});
