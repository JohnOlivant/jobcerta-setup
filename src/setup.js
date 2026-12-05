// What Setup does, step by step: create the firm, stage files, check them, commit to the master
// apps in dependency order, verify every downstream copy, report readiness and go live.
// `db` is a pg Pool (or client) on Setup's own schema; `apps` is an adapter (adapters/http.js or
// adapters/memory.js).
import {readWorkbook} from './read-sheet.js';
import * as n from './normalise.js';
import {FIELD_BY_KEY} from './people/fields.js';
import {readPeopleFile, candidatesFrom, mergePeople, checkPeople, personRef, commitOrder, hrPayload, SOURCES} from './people/stage.js';
import {readBom, kitDefinition, priceItems, codeKey} from './quoting/bom.js';

export class SetupError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new SetupError(status, message); };

/** JSON with keys sorted, so data read back from jsonb (which reorders keys) compares equal. */
function same(a, b) {
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k])])) : v);
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

const APPS = ['hr', 'timesheet', 'scheduling', 'quoting', 'finance', 'mis'];
const APP_NAMES = {hr: 'HR', timesheet: 'Mi Timesheet', scheduling: 'Scheduling', quoting: 'Quoting', finance: 'Finance Control Centre', mis: 'MIS', signin: 'Sign-in'};

async function log(db, firmId, actor, action, details = {}) {
  await db.query('INSERT INTO setup.events (firm_id, actor, action, details) VALUES ($1,$2,$3,$4)', [firmId, actor, action, details]);
}

// ---------------------------------------------------------------- firm

export function cleanFirm(input) {
  const problems = [];
  const name = n.text(input.name, 200).value;
  if (!name) problems.push('Firm name is required.');
  const owner = n.email(input.owner_email);
  if (!owner.value) problems.push('The owner\'s work email is required (it becomes their sign-in).');
  const vat = input.vat_number ? String(input.vat_number).toUpperCase().replace(/\s+/g, '') : null;
  const vatNo = vat && !vat.startsWith('GB') ? `GB${vat}` : vat;
  if (vatNo && !/^GB\d{9}(\d{3})?$/.test(vatNo)) problems.push('VAT number should be GB and nine digits.');
  const company = input.company_number ? String(input.company_number).toUpperCase().replace(/\s+/g, '').padStart(8, '0') : null;
  if (company && !/^[A-Z0-9]{8}$/.test(company)) problems.push('Company number should be eight characters.');
  const month = input.year_start_month === undefined || input.year_start_month === '' ? 4 : Number(input.year_start_month);
  if (!Number.isInteger(month) || month < 1 || month > 12) problems.push('Financial year start should be a month from 1 to 12.');
  const pay = input.pay_frequency || 'weekly';
  if (!['weekly', 'fortnightly', 'four_weekly', 'monthly'].includes(pay)) problems.push('Pay frequency should be weekly, fortnightly, four-weekly or monthly.');
  const apps = Array.isArray(input.apps) && input.apps.length ? input.apps : APPS;
  if (apps.some((a) => !APPS.includes(a))) problems.push(`Apps must be from: ${APPS.join(', ')}.`);
  if (!apps.includes('hr')) problems.push('HR is needed: every other app takes its people from HR.');
  const runBy = input.run_by || 'self';
  if (!['self', 'service'].includes(runBy)) problems.push('Run by should be self or service.');
  if (problems.length) fail(400, problems.join(' '));
  return {name, legal_name: n.text(input.legal_name, 200).value, company_number: company, vat_number: vatNo,
    cis_registered: input.cis_registered === true || input.cis_registered === 'true', year_start_month: month, pay_frequency: pay,
    apps, run_by: runBy, owner_email: owner.value};
}

/** Creates the firm, whose id becomes the one firm id across the suite, and registers it with every app on its plan. */
export async function createFirm(db, apps, actor, input) {
  const f = cleanFirm(input);
  const {rows: [firm]} = await db.query(
    `INSERT INTO setup.firms (name, legal_name, company_number, vat_number, cis_registered, year_start_month, pay_frequency, apps, run_by, owner_email, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [f.name, f.legal_name, f.company_number, f.vat_number, f.cis_registered, f.year_start_month, f.pay_frequency, f.apps, f.run_by, f.owner_email, actor]);
  await log(db, firm.id, actor, 'firm.created', {name: f.name, apps: f.apps, run_by: f.run_by});
  await registerApps(db, apps, actor, firm.id);
  return getFirm(db, firm.id);
}

// The owner's role in each app on the sign-in. Finance has no "admin": its top role is director.
const OWNER_ROLE = {finance: 'director'};

/**
 * Registers (or re-tries registering) the firm with each app on its plan, then gives the owner a sign-in.
 * Mi Timesheet goes first: HR keeps its firms in step with the timesheet's and refuses a firm the timesheet lacks.
 */
export async function registerApps(db, apps, actor, firmId) {
  const firm = await firmRow(db, firmId);
  const order = [...firm.apps].sort((a, b) => (a === 'timesheet' ? -1 : 0) - (b === 'timesheet' ? -1 : 0));
  for (const app of [...order, 'signin']) {
    const {rows: [done]} = await db.query('SELECT registered_at FROM setup.firm_apps WHERE firm_id=$1 AND app=$2', [firmId, app]);
    if (done?.registered_at) continue;
    let error = null;
    try {
      if (app === 'signin') {
        for (const a of firm.apps) await apps.signin.provision(firmId, {email: firm.owner_email, displayName: firm.name, app: a, role: OWNER_ROLE[a] ?? 'admin', tenantName: firm.name});
      } else {
        await apps.registerFirm(app, firm);
      }
    } catch (e) { error = e.message; }
    await db.query(`INSERT INTO setup.firm_apps (firm_id, app, registered_at, error) VALUES ($1,$2,$3,$4)
      ON CONFLICT (firm_id, app) DO UPDATE SET registered_at=EXCLUDED.registered_at, error=EXCLUDED.error`,
    [firmId, app, error ? null : new Date(), error]);
    await log(db, firmId, actor, error ? 'app.register_failed' : 'app.registered', {app, error});
  }
}

async function firmRow(db, firmId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(firmId))) fail(404, 'No such firm.');
  const {rows: [firm]} = await db.query('SELECT * FROM setup.firms WHERE id=$1', [firmId]);
  if (!firm) fail(404, 'No such firm.');
  return firm;
}

export async function getFirm(db, firmId) {
  const firm = await firmRow(db, firmId);
  const {rows: appRows} = await db.query('SELECT app, registered_at, error FROM setup.firm_apps WHERE firm_id=$1 ORDER BY app', [firmId]);
  const {rows: counts} = await db.query(`SELECT kind, outcome, count(*)::int AS n FROM setup.records WHERE firm_id=$1 GROUP BY kind, outcome`, [firmId]);
  const {rows: batches} = await db.query(`SELECT phase, files, options, updated_at FROM setup.batches WHERE firm_id=$1`, [firmId]);
  return {...firm, registrations: appRows.map((a) => ({...a, label: APP_NAMES[a.app]})), counts,
    batches: Object.fromEntries(batches.map((b) => [b.phase, {files: b.files.map(fileSummary), options: b.options, updated_at: b.updated_at}]))};
}

const fileSummary = (f) => ({name: f.name, source: f.source, sourceLabel: SOURCES[f.source]?.label ?? f.source, sheet: f.sheet,
  rows: f.rows?.length ?? f.rowCount ?? 0, mapping: f.mapping, unmapped: f.unmapped, dropped: f.dropped, layout: f.layout, uploaded_at: f.uploaded_at});

export async function listFirms(db) {
  const {rows} = await db.query('SELECT id, name, status, run_by, created_at, went_live_at FROM setup.firms ORDER BY created_at DESC LIMIT 500');
  return rows;
}

async function batchFor(db, firmId, phase) {
  const {rows: [b]} = await db.query(
    `INSERT INTO setup.batches (firm_id, phase) VALUES ($1,$2) ON CONFLICT (firm_id, phase) DO UPDATE SET updated_at=setup.batches.updated_at RETURNING *`,
    [firmId, phase]);
  return b;
}

async function assertSettingUp(db, firmId) {
  const firm = await firmRow(db, firmId);
  if (firm.purged_at) fail(409, 'This firm went live and its staging data has been deleted. Start a top-up load instead.');
  return firm;
}

// ---------------------------------------------------------------- people

/** Adds a people file to the firm's people batch and re-checks the whole batch. */
export async function uploadPeople(db, apps, actor, firmId, {buffer, fileName, source}) {
  await assertSettingUp(db, firmId);
  if (!SOURCES[source]) fail(400, `Choose what the file is: ${Object.keys(SOURCES).join(', ')}.`);
  let sheets;
  try { ({sheets} = await readWorkbook(buffer)); } catch (e) { fail(400, e.message); }
  const batch = await batchFor(db, firmId, 'people');
  const probe = readPeopleFile(sheets, source);
  if (!probe.sheet || !probe.rows.length) fail(400, 'No people found in that file: it needs a header row and at least one row below it.');
  const {rows: [saved]} = await db.query('SELECT mapping FROM setup.column_maps WHERE firm_id=$1 AND layout=$2', [firmId, probe.layout]);
  const file = saved ? readPeopleFile(sheets, source, saved.mapping) : probe;
  const files = [...batch.files.filter((f) => !(f.name === fileName && f.source === source)),
    {...file, name: String(fileName || 'upload').slice(0, 200), uploaded_at: new Date().toISOString()}];
  await db.query('UPDATE setup.batches SET files=$2, updated_at=now(), version=version+1 WHERE id=$1', [batch.id, JSON.stringify(files)]);
  await log(db, firmId, actor, 'people.uploaded', {file: fileName, source, rows: file.rows.length, bank_columns_dropped: file.dropped.length});
  const result = await restagePeople(db, apps, firmId);
  return {file: fileSummary(file), ...result};
}

/** Changes which field a column holds for a file layout; remembered for the next file like it. */
export async function setPeopleMapping(db, apps, actor, firmId, {layout, mapping}) {
  await assertSettingUp(db, firmId);
  for (const v of Object.values(mapping || {})) if (v !== null && !FIELD_BY_KEY[v]) fail(400, `Unknown field ${v}.`);
  const batch = await batchFor(db, firmId, 'people');
  const files = batch.files.map((f) => (f.layout === layout ? {...f, mapping: {...f.mapping, ...mapping},
    unmapped: f.headers.filter((h) => !({...f.mapping, ...mapping})[h])} : f));
  if (!files.some((f) => f.layout === layout)) fail(404, 'No uploaded file has that layout.');
  const full = files.find((f) => f.layout === layout).mapping;
  await db.query(`INSERT INTO setup.column_maps (firm_id, layout, mapping) VALUES ($1,$2,$3)
    ON CONFLICT (firm_id, layout) DO UPDATE SET mapping=EXCLUDED.mapping, updated_at=now()`, [firmId, layout, full]);
  await db.query('UPDATE setup.batches SET files=$2, updated_at=now(), version=version+1 WHERE id=$1', [batch.id, JSON.stringify(files)]);
  await log(db, firmId, actor, 'people.mapping_changed', {mapping});
  return restagePeople(db, apps, firmId);
}

export async function removePeopleFile(db, apps, actor, firmId, {name, source}) {
  await assertSettingUp(db, firmId);
  const batch = await batchFor(db, firmId, 'people');
  const files = batch.files.filter((f) => !(f.name === name && f.source === source));
  await db.query('UPDATE setup.batches SET files=$2, updated_at=now(), version=version+1 WHERE id=$1', [batch.id, JSON.stringify(files)]);
  await log(db, firmId, actor, 'people.file_removed', {name, source});
  return restagePeople(db, apps, firmId);
}

/** A fix typed in Setup for one person and field. Kept in the batch, so it survives re-uploads. */
export async function fixPerson(db, apps, actor, firmId, {ref, field, value}) {
  await assertSettingUp(db, firmId);
  const def = FIELD_BY_KEY[field];
  if (!def || def.hidden) fail(400, `Unknown field ${field}.`);
  const {value: clean, problem} = def.clean(value);
  if (problem) fail(400, `${def.label} ${problem}.`);
  const batch = await batchFor(db, firmId, 'people');
  const fixes = {...batch.fixes, [ref]: {...(batch.fixes[ref] || {}), [field]: clean}};
  await db.query('UPDATE setup.batches SET fixes=$2, updated_at=now(), version=version+1 WHERE id=$1', [batch.id, fixes]);
  await log(db, firmId, actor, 'people.fixed', {ref: ref.startsWith('ni:') ? 'ni:…' : ref, field});
  return restagePeople(db, apps, firmId);
}

/** Re-runs matching and checks over every people file, keeping committed and skipped records' state. */
export async function restagePeople(db, apps, firmId) {
  const batch = await batchFor(db, firmId, 'people');
  const candidates = batch.files.flatMap(candidatesFrom);
  const people = mergePeople(candidates);
  for (const p of people) {
    p.ref = personRef(p.fields);
    for (const [field, value] of Object.entries(batch.fixes[p.ref] || {})) {
      if (value === null) delete p.fields[field]; else p.fields[field] = value;
      p.problems = p.problems.filter((x) => x.field !== field);
    }
  }
  let existing = [];
  try { existing = await apps.hr.existingPeople(firmId); } catch { existing = []; }
  checkPeople(people, existing);

  const {rows: old} = await db.query(`SELECT * FROM setup.records WHERE firm_id=$1 AND kind='person'`, [firmId]);
  const oldByRef = new Map(old.map((r) => [r.ref, r]));
  const keep = new Set();
  for (const p of people) {
    keep.add(p.ref);
    const prev = oldByRef.get(p.ref);
    const data = {fields: p.fields, catchUp: p.catchUp, conflicts: p.conflicts, matchedOn: p.matchedOn,
      manager: p.managerRef?.staged ? {ref: p.managerRef.staged.ref} : p.managerRef?.personId ? {personId: p.managerRef.personId} : null};
    let outcome = p.outcome;
    const target = prev?.target_id ?? p.targetId;
    if (prev?.outcome === 'skipped') outcome = 'skipped';
    else if (outcome !== 'failed') {
      if (prev?.outcome === 'committed' && same(prev.data, data)) outcome = 'committed';
      else if (target) outcome = 'merge';
    }
    const label = `${p.fields.first_name ?? '?'} ${p.fields.last_name ?? '?'}`;
    await db.query(`INSERT INTO setup.records (firm_id, batch_id, kind, ref, label, data, sources, problems, outcome, target_id)
      VALUES ($1,$2,'person',$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (firm_id, kind, ref) DO UPDATE SET label=EXCLUDED.label, data=EXCLUDED.data, sources=EXCLUDED.sources,
        problems=EXCLUDED.problems, outcome=EXCLUDED.outcome, target_id=EXCLUDED.target_id, updated_at=now()`,
    [firmId, batch.id, p.ref, label, data, JSON.stringify(p.sources.map(({raw, ...s}) => s)), JSON.stringify(p.problems), outcome, target]);
  }
  // Records whose rows are no longer in any file go, unless they reached HR.
  const gone = old.filter((r) => !keep.has(r.ref) && !r.committed_at).map((r) => r.id);
  if (gone.length) await db.query('DELETE FROM setup.records WHERE id = ANY($1)', [gone]);
  return reviewPeople(db, firmId);
}

export async function reviewPeople(db, firmId) {
  const {rows} = await db.query(`SELECT ref, label, data, sources, problems, outcome, skip_reason, target_id, commit_error, committed_at
    FROM setup.records WHERE firm_id=$1 AND kind='person' ORDER BY (outcome='failed') DESC, label`, [firmId]);
  const summary = {};
  for (const r of rows) summary[r.outcome] = (summary[r.outcome] || 0) + 1;
  return {summary, people: rows};
}

/** Skips a record with a reason (it then shows as skipped, never silently dropped), or takes the skip back. */
export async function skipRecord(db, apps, actor, firmId, {kind, ref, reason, undo = false}) {
  await assertSettingUp(db, firmId);
  const {rows: [r]} = await db.query('SELECT * FROM setup.records WHERE firm_id=$1 AND kind=$2 AND ref=$3', [firmId, kind, ref]);
  if (!r) fail(404, 'No such record.');
  if (r.outcome === 'committed') fail(409, 'Already loaded into the app; change it there.');
  if (!undo && !n.text(reason, 300).value) fail(400, 'Say why it is being skipped.');
  await db.query(`UPDATE setup.records SET outcome=$2, skip_reason=$3, updated_at=now() WHERE id=$1`,
    [r.id, undo ? 'new' : 'skipped', undo ? null : n.text(reason, 300).value]);
  await log(db, firmId, actor, undo ? 'record.unskipped' : 'record.skipped', {kind, label: r.label, reason});
  return kind === 'person' ? restagePeople(db, apps, firmId) : restageQuoting(db, apps, firmId);
}

/**
 * Commits every person ready to go into HR, line managers first. HR's own links then make the
 * timesheet worker; Setup gives each person their sign-in. Safe to repeat: HR matches on setup_ref.
 */
export async function commitPeople(db, apps, actor, firmId) {
  await assertSettingUp(db, firmId);
  await restagePeople(db, apps, firmId);
  const firm = await firmRow(db, firmId);
  const {rows} = await db.query(`SELECT * FROM setup.records WHERE firm_id=$1 AND kind='person'`, [firmId]);
  const byRef = new Map(rows.map((r) => [r.ref, r]));
  const nodes = rows.map((r) => ({r, fields: r.data.fields}));
  const nodeByRef = new Map(nodes.map((x) => [x.r.ref, x]));
  for (const x of nodes) if (x.r.data.manager?.ref) x.managerRef = {staged: nodeByRef.get(x.r.data.manager.ref)};
  const managers = new Set(rows.map((r) => r.data.manager?.ref).filter(Boolean));
  const results = {committed: 0, failed: 0, unchanged: 0};

  for (const x of commitOrder(nodes)) {
    const r = byRef.get(x.r.ref);
    if (r.outcome === 'committed') { results.unchanged++; continue; }
    if (!['new', 'merge', 'commit_failed'].includes(r.outcome)) continue;
    let managerId = r.data.manager?.personId ?? null;
    if (r.data.manager?.ref) {
      const m = byRef.get(r.data.manager.ref);
      if (m?.outcome !== 'committed') {
        await markFailed(db, r, `Line manager ${m?.label ?? ''} was not loaded, so this person waits for them.`);
        results.failed++; continue;
      }
      managerId = m.target_id;
    }
    const payload = hrPayload({fields: r.data.fields, catchUp: r.data.catchUp, setupRef: r.ref, targetId: r.target_id}, managerId);
    try {
      const res = await apps.hr.importPerson(firmId, payload);
      r.outcome = 'committed'; r.target_id = res.person_id;
      await db.query(`UPDATE setup.records SET outcome='committed', target_id=$2, commit_error=NULL, committed_at=now(), updated_at=now() WHERE id=$1`, [r.id, res.person_id]);
      await expectTraces(db, r, firm, x.fields);
      results.committed++;
    } catch (e) {
      await markFailed(db, r, e.message);
      results.failed++;
    }
  }

  // Sign-ins: Mi Timesheet access for everyone with a work email, as supervisor if they manage someone.
  const {rows: done} = await db.query(`SELECT * FROM setup.records WHERE firm_id=$1 AND kind='person' AND outcome='committed'`, [firmId]);
  for (const r of done) {
    const f = r.data.fields;
    if (!f.email || !firm.apps.includes('timesheet')) continue;
    try {
      await apps.signin.provision(firmId, {email: f.email, displayName: `${f.preferred_name || f.first_name} ${f.last_name}`,
        app: 'timesheet', role: managers.has(r.ref) ? 'supervisor' : 'worker', tenantName: firm.name});
    } catch (e) {
      await db.query(`UPDATE setup.traces SET status='missing', detail=$2, checked_at=now() WHERE record_id=$1 AND app='signin'`, [r.id, e.message]);
    }
  }
  await log(db, firmId, actor, 'people.committed', results);
  const verify = await verifyFirm(db, apps, firmId);
  return {results, verify};
}

async function markFailed(db, r, message) {
  r.outcome = 'commit_failed';
  await db.query(`UPDATE setup.records SET outcome='commit_failed', commit_error=$2, updated_at=now() WHERE id=$1`, [r.id, message]);
}

async function expectTraces(db, r, firm, f) {
  const expected = [['hr', 'person']];
  if (firm.apps.includes('timesheet')) expected.push(['timesheet', 'worker']);
  if (f.email && firm.apps.includes('timesheet')) expected.push(['signin', 'account']);
  for (const [app, what] of expected) {
    await db.query(`INSERT INTO setup.traces (record_id, firm_id, app, expected) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [r.id, firm.id, app, what]);
  }
}

// ---------------------------------------------------------------- quoting

/** Loads the BOM import template (rates list and kits) as the firm's quoting batch, replacing any earlier one. */
export async function uploadBom(db, apps, actor, firmId, {buffer, fileName, includeExamples = false}) {
  await assertSettingUp(db, firmId);
  let sheets;
  try { ({sheets} = await readWorkbook(buffer)); } catch (e) { fail(400, e.message); }
  const plain = Object.fromEntries(Object.entries(sheets).map(([name, grid]) => [name,
    grid.map((row) => (row || []).map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null)))]));
  const probe = readBom(plain, {includeExamples});
  if (probe.fileProblems.some((p) => p.level === 'block') && !probe.rates.length && !probe.kits.length) fail(400, probe.fileProblems[0].message);
  const batch = await batchFor(db, firmId, 'quoting');
  const file = {name: String(fileName || 'upload').slice(0, 200), source: 'bom_template', sheet: 'Rates list, Kits, Kit questions, Kit lines',
    rowCount: probe.rates.length + probe.kits.reduce((s, k) => s + k.lines.length, 0), uploaded_at: new Date().toISOString()};
  await db.query('UPDATE setup.batches SET files=$2, staged=$3, options=$4, updated_at=now(), version=version+1 WHERE id=$1',
    [batch.id, JSON.stringify([file]), {sheets: plain}, {includeExamples: !!includeExamples}]);
  await log(db, firmId, actor, 'quoting.uploaded', {file: fileName, rates: probe.rates.length, kits: probe.kits.length, examples: probe.examplesFound});
  return restageQuoting(db, apps, firmId);
}

export async function restageQuoting(db, apps, firmId) {
  const batch = await batchFor(db, firmId, 'quoting');
  if (!batch.staged.sheets) return reviewQuoting(db, firmId);
  let known = {};
  try { known = await apps.quoting.knownPriceItems(firmId); } catch { known = {}; }
  const bom = readBom(batch.staged.sheets, {known, includeExamples: !!batch.options.includeExamples});

  const {rows: old} = await db.query(`SELECT * FROM setup.records WHERE firm_id=$1 AND kind IN ('rate','kit')`, [firmId]);
  const oldBy = new Map(old.map((r) => [`${r.kind}|${r.ref}`, r]));
  const keep = new Set();
  const upsert = async (kind, ref, label, data, problems, blocked, sources) => {
    keep.add(`${kind}|${ref}`);
    const prev = oldBy.get(`${kind}|${ref}`);
    let outcome = blocked ? 'failed' : prev?.target_id ? 'merge' : 'new';
    if (prev?.outcome === 'skipped') outcome = 'skipped';
    else if (!blocked && prev?.outcome === 'committed' && same(prev.data, data)) outcome = 'committed';
    await db.query(`INSERT INTO setup.records (firm_id, batch_id, kind, ref, label, data, sources, problems, outcome, target_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (firm_id, kind, ref) DO UPDATE SET label=EXCLUDED.label, data=EXCLUDED.data, sources=EXCLUDED.sources,
        problems=EXCLUDED.problems, outcome=EXCLUDED.outcome, updated_at=now()`,
    [firmId, batch.id, kind, ref, label, data, JSON.stringify(sources), JSON.stringify(problems), outcome, prev?.target_id ?? null]);
  };
  const dupes = new Set();
  for (const r of bom.rates) {
    if (!r.code) continue;
    const ref = codeKey(r.code);
    if (dupes.has(ref)) continue;
    dupes.add(ref);
    const {problems, rowNumber, ...data} = r;
    await upsert('rate', ref, `${r.code}: ${r.description ?? ''}`, data, problems, problems.some((p) => p.level === 'block'),
      [{sheet: 'Rates list', rowNumber}]);
  }
  // A kit can only go in once every rate it names will be there.
  const rateBlocked = new Set(bom.rates.filter((r) => r.problems.some((p) => p.level === 'block')).map((r) => codeKey(r.code)));
  for (const kit of bom.kits) {
    const problems = [...kit.problems, ...kit.lines.flatMap((l) => l.problems.map((p) => ({...p, message: `Kit lines row ${l.rowNumber} (${l.description ?? 'no description'}): ${p.message}`})))];
    for (const l of kit.lines) {
      if (l.priceFrom === 'rates' && rateBlocked.has(codeKey(l.rateCode))) problems.push({level: 'block', message: `Kit lines row ${l.rowNumber}: rate ${l.rateCode} has a problem on the Rates list, so this kit waits for it.`});
    }
    const blocked = problems.some((p) => p.level === 'block');
    await upsert('kit', codeKey(kit.name), kit.name, {name: kit.name, description: kit.description, jobType: kit.jobType, questions: kit.questions,
      lines: kit.lines.map(({problems: _p, ...l}) => l), subtotal: kit.subtotal, pendingCount: kit.pendingCount}, problems, blocked,
    [{sheet: 'Kits', rowNumber: kit.rowNumber}]);
  }
  const gone = old.filter((r) => !keep.has(`${r.kind}|${r.ref}`) && !r.committed_at).map((r) => r.id);
  if (gone.length) await db.query('DELETE FROM setup.records WHERE id = ANY($1)', [gone]);
  const review = await reviewQuoting(db, firmId);
  return {...review, fileProblems: bom.fileProblems, examplesSkipped: bom.examplesSkipped, examplesFound: bom.examplesFound};
}

export async function reviewQuoting(db, firmId) {
  const {rows} = await db.query(`SELECT kind, ref, label, data, sources, problems, outcome, skip_reason, target_id, commit_error, committed_at
    FROM setup.records WHERE firm_id=$1 AND kind IN ('rate','kit') ORDER BY kind DESC, (outcome='failed') DESC, label`, [firmId]);
  const summary = {rate: {}, kit: {}};
  for (const r of rows) summary[r.kind][r.outcome] = (summary[r.kind][r.outcome] || 0) + 1;
  return {summary, rates: rows.filter((r) => r.kind === 'rate'), kits: rows.filter((r) => r.kind === 'kit')};
}

/** Commits the rates list, then the kits (as drafts), to Quoting. Safe to repeat. */
export async function commitQuoting(db, apps, actor, firmId) {
  await assertSettingUp(db, firmId);
  const firm = await firmRow(db, firmId);
  if (!firm.apps.includes('quoting')) fail(409, 'Quoting is not on this firm\'s plan.');
  await restageQuoting(db, apps, firmId);
  const {rows} = await db.query(`SELECT * FROM setup.records WHERE firm_id=$1 AND kind IN ('rate','kit')`, [firmId]);
  const rates = rows.filter((r) => r.kind === 'rate');
  const toSend = rates.filter((r) => ['new', 'merge', 'commit_failed'].includes(r.outcome));
  const results = {rates: 0, kits: 0, failed: 0};
  const ids = Object.fromEntries(rates.filter((r) => r.target_id).map((r) => [r.ref, r.target_id]));
  const batch = await batchFor(db, firmId, 'quoting');
  if (toSend.length) {
    try {
      const res = await apps.quoting.importRates(firmId, {list: {name: 'Rates list', kind: 'rates', source_file: batch.files[0]?.name ?? null},
        items: priceItems(toSend.map((r) => r.data))});
      for (const it of res.items) ids[codeKey(it.code)] = it.id;
      for (const r of toSend) {
        const id = ids[r.ref];
        if (id) {
          await db.query(`UPDATE setup.records SET outcome='committed', target_id=$2, commit_error=NULL, committed_at=now(), updated_at=now() WHERE id=$1`, [r.id, id]);
          await db.query(`INSERT INTO setup.traces (record_id, firm_id, app, expected) VALUES ($1,$2,'quoting','price_item') ON CONFLICT DO NOTHING`, [r.id, firmId]);
          r.outcome = 'committed'; results.rates++;
        } else { await markFailed(db, r, 'Quoting did not return this rate.'); results.failed++; }
      }
    } catch (e) {
      for (const r of toSend) await markFailed(db, r, e.message);
      results.failed += toSend.length;
    }
  }
  const rateOk = new Set(rates.filter((r) => r.outcome === 'committed').map((r) => r.ref));
  const kits = rows.filter((r) => r.kind === 'kit' && ['new', 'merge', 'commit_failed'].includes(r.outcome));
  const ready = [];
  for (const k of kits) {
    const missing = k.data.lines.filter((l) => l.priceFrom === 'rates' && !rateOk.has(codeKey(l.rateCode)));
    if (missing.length) { await markFailed(db, k, `Rates not loaded yet: ${[...new Set(missing.map((l) => l.rateCode))].join(', ')}.`); results.failed++; continue; }
    ready.push(k);
  }
  if (ready.length) {
    let answers;
    try {
      answers = await apps.quoting.importKits(firmId, ready.map((k) => ({setup_ref: k.ref, name: k.data.name, description: k.data.description,
        job_type: k.data.jobType, status: 'draft', definition: kitDefinition(k.data, ids)})));
    } catch (e) {
      answers = ready.map((k) => ({setup_ref: k.ref, error: e.message}));
    }
    for (const a of answers) {
      const k = ready.find((x) => x.ref === a.setup_ref);
      if (!k) continue;
      if (a.id) {
        await db.query(`UPDATE setup.records SET outcome='committed', target_id=$2, commit_error=NULL, committed_at=now(), updated_at=now() WHERE id=$1`, [k.id, a.id]);
        await db.query(`INSERT INTO setup.traces (record_id, firm_id, app, expected) VALUES ($1,$2,'quoting','kit') ON CONFLICT DO NOTHING`, [k.id, firmId]);
        results.kits++;
      } else { await markFailed(db, k, a.error || 'Quoting refused the kit.'); results.failed++; }
    }
  }
  await log(db, firmId, actor, 'quoting.committed', results);
  const verify = await verifyFirm(db, apps, firmId);
  return {results, verify};
}

// ---------------------------------------------------------------- verify, readiness, go-live

/**
 * Reads every app back and marks each expected copy present or missing, so "loaded" means the record
 * is really there. Returns counts per app: source rows, staged, committed, present downstream.
 */
export async function verifyFirm(db, apps, firmId) {
  const firm = await firmRow(db, firmId);
  const {rows: traces} = await db.query(`SELECT t.*, r.target_id, r.data, r.kind FROM setup.traces t JOIN setup.records r ON r.id=t.record_id WHERE t.firm_id=$1`, [firmId]);
  const reads = {};
  const read = async (key, fn) => { if (!(key in reads)) { try { reads[key] = await fn(); } catch (e) { reads[key] = {error: e.message}; } } return reads[key]; };
  for (const t of traces) {
    let status = 'missing', detail = null;
    if (t.app === 'hr' || t.app === 'timesheet') {
      const hr = await read('hr', () => apps.hr.readBack(firmId));
      if (hr.error) { status = 'missing'; detail = `HR could not be read: ${hr.error}`; }
      else {
        const p = hr.people.find((x) => x.person_id === t.target_id);
        if (t.app === 'hr') { status = p ? (p.status === 'active' ? 'present' : 'different') : 'missing'; detail = p && p.status !== 'active' ? `In HR as ${p.status}.` : null; }
        else { status = p?.timesheet_worker_id ? 'present' : 'missing'; detail = status === 'missing' ? 'No Mi Timesheet worker yet. HR makes it when the person is active; check their line manager is a supervisor.' : null; }
      }
    } else if (t.app === 'signin') {
      const acc = await read('signin', () => apps.signin.readBack(firmId));
      if (acc.error) detail = `Sign-in could not be read: ${acc.error}`;
      else {
        const a = acc.find((x) => x.email === t.data.fields.email);
        status = a?.apps?.timesheet ? 'present' : 'missing';
        if (status === 'missing') detail = 'No sign-in yet.';
      }
    } else if (t.app === 'quoting') {
      const qb = await read('quoting', () => apps.quoting.readBack(firmId));
      if (qb.error) detail = `Quoting could not be read: ${qb.error}`;
      else if (t.expected === 'price_item') status = qb.items.some((i) => i.id === t.target_id) ? 'present' : 'missing';
      else status = qb.kits.some((k) => k.id === t.target_id) ? 'present' : 'missing';
    }
    await db.query(`UPDATE setup.traces SET status=$4, detail=$5, checked_at=now() WHERE record_id=$1 AND app=$2 AND expected=$3`,
      [t.record_id, t.app, t.expected, status, detail]);
  }
  const {rows: counts} = await db.query(`SELECT r.kind, count(*)::int AS staged,
      count(*) FILTER (WHERE r.outcome='committed')::int AS committed
    FROM setup.records r WHERE r.firm_id=$1 GROUP BY r.kind`, [firmId]);
  const {rows: copies} = await db.query(`SELECT app, expected, status, count(*)::int AS n FROM setup.traces WHERE firm_id=$1 GROUP BY 1,2,3 ORDER BY 1,2,3`, [firmId]);
  const {rows: missing} = await db.query(`SELECT r.label, t.app, t.expected, t.detail FROM setup.traces t JOIN setup.records r ON r.id=t.record_id
    WHERE t.firm_id=$1 AND t.status<>'present' ORDER BY r.label LIMIT 200`, [firmId]);
  return {firm: firm.id, counts, copies: copies.map((c) => ({...c, label: APP_NAMES[c.app] ?? c.app})), missing: missing.map((m) => ({...m, appLabel: APP_NAMES[m.app] ?? m.app}))};
}

/** The readiness report: the checks from the design that apply to what Setup v1 loads. */
export async function readiness(db, apps, firmId) {
  const firm = await firmRow(db, firmId);
  const verify = await verifyFirm(db, apps, firmId);
  const {rows: records} = await db.query(`SELECT kind, label, data, outcome, problems FROM setup.records WHERE firm_id=$1`, [firmId]);
  const people = records.filter((r) => r.kind === 'person');
  const committedPeople = people.filter((r) => r.outcome === 'committed');
  const rates = records.filter((r) => r.kind === 'rate' && r.outcome === 'committed');
  const kits = records.filter((r) => r.kind === 'kit');
  const checks = [];
  const add = (key, title, app, level, items, okText) => checks.push({key, title, app, level, ok: items.length === 0, items: items.slice(0, 50), count: items.length, okText});

  add('records_open', 'Every uploaded row is loaded, or skipped with a reason', 'Setup', 'block',
    records.filter((r) => ['new', 'merge', 'failed', 'commit_failed'].includes(r.outcome)).map((r) => `${r.kind === 'person' ? 'Person' : r.kind === 'rate' ? 'Rate' : 'Kit'}: ${r.label} (${({new: 'not loaded yet', merge: 'update not loaded yet', failed: 'needs a fix', commit_failed: 'refused by the app'})[r.outcome]})`),
    'Nothing is waiting.');
  add('people_loaded', 'People are loaded into HR', 'HR', 'block', committedPeople.length ? [] : ['No one has been loaded into HR yet.'], `${committedPeople.length} people in HR.`);
  add('copies', 'Every active person has a Mi Timesheet worker and a sign-in', 'HR, Mi Timesheet, Sign-in', 'block',
    verify.missing.filter((m) => m.app === 'timesheet' || m.app === 'signin' || m.app === 'hr').map((m) => `${m.label}: no ${m.appLabel} ${m.expected === 'account' ? 'sign-in' : m.expected}${m.detail ? ` (${m.detail})` : ''}`),
    'All copies found.');
  const titles = new Map();
  for (const r of rates) for (const t of r.data.jobTitles || []) titles.set(t.toLowerCase(), r.data.code);
  const site = (f) => f.card_CSCS_number || f.card_ECS_number || ['cis', 'agency', 'casual'].includes(f.engagement_type);
  const unmapped = [...new Set(committedPeople.map((r) => r.data.fields).filter((f) => f.job_title && !titles.has(f.job_title.toLowerCase()))
    .map((f) => `${f.job_title}${site(f) ? ' (site)' : ''}`))];
  if (firm.apps.includes('quoting')) {
    add('rates_loaded', 'The rates list is loaded into Quoting', 'Quoting', 'block', rates.length ? [] : ['No rates have been loaded into Quoting yet.'], `${rates.length} rates in Quoting.`);
    add('titles_mapped', 'Every HR job title used on site is linked to a labour rate', 'HR, Quoting', 'block', unmapped.filter((t) => t.endsWith('(site)')),
      'Every site job title has a labour rate.');
    add('titles_mapped_office', 'Other job titles without a labour rate', 'HR, Quoting', 'warn', unmapped.filter((t) => !t.endsWith('(site)')),
      'Every job title has a labour rate.');
    add('labour_cost', 'Every labour rate has a cost rate', 'Quoting', 'block',
      rates.filter((r) => r.data.lineType === 'labour' && !(Number(r.data.rate) > 0)).map((r) => r.data.code), 'All labour rates are costed.');
    add('kits_priced', 'Every kit line resolves to a price item', 'Quoting', 'block',
      kits.filter((k) => k.outcome !== 'skipped' && k.outcome !== 'committed').map((k) => k.label), 'All kits loaded.');
    add('kits_pending', 'Kits with pending lines (budget quotes only)', 'Quoting', 'warn',
      kits.filter((k) => k.data.pendingCount > 0).map((k) => `${k.label}: ${k.data.pendingCount} pending`), 'No pending lines.');
    const today = new Date().toISOString().slice(0, 10);
    add('prices_confirmed', 'No price is unconfirmed or past its valid-to date', 'Quoting', 'warn',
      rates.filter((r) => !r.data.rateConfirmed || (r.data.validTo && r.data.validTo < today)).map((r) => r.data.code), 'All prices confirmed and in date.');
  }
  add('holiday', 'Opening holiday balance for every PAYE employee', 'HR', 'block',
    committedPeople.filter((r) => ['paye', 'apprentice'].includes(r.data.fields.engagement_type) && r.data.fields.holiday_balance === undefined).map((r) => r.label),
    'All loaded.');
  // A login made by Setup has no password until someone gives it one (invitation emails come later).
  let awaiting = [];
  try { awaiting = (await apps.signin.readBack(firmId)).filter((a) => a.needsPassword).map((a) => a.email); } catch { /* the copies check reports it */ }
  add('logins_password', 'Logins waiting for a first password (give each a temporary password: Reset password on the sign-in setup page)', 'Sign-in', 'warn', awaiting,
    'Every login has a password.');
  add('catch_up', 'Catch-up tasks for imported staff', 'HR', 'info',
    committedPeople.filter((r) => r.data.catchUp.length).map((r) => `${r.label}: ${r.data.catchUp.length} task${r.data.catchUp.length === 1 ? '' : 's'}`),
    'None.');
  const later = [];
  if (firm.apps.includes('scheduling')) later.push('Scheduling: skills, site inductions and crew bookings');
  if (firm.apps.includes('timesheet')) later.push('Mi Timesheet: pay periods, time codes and expense categories');
  if (firm.apps.includes('finance')) later.push('Finance Control Centre: P&L history, labour accounts and KPI targets');
  if (firm.apps.includes('quoting')) later.push('Quoting: customers, sites, open quotes and won jobs');
  checks.push({key: 'later', title: 'Still to come in a later Setup release', app: 'Setup', level: 'info', ok: false, items: later, count: later.length});

  const blocking = checks.filter((c) => c.level === 'block' && !c.ok);
  return {firm: {id: firm.id, name: firm.name, status: firm.status, went_live_at: firm.went_live_at, purge_after: firm.purge_after},
    canGoLive: blocking.length === 0, blocking: blocking.length, checks, verify};
}

/** Goes live once no blocking check is left. Starts the 30-day clock on staging data. */
export async function goLive(db, apps, actor, firmId) {
  const firm = await firmRow(db, firmId);
  if (firm.status === 'live') fail(409, 'Already live.');
  const report = await readiness(db, apps, firmId);
  if (!report.canGoLive) fail(409, `${report.blocking} blocking check${report.blocking === 1 ? '' : 's'} left on the readiness report.`);
  await db.query(`UPDATE setup.firms SET status='live', went_live_at=now(), version=version+1 WHERE id=$1`, [firmId]);
  await log(db, firmId, actor, 'firm.live', {});
  return getFirm(db, firmId);
}

/**
 * Deletes staging copies for firms that went live more than 30 days ago (decision 5 Dec 2026). The
 * firm row and the event log stay, so it is on record what was loaded and when.
 */
export async function purgeStaging(db, {on} = {}) {
  const {rows} = await db.query(`SELECT id FROM setup.firms WHERE status='live' AND purged_at IS NULL AND purge_after <= COALESCE($1::date, current_date)`, [on ?? null]);
  for (const {id} of rows) {
    const {rows: [c]} = await db.query(`SELECT count(*)::int AS n FROM setup.records WHERE firm_id=$1`, [id]);
    await db.query('DELETE FROM setup.traces WHERE firm_id=$1', [id]);
    await db.query('DELETE FROM setup.records WHERE firm_id=$1', [id]);
    await db.query('DELETE FROM setup.batches WHERE firm_id=$1', [id]);
    await db.query('DELETE FROM setup.column_maps WHERE firm_id=$1', [id]);
    await db.query('UPDATE setup.firms SET purged_at=now() WHERE id=$1', [id]);
    await log(db, id, 'retention', 'staging.purged', {records: c.n});
  }
  return rows.length;
}

export {APP_NAMES};
