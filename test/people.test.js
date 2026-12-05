import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWorkbook} from '../src/read-sheet.js';
import {readPeopleFile, candidatesFrom, mergePeople, checkPeople, personRef, commitOrder, hrPayload} from '../src/people/stage.js';
import {mapHeaders} from '../src/people/fields.js';
import {xeroPayrollCsv, peopleTemplateFilled} from './fixtures.js';

const ON = '2026-12-05';

async function staged() {
  const xero = readPeopleFile((await readWorkbook(xeroPayrollCsv())).sheets, 'xero_payroll');
  const tmpl = readPeopleFile((await readWorkbook(await peopleTemplateFilled())).sheets, 'template');
  const people = mergePeople([...candidatesFrom(xero), ...candidatesFrom(tmpl)]);
  people.forEach((p) => { p.ref = personRef(p.fields); });
  return {xero, tmpl, people: checkPeople(people, [], {on: ON})};
}

test('bank columns are dropped before anything is kept', async () => {
  const {xero} = await staged();
  assert.deepEqual(xero.dropped.sort(), ['bank account number', 'sort code']);
  for (const r of xero.rows) {
    assert.ok(!('sort code' in r.raw) && !('bank account number' in r.raw));
    assert.ok(!JSON.stringify(r.raw).includes('5550'));
  }
});

test('Xero and template rows for the same person merge into one record', async () => {
  const {people} = await staged();
  assert.equal(people.length, 5); // 4 in Xero (Chris only there) + Dan only in the template
  const sam = people.find((p) => p.fields.last_name === 'Taylor');
  assert.equal(sam.sources.length, 2);
  assert.deepEqual(sam.matchedOn, ['work email']);
  assert.equal(sam.fields.ni_number, 'AB654321D');      // from Xero
  assert.equal(sam.fields.job_title, 'Installer');      // from the template
  assert.equal(sam.fields.pay_rate, '19.50');
  assert.equal(sam.fields.pay_basis, 'hourly');
  assert.equal(sam.fields.postcode, 'LS2 2BB');
});

test('checks: required fields, managers, CIS, catch-up tasks', async () => {
  const {people} = await staged();
  const by = (last) => people.find((p) => p.fields.last_name === last);
  // Xero's hourly £24 against the template's "Annual salary" is caught, not loaded as a £24 salary.
  assert.equal(by('Morgan').outcome, 'failed');
  assert.ok(by('Morgan').problems.some((p) => p.field === 'pay_rate' && /annual salary/.test(p.message)));
  assert.equal(by('Taylor').outcome, 'new');
  assert.equal(by('Taylor').managerRef.staged, by('Morgan'));
  assert.equal(by('Shah').managerRef.staged, by('Taylor'));       // by full name
  const chris = by('Doyle');
  assert.equal(chris.outcome, 'failed');
  assert.ok(chris.problems.some((p) => p.field === 'job_title' && p.level === 'block'));
  assert.ok(chris.problems.some((p) => p.field === 'ni_number' && p.level === 'warn'));
  assert.equal(chris.fields.ni_number, undefined);
  const dan = by('Reid');
  assert.equal(dan.fields.engagement_type, 'cis');
  assert.equal(dan.fields.utr, '1234567890');
  assert.equal(dan.fields.cis_rate, '20');
  assert.ok(!dan.catchUp.some((t) => t.code === 'contract' || t.code === 'right_to_work'));
  const priya = by('Shah');
  assert.ok(priya.catchUp.some((t) => t.code === 'card_CSCS' && /expired/.test(t.text)));
  assert.ok(priya.catchUp.some((t) => t.code === 'right_to_work'));
  assert.ok(priya.problems.some((p) => p.field === 'holiday_balance'));
});

test('a manager not in the import or HR blocks; one already in HR is linked', () => {
  const mk = (f) => ({fields: {engagement_type: 'paye', job_title: 'Installer', start_date: '2020-01-01', holiday_balance: '1', ...f}, sources: [], problems: [], conflicts: [], matchedOn: []});
  const people = [mk({first_name: 'A', last_name: 'One', manager: 'Nobody Here'}), mk({first_name: 'B', last_name: 'Two', manager: 'boss@x.co.uk'})];
  checkPeople(people, [{person_id: 'p-1', email: 'boss@x.co.uk', first_name: 'The', last_name: 'Boss'}], {on: ON});
  assert.equal(people[0].outcome, 'failed');
  assert.deepEqual(people[1].managerRef, {personId: 'p-1'});
  assert.equal(people[1].outcome, 'new');
});

test('future starters, duplicate emails and people already in HR', () => {
  const mk = (f) => ({fields: {engagement_type: 'paye', job_title: 'Installer', start_date: '2020-01-01', ...f}, sources: [], problems: [], conflicts: [], matchedOn: []});
  const people = [mk({first_name: 'A', last_name: 'One', start_date: '2027-01-01'}), mk({first_name: 'B', last_name: 'Two', email: 'x@y.co.uk'}),
    mk({first_name: 'C', last_name: 'Three', email: 'x@y.co.uk'}), mk({first_name: 'D', last_name: 'Four', email: 'd@y.co.uk'})];
  checkPeople(people, [{person_id: 'p-9', email: 'd@y.co.uk', first_name: 'D', last_name: 'Four'}], {on: ON});
  assert.equal(people[0].outcome, 'failed');
  assert.equal(people[1].outcome, 'failed');
  assert.equal(people[3].outcome, 'merge');
  assert.equal(people[3].targetId, 'p-9');
});

test('line managers are committed first, and loops are refused', () => {
  const a = {fields: {first_name: 'A'}}, b = {fields: {first_name: 'B'}, managerRef: {staged: a}}, c = {fields: {first_name: 'C'}, managerRef: {staged: b}};
  assert.deepEqual(commitOrder([c, b, a]).map((p) => p.fields.first_name), ['A', 'B', 'C']);
  a.managerRef = {staged: c};
  assert.throws(() => commitOrder([a, b, c]), /circle/);
});

test('HR payload: active, imported, no bank details, catch-up tasks', async () => {
  const {people} = await staged();
  const sam = people.find((p) => p.fields.last_name === 'Taylor');
  sam.setupRef = sam.ref;
  const p = hrPayload(sam, 'manager-id');
  assert.equal(p.status, 'active');
  assert.equal(p.imported, true);
  assert.equal(p.position.manager_person_id, 'manager-id');
  assert.deepEqual(p.pay_rate, {basis: 'hourly', amount: '19.50', grade: null, effective_from: '2021-03-01'});
  assert.deepEqual(p.qualifications, [{type_code: 'ECS', number: '1234567', expires_on: '2027-12-31'}]);
  assert.equal(p.emergency_contacts[0].phone, '07700900123');
  assert.ok(!/bank|sort/i.test(JSON.stringify(p)));
  assert.ok(p.catch_up.length > 0);
});

test('remembered mappings win over built-in names', () => {
  const {mapping, unmapped} = mapHeaders(['name', 'grade code', 'rate'], {'grade code': 'pay_grade', rate: null});
  assert.equal(mapping.name, 'full_name');
  assert.equal(mapping['grade code'], 'pay_grade');
  assert.equal(mapping.rate, null);
  assert.deepEqual(unmapped, []);
});
