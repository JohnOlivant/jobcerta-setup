// End to end against PostgreSQL, with the stand-in apps. Needs a disposable database with
// db/*.sql applied:
//   TEST_ADMIN_DATABASE_URL=postgresql://postgres@localhost/setup_test \
//   TEST_DATABASE_URL=postgresql://setup_app:PASSWORD@localhost/setup_test npm run test:integration
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import * as setup from '../src/setup.js';
import {memoryApps} from '../src/adapters/memory.js';
import {xeroPayrollCsv, peopleTemplateFilled, bomTemplate} from './fixtures.js';

const admin = new pg.Pool({connectionString: process.env.TEST_ADMIN_DATABASE_URL});
const db = new pg.Pool({connectionString: process.env.TEST_DATABASE_URL});
const failOn = {person: 'Shah', timesheetFor: ['Reid']};
const apps = memoryApps({failOn});
const ACTOR = 'office@example.co.uk';
let firmId;

before(async () => {
  await admin.query('TRUNCATE setup.traces, setup.records, setup.batches, setup.column_maps, setup.firm_apps, setup.firms CASCADE');
});
after(async () => { await db.end(); await admin.end(); });

test('create the firm: one firm id, registered with every app, owner gets a sign-in', async () => {
  await assert.rejects(setup.createFirm(db, apps, ACTOR, {name: 'Acme', owner_email: 'x', apps: ['quoting']}), /owner's work email.*HR is needed/s);
  const firm = await setup.createFirm(db, apps, ACTOR, {name: 'Acme Electrical Ltd', owner_email: 'Owner@Acme.co.uk', vat_number: '123 4567 89',
    company_number: '1234567', apps: ['hr', 'timesheet', 'scheduling', 'quoting'], run_by: 'service'});
  firmId = firm.id;
  assert.equal(firm.vat_number, 'GB123456789');
  assert.equal(firm.company_number, '01234567');
  assert.deepEqual(firm.registrations.map((r) => [r.app, !!r.registered_at]).sort(),
    [['hr', true], ['quoting', true], ['scheduling', true], ['signin', true], ['timesheet', true]]);
  for (const app of ['hr', 'timesheet', 'scheduling', 'quoting']) assert.ok(apps._state.firms.get(firmId).apps.has(app));
  const owner = (await apps.signin.readBack(firmId)).find((a) => a.email === 'owner@acme.co.uk');
  // HR is not on the sign-in; the owner is admin in every app that is, and waits for a first password.
  assert.deepEqual(owner.apps, {timesheet: 'admin', scheduling: 'admin', quoting: 'admin'});
  assert.equal(owner.needsPassword, true);
});

test('people: Xero export and template stage as one record each; bank details never stored', async () => {
  await assert.rejects(setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: Buffer.from('%PDF-1.4\0\0'), fileName: 'x.pdf', source: 'template'}), /Excel workbook/);
  const a = await setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: xeroPayrollCsv(), fileName: 'xero-employees.csv', source: 'xero_payroll'});
  assert.deepEqual(a.file.dropped.sort(), ['bank account number', 'sort code']);
  const b = await setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: await peopleTemplateFilled(), fileName: 'people.xlsx', source: 'template'});
  assert.equal(b.people.length, 5);
  assert.deepEqual(b.summary, {failed: 2, new: 3});
  const {rows: [batch]} = await admin.query(`SELECT files::text, staged::text FROM setup.batches WHERE firm_id=$1 AND phase='people'`, [firmId]);
  assert.ok(!batch.files.includes('5550') && !batch.files.includes('99-88'));
  const {rows: recs} = await admin.query(`SELECT data::text || sources::text AS t FROM setup.records WHERE firm_id=$1`, [firmId]);
  assert.ok(recs.every((r) => !r.t.includes('5550')));
  // Uploading the same file again replaces it rather than doubling everyone.
  const again = await setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: xeroPayrollCsv(), fileName: 'xero-employees.csv', source: 'xero_payroll'});
  assert.equal(again.people.length, 5);
});

test('people: fix a value, skip with a reason, remembered column mapping', async () => {
  const review = await setup.reviewPeople(db, firmId);
  const alex = review.people.find((p) => p.label === 'Alex Morgan');
  assert.equal(alex.outcome, 'failed');
  await assert.rejects(setup.fixPerson(db, apps, ACTOR, firmId, {ref: alex.ref, field: 'pay_rate', value: 'lots'}), /not a number/);
  let r = await setup.fixPerson(db, apps, ACTOR, firmId, {ref: alex.ref, field: 'pay_rate', value: '52,000'});
  assert.equal(r.people.find((p) => p.label === 'Alex Morgan').outcome, 'new');
  const chris = r.people.find((p) => p.label === 'Chris Doyle');
  await assert.rejects(setup.skipRecord(db, apps, ACTOR, firmId, {kind: 'person', ref: chris.ref, reason: ''}), /why/);
  r = await setup.skipRecord(db, apps, ACTOR, firmId, {kind: 'person', ref: chris.ref, reason: 'Left in 2024; still in Xero by mistake.'});
  assert.equal(r.people.find((p) => p.label === 'Chris Doyle').outcome, 'skipped');
  // The fix survives a re-upload.
  r = await setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: await peopleTemplateFilled(), fileName: 'people.xlsx', source: 'template'});
  assert.equal(r.people.find((p) => p.label === 'Alex Morgan').data.fields.pay_rate, '52000');
  assert.equal(r.people.find((p) => p.label === 'Chris Doyle').outcome, 'skipped');
  // Mapping a column is remembered for the next file with the same layout.
  const xero = (await setup.getFirm(db, firmId)).batches.people.files.find((f) => f.source === 'xero_payroll');
  await setup.setPeopleMapping(db, apps, ACTOR, firmId, {layout: xero.layout, mapping: {'employee id': null}});
  const {rows: [saved]} = await admin.query('SELECT mapping FROM setup.column_maps WHERE firm_id=$1', [firmId]);
  assert.equal(saved.mapping['employee id'], null);
});

test('people: commit to HR, managers first; failures are kept with HR\'s reason; re-running is safe', async () => {
  const {results, verify} = await setup.commitPeople(db, apps, ACTOR, firmId);
  // Shah refused by HR; the others in.
  assert.deepEqual(results, {committed: 3, failed: 1, unchanged: 0});
  const review = await setup.reviewPeople(db, firmId);
  const shah = review.people.find((p) => p.label === 'Priya Shah');
  assert.equal(shah.outcome, 'commit_failed');
  assert.match(shah.commit_error, /not a timesheet supervisor/);
  const hr = [...apps._state.people.get(firmId).values()];
  assert.equal(hr.length, 3);
  const alex = hr.find((p) => p.person.last_name === 'Morgan');
  const sam = hr.find((p) => p.person.last_name === 'Taylor');
  assert.equal(sam.position.manager_person_id, alex.person_id);
  assert.equal(sam.status, 'active');
  assert.equal(sam.imported, true);
  assert.ok(sam.catch_up.some((t) => t.code === 'policies'));
  assert.equal(alex.pay_rate.amount, '52000');
  // Reid has no timesheet worker (stand-in fault): Verify finds it missing.
  assert.ok(verify.missing.some((m) => m.label === 'Dan Reid' && m.app === 'timesheet'));
  const accounts = await apps.signin.readBack(firmId);
  assert.equal(accounts.find((a) => a.email === 'alex.morgan@example.co.uk').apps.timesheet, 'supervisor');
  assert.equal(accounts.find((a) => a.email === 'sam.taylor@example.co.uk').apps.timesheet, 'supervisor');
  assert.equal(accounts.find((a) => a.email === 'dan@reid-electrical.co.uk').apps.timesheet, 'worker');

  failOn.person = null;
  const second = await setup.commitPeople(db, apps, ACTOR, firmId);
  assert.deepEqual(second.results, {committed: 1, failed: 0, unchanged: 3});
  assert.equal(apps._state.people.get(firmId).size, 4);
  const priya = [...apps._state.people.get(firmId).values()].find((p) => p.person.last_name === 'Shah');
  assert.equal(priya.position.manager_person_id, sam.person_id);
});

test('quoting: rates list and kits commit to Quoting; kits reference the new price items', async () => {
  const none = await setup.uploadBom(db, apps, ACTOR, firmId, {buffer: bomTemplate(), fileName: 'bom.xlsx'});
  assert.equal(none.rates.length, 0);
  assert.ok(none.examplesFound > 0);
  const r = await setup.uploadBom(db, apps, ACTOR, firmId, {buffer: bomTemplate(), fileName: 'bom.xlsx', includeExamples: true});
  assert.equal(r.rates.length, 12);
  assert.equal(r.kits.length, 1);
  assert.equal(r.kits[0].data.subtotal, 26800);
  const {results} = await setup.commitQuoting(db, apps, ACTOR, firmId);
  assert.deepEqual(results, {rates: 12, kits: 1, failed: 0});
  const q = await apps.quoting.readBack(firmId);
  assert.equal(q.items.length, 12);
  assert.equal(q.kits[0].status, 'draft');
  const ids = new Set(q.items.map((i) => i.id));
  const priced = q.kits[0].lines.filter((l) => l.priceItemId);
  assert.equal(priced.length, 7);
  assert.ok(priced.every((l) => ids.has(l.priceItemId)));
  const again = await setup.commitQuoting(db, apps, ACTOR, firmId);
  assert.deepEqual(again.results, {rates: 0, kits: 0, failed: 0});
});

test('readiness blocks go-live until the gaps are closed', async () => {
  const rep = await setup.readiness(db, apps, firmId);
  assert.equal(rep.canGoLive, false);
  const by = Object.fromEntries(rep.checks.map((c) => [c.key, c]));
  assert.ok(by.records_open.ok);
  assert.ok(by.copies.items.some((i) => /Dan Reid: no Mi Timesheet worker/.test(i)));
  assert.deepEqual(by.titles_mapped.items, ['Apprentice electrician (site)']);
  assert.deepEqual(by.titles_mapped_office.items, ['Contracts manager']);
  assert.deepEqual(by.holiday.items, ['Priya Shah']);
  assert.ok(!by.prices_confirmed.ok);
  assert.equal(by.kits_pending.items[0], '12-module installation, overseas: 5 pending');
  await assert.rejects(setup.goLive(db, apps, ACTOR, firmId), /blocking checks? left/);
});

test('go-live starts the 30-day clock; staging copies are then deleted, the log kept', async () => {
  await admin.query(`UPDATE setup.firms SET status='live', went_live_at=now() - interval '31 days' WHERE id=$1`, [firmId]);
  assert.equal(await setup.purgeStaging(db), 1);
  const {rows: [c]} = await admin.query(`SELECT (SELECT count(*) FROM setup.records WHERE firm_id=$1)::int AS records,
    (SELECT count(*) FROM setup.batches WHERE firm_id=$1)::int AS batches, (SELECT count(*) FROM setup.events WHERE firm_id=$1)::int AS events`, [firmId]);
  assert.deepEqual([c.records, c.batches], [0, 0]);
  assert.ok(c.events > 5);
  await assert.rejects(setup.uploadPeople(db, apps, ACTOR, firmId, {buffer: xeroPayrollCsv(), fileName: 'x.csv', source: 'xero_payroll'}), /staging data has been deleted/);
  assert.equal(await setup.purgeStaging(db), 0);
  await assert.rejects(admin.query('DELETE FROM setup.events'), /append-only/);
});
