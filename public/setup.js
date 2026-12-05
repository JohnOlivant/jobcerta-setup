// Jobcerta Setup screens. Plain JavaScript; everything the customer typed is shown with textContent.
'use strict';

const $ = (id) => document.getElementById(id);
const state = {me: null, fields: [], sources: [], firm: null, step: 'firm', filter: 'all'};

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

async function api(method, path, body, headers = {}) {
  const opts = {method, headers: {...headers}};
  if (state.me?.csrf) opts.headers['X-CSRF-Token'] = state.me.csrf;
  if (body instanceof Blob || body instanceof ArrayBuffer) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.signIn) { location.href = data.signIn; throw new Error('Signing in'); }
  if (!res.ok) throw new Error(data.error || `Setup answered ${res.status}.`);
  return data;
}

function banner(text, ok = false) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text || '';
  b.className = ok ? 'banner ok' : 'banner';
  if (text) window.scrollTo({top: 0, behavior: 'smooth'});
}

async function busy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Working…';
  try { banner(''); await fn(); } catch (e) { banner(e.message); } finally { btn.disabled = false; btn.textContent = label; }
}

const badge = (outcome) => h('span', {class: `badge b-${outcome}`, text: ({new: 'New', merge: 'Already in app: update', failed: 'Needs a fix',
  skipped: 'Skipped', committed: 'Loaded', commit_failed: 'App refused', present: 'Found', missing: 'Missing', block: 'Blocks go-live', warn: 'Warning', info: 'Info'})[outcome] ?? outcome});

function problemList(problems) {
  if (!problems?.length) return null;
  return h('ul', {class: 'problems'}, problems.map((p) => h('li', {class: p.level, text: p.message})));
}

function tally(summary, labels) {
  return h('div', {class: 'tally'}, Object.entries(labels).filter(([k]) => summary[k]).map(([k, l]) => h('div', {class: 't'}, h('b', {text: summary[k]}), l)));
}

// ------------------------------------------------------------------ start

async function start() {
  try {
    state.me = await api('GET', '/api/me');
    const f = await api('GET', '/api/fields');
    state.fields = f.fields; state.sources = f.sources;
  } catch (e) { banner(e.message); return; }
  $('who').textContent = `${state.me.label}${state.me.service ? ' · Jobcerta setup team' : ''}`;
  $('back').addEventListener('click', () => { history.pushState({}, '', '/'); route(); });
  window.addEventListener('popstate', route);
  route();
}

function route() {
  const id = new URLSearchParams(location.search).get('firm') || (!state.me.service && state.me.firms?.[0]);
  if (id) openFirm(id); else showFirms();
}

// ------------------------------------------------------------------ firms (setup team)

async function showFirms() {
  $('firm').hidden = true;
  const s = $('firms');
  s.hidden = false;
  s.replaceChildren();
  let firms = [];
  try { firms = (await api('GET', '/api/firms')).firms; } catch (e) { banner(e.message); }
  s.append(h('div', {class: 'card'}, h('h2', {text: 'Firms being set up'}),
    firms.length ? h('table', {}, h('tr', {}, h('th', {text: 'Firm'}), h('th', {text: 'Status'}), h('th', {text: 'Run by'}), h('th', {text: 'Started'})),
      firms.map((f) => h('tr', {}, h('td', {}, h('button', {class: 'link', text: f.name, onclick: () => { history.pushState({}, '', `/?firm=${f.id}`); route(); }})),
        h('td', {text: f.status === 'live' ? 'Live' : 'Setting up'}), h('td', {text: f.run_by === 'service' ? 'Jobcerta setup service' : 'The firm'}),
        h('td', {text: new Date(f.created_at).toLocaleDateString('en-GB')}))))
      : h('p', {class: 'muted', text: 'No firms yet.'})));
  s.append(newFirmForm());
}

function newFirmForm() {
  const field = (name, label, type = 'text', extra = {}) => h('label', {}, label, h('input', {name, type, ...extra}));
  const apps = [['hr', 'HR'], ['timesheet', 'Mi Timesheet'], ['scheduling', 'Scheduling'], ['quoting', 'Quoting'], ['finance', 'Finance Control Centre'], ['mis', 'MIS']];
  const form = h('form', {class: 'card'},
    h('h2', {text: 'Create a firm'}),
    h('p', {class: 'muted', text: 'This creates the firm once, with one firm id that every Jobcerta app uses, and gives the owner their sign-in.'}),
    h('div', {class: 'grid'},
      field('name', 'Firm name *', 'text', {required: true}), field('legal_name', 'Legal name'), field('company_number', 'Company number'),
      field('vat_number', 'VAT number'), field('owner_email', 'Owner\'s work email *', 'email', {required: true}),
      h('label', {}, 'Financial year starts', h('select', {name: 'year_start_month'}, ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
        .map((m, i) => h('option', {value: i + 1, selected: i === 3, text: m})))),
      h('label', {}, 'Pay frequency', h('select', {name: 'pay_frequency'}, [['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['four_weekly', 'Four-weekly'], ['monthly', 'Monthly']]
        .map(([v, t]) => h('option', {value: v, text: t})))),
      h('label', {}, 'Who runs Setup', h('select', {name: 'run_by'}, h('option', {value: 'self', text: 'The firm, guided'}), h('option', {value: 'service', text: 'Jobcerta setup service (paid)'})))),
    h('h3', {text: 'Apps on the plan'}),
    h('div', {class: 'row'}, apps.map(([v, t]) => h('label', {class: 'check'}, h('input', {type: 'checkbox', name: 'apps', value: v, checked: true, disabled: v === 'hr'}), t))),
    h('label', {class: 'check'}, h('input', {type: 'checkbox', name: 'cis_registered'}), 'Registered for CIS as a contractor'),
    h('p', {}, h('button', {class: 'primary', type: 'submit', text: 'Create firm'})));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    const body = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'apps'));
    body.apps = ['hr', ...fd.getAll('apps')];
    body.cis_registered = fd.has('cis_registered');
    busy(form.querySelector('button[type=submit]'), async () => {
      const firm = await api('POST', '/api/firms', body);
      history.pushState({}, '', `/?firm=${firm.id}`);
      route();
    });
  });
  return form;
}

// ------------------------------------------------------------------ one firm

const STEPS = [
  ['firm', 'Firm and apps'], ['people', 'People'], ['quoting', 'Rates and kits'], ['ready', 'Readiness and go-live'],
];

async function openFirm(id, step) {
  $('firms').hidden = true;
  $('firm').hidden = false;
  $('back').hidden = !state.me.service;
  try { state.firm = await api('GET', `/api/firms/${id}`); } catch (e) { banner(e.message); return; }
  if (step) state.step = step;
  const f = state.firm;
  $('firm-name').textContent = f.name;
  $('firm-meta').textContent = `${f.status === 'live' ? `Live since ${new Date(f.went_live_at).toLocaleDateString('en-GB')}` : 'Setting up'} · ${f.run_by === 'service' ? 'Run by the Jobcerta setup service' : 'Run by the firm'} · Firm id ${f.id}`;
  const done = {
    firm: f.registrations.length && f.registrations.every((r) => r.registered_at),
    people: f.counts.some((c) => c.kind === 'person' && c.outcome === 'committed'),
    quoting: f.counts.some((c) => c.kind === 'kit' && c.outcome === 'committed') || f.counts.some((c) => c.kind === 'rate' && c.outcome === 'committed'),
    ready: f.status === 'live',
  };
  $('steps').replaceChildren(...STEPS.filter(([k]) => k !== 'quoting' || f.apps.includes('quoting')).map(([k, label], i) =>
    h('button', {class: `${state.step === k ? 'on' : ''} ${done[k] ? 'done' : ''}`, onclick: () => openFirm(f.id, k)}, h('span', {class: 'n', text: done[k] ? '✓' : i + 1}), label)));
  const view = {firm: firmStep, people: peopleStep, quoting: quotingStep, ready: readyStep}[state.step];
  $('step').replaceChildren(h('p', {class: 'muted', text: 'Loading…'}));
  try { $('step').replaceChildren(...[await view(f)].flat()); } catch (e) { banner(e.message); }
}

const reload = (step) => openFirm(state.firm.id, step);

function firmStep(f) {
  const names = {hr: 'HR', timesheet: 'Mi Timesheet', scheduling: 'Scheduling', quoting: 'Quoting', finance: 'Finance Control Centre', mis: 'MIS', signin: 'Sign-in'};
  const failed = f.registrations.some((r) => !r.registered_at);
  const retry = h('button', {class: 'secondary', text: 'Try again', onclick: (ev) => busy(ev.target, async () => { await api('POST', `/api/firms/${f.id}/register`); reload('firm'); })});
  return h('div', {class: 'card'},
    h('h2', {text: 'Firm and apps'}),
    h('p', {class: 'muted', text: 'The firm has one id across every Jobcerta app. Each app on the plan has been told about it, and the owner has a sign-in.'}),
    h('table', {}, h('tr', {}, h('th', {text: 'App'}), h('th', {text: 'Status'}), h('th', {text: ''})),
      f.registrations.map((r) => h('tr', {}, h('td', {text: names[r.app] ?? r.app}), h('td', {}, badge(r.registered_at ? 'present' : 'missing')),
        h('td', {class: 'small', text: r.registered_at ? `Registered ${new Date(r.registered_at).toLocaleString('en-GB')}` : r.error})))),
    failed ? h('p', {}, retry) : null,
    h('h3', {text: 'Next'}),
    h('p', {}, 'Load your people first: every other app takes its people from HR. ', h('button', {class: 'link', text: 'Go to People', onclick: () => reload('people')})));
}

// ------------------------------------------------------------------ people

async function peopleStep(f) {
  const review = await api('GET', `/api/firms/${f.id}/people`);
  const files = f.batches.people?.files ?? [];
  const cards = [];

  const sourceSel = h('select', {}, state.sources.map((s) => h('option', {value: s.key, text: s.label})));
  const fileIn = h('input', {type: 'file', accept: '.xlsx,.csv'});
  const upload = h('button', {class: 'primary', text: 'Upload', onclick: (ev) => busy(ev.target, async () => {
    const file = fileIn.files[0];
    if (!file) throw new Error('Choose a file first.');
    const r = await api('POST', `/api/firms/${f.id}/people/files?source=${sourceSel.value}`, file, {'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name)});
    banner(`${r.file.rows} rows read from ${file.name}.${r.file.dropped.length ? ` ${r.file.dropped.length} bank column${r.file.dropped.length === 1 ? '' : 's'} ignored and not stored: Xero Payroll already holds bank details.` : ''}`, true);
    reload('people');
  })});
  cards.push(h('div', {class: 'card'},
    h('h2', {text: 'People'}),
    h('p', {class: 'muted', text: 'Upload Xero Payroll\'s employee export, Xero contacts for CIS subcontractors, and the Jobcerta people template (or your own people list) for what Xero does not hold. The same person in several files becomes one record, matched on NI number, then work email, then name and date of birth.'}),
    h('p', {}, h('a', {class: 'secondary', href: '/api/templates/people.xlsx', text: 'Download the people template'})),
    h('div', {class: 'drop row'}, h('label', {}, 'What is this file?', sourceSel), h('label', {}, 'File (.xlsx or .csv)', fileIn), upload),
    files.length ? h('div', {}, h('h3', {text: 'Files loaded'}), ...files.map((file) => fileCard(f, file))) : null));

  if (review.people.length) cards.push(peopleReview(f, review));
  return cards;
}

function fileCard(f, file) {
  const remove = h('button', {class: 'link', text: 'Remove', onclick: (ev) => busy(ev.target, async () => {
    await api('DELETE', `/api/firms/${f.id}/people/files?name=${encodeURIComponent(file.name)}&source=${encodeURIComponent(file.source)}`);
    reload('people');
  })});
  const options = [h('option', {value: '', text: 'Not imported'}), ...state.fields.map((x) => h('option', {value: x.key, text: x.label}))];
  const mapping = h('details', {}, h('summary', {text: `Columns (${Object.values(file.mapping).filter(Boolean).length} used${file.unmapped.length ? `, ${file.unmapped.length} not recognised` : ''})`}),
    h('table', {class: 'small'}, Object.entries(file.mapping).map(([col, key]) => {
      const sel = h('select', {}, options.map((o) => o.cloneNode(true)));
      sel.value = key ?? '';
      sel.addEventListener('change', () => busy(sel, async () => {
        await api('POST', `/api/firms/${f.id}/people/mapping`, {layout: file.layout, mapping: {[col]: sel.value || null}});
        reload('people');
      }));
      return h('tr', {}, h('td', {text: col}), h('td', {}, sel));
    })),
    h('p', {class: 'muted small', text: 'Changes are remembered for the next file laid out the same way.'}));
  return h('div', {class: 'card'},
    h('div', {class: 'row'}, h('b', {text: file.name}), h('span', {class: 'muted small', text: `${file.sourceLabel} · ${file.rows} rows`}), remove),
    file.dropped.length ? h('p', {class: 'small muted', text: `Ignored and not stored: ${file.dropped.join(', ')} (bank details stay in Xero Payroll).`}) : null,
    mapping);
}

function peopleReview(f, review) {
  const labels = {new: 'new', merge: 'already in HR', failed: 'need a fix', commit_failed: 'refused by HR', skipped: 'skipped', committed: 'loaded'};
  const ready = (review.summary.new || 0) + (review.summary.merge || 0) + (review.summary.commit_failed || 0);
  const commit = h('button', {class: 'primary', disabled: !ready, text: `Load ${ready} ${ready === 1 ? 'person' : 'people'} into HR`, onclick: (ev) => busy(ev.target, async () => {
    const r = await api('POST', `/api/firms/${f.id}/people/commit`);
    banner(`${r.results.committed} loaded into HR${r.results.failed ? `, ${r.results.failed} refused (see below)` : ''}. ${r.verify.missing.length ? `${r.verify.missing.length} copies in other apps still missing: see Readiness.` : 'Every copy in the other apps was found.'}`, !r.results.failed);
    reload('people');
  })});
  const filters = ['all', 'failed', 'commit_failed', 'new', 'merge', 'committed', 'skipped'].filter((k) => k === 'all' || review.summary[k]);
  if (!filters.includes(state.filter)) state.filter = 'all';
  const rows = review.people.filter((p) => state.filter === 'all' || p.outcome === state.filter);
  return h('div', {class: 'card'},
    h('h2', {text: 'Check before loading'}),
    tally(review.summary, labels),
    h('p', {class: 'muted small', text: 'Imported staff go straight to Active. Anything a new starter would be asked for becomes a catch-up task in HR instead. People who need a fix are not loaded until fixed or skipped.'}),
    h('div', {class: 'filters'}, filters.map((k) => h('button', {class: state.filter === k ? 'on' : '', text: k === 'all' ? 'Everyone' : labels[k],
      onclick: () => { state.filter = k; reload('people'); }}))),
    h('table', {}, h('tr', {}, h('th', {text: 'Person'}), h('th', {text: 'Status'}), h('th', {text: 'From'}), h('th', {text: 'What to check'})),
      rows.map((p) => personRow(f, p))),
    h('p', {}, commit));
}

function personRow(f, p) {
  const fl = p.data.fields;
  const fix = h('form', {class: 'inline-form'},
    h('select', {name: 'field'}, state.fields.filter((x) => x.key !== 'full_name').map((x) => h('option', {value: x.key, text: x.label, selected: p.problems.find((q) => q.level === 'block')?.field === x.key}))),
    h('input', {name: 'value', type: 'text', placeholder: 'New value'}), h('button', {class: 'secondary', type: 'submit', text: 'Fix'}));
  fix.addEventListener('submit', (ev) => {
    ev.preventDefault();
    busy(fix.querySelector('button'), async () => {
      await api('POST', `/api/firms/${f.id}/people/fix`, {ref: p.ref, field: fix.field.value, value: fix.value.value});
      reload('people');
    });
  });
  const skip = h('form', {class: 'inline-form'}, h('input', {name: 'reason', type: 'text', placeholder: 'Why skip? (for example: left in 2024)'}), h('button', {class: 'secondary', type: 'submit', text: 'Skip'}));
  skip.addEventListener('submit', (ev) => {
    ev.preventDefault();
    busy(skip.querySelector('button'), async () => { await api('POST', `/api/firms/${f.id}/skip`, {kind: 'person', ref: p.ref, reason: skip.reason.value}); reload('people'); });
  });
  const unskip = h('button', {class: 'link', text: 'Take back the skip', onclick: (ev) => busy(ev.target, async () => {
    await api('POST', `/api/firms/${f.id}/skip`, {kind: 'person', ref: p.ref, undo: true}); reload('people');
  })});
  const editable = !['committed'].includes(p.outcome);
  return h('tr', {},
    h('td', {}, h('b', {text: p.label}), h('div', {class: 'muted small', text: [fl.job_title, fl.email].filter(Boolean).join(' · ')})),
    h('td', {}, badge(p.outcome), p.skip_reason ? h('div', {class: 'small muted', text: p.skip_reason}) : null),
    h('td', {class: 'small', text: p.sources.map((s) => `${({xero_payroll: 'Xero Payroll', xero_contacts: 'Xero contacts', template: 'Template', own: 'Own list'})[s.source] ?? s.source} row ${s.rowNumber}`).join(', ')}),
    h('td', {},
      p.commit_error ? h('div', {class: 'small', text: `HR said: ${p.commit_error}`}) : null,
      problemList(p.problems),
      p.data.catchUp?.length ? h('details', {}, h('summary', {text: `${p.data.catchUp.length} catch-up task${p.data.catchUp.length === 1 ? '' : 's'} in HR`}),
        h('ul', {class: 'small'}, p.data.catchUp.map((t) => h('li', {text: t.text})))) : null,
      editable && p.outcome !== 'skipped' ? h('details', {}, h('summary', {text: 'Fix or skip'}), fix, skip) : null,
      p.outcome === 'skipped' ? unskip : null));
}

// ------------------------------------------------------------------ quoting

async function quotingStep(f) {
  const review = await api('GET', `/api/firms/${f.id}/quoting`);
  const fileIn = h('input', {type: 'file', accept: '.xlsx'});
  const examples = h('input', {type: 'checkbox'});
  const upload = h('button', {class: 'primary', text: 'Upload', onclick: (ev) => busy(ev.target, async () => {
    const file = fileIn.files[0];
    if (!file) throw new Error('Choose the filled-in template first.');
    const r = await api('POST', `/api/firms/${f.id}/quoting/file${examples.checked ? '?examples=1' : ''}`, file, {'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name)});
    banner(`${r.rates.length} rates and ${r.kits.length} kits read.${r.examplesSkipped ? ` ${r.examplesSkipped} example rows from the template were skipped.` : ''}`, true);
    reload('quoting');
  })});
  const file = f.batches.quoting?.files?.[0];
  const cards = [h('div', {class: 'card'},
    h('h2', {text: 'Rates and kits'}),
    h('p', {class: 'muted', text: 'Your rates list (labour, plant, transport, travel and consumables) and your bills of materials, loaded into Quoting. Labour is costed by role: list the HR job titles each labour rate covers. Kits never store prices; each line takes the current rate when a quote is priced.'}),
    h('p', {}, h('a', {class: 'secondary', href: '/api/templates/bom.xlsx', text: 'Download the BOM import template'})),
    h('div', {class: 'drop row'}, h('label', {}, 'Filled-in template (.xlsx)', fileIn), h('label', {class: 'check'}, examples, 'Also load the example rows'), upload),
    file ? h('p', {class: 'small muted', text: `Loaded: ${file.name}, ${new Date(file.uploaded_at).toLocaleString('en-GB')}. Uploading again replaces it.`}) : null)];
  if (!review.rates.length && !review.kits.length) return cards;

  const ready = [...review.rates, ...review.kits].filter((r) => ['new', 'merge', 'commit_failed'].includes(r.outcome)).length;
  const commit = h('button', {class: 'primary', disabled: !ready, text: `Load ${ready} into Quoting`, onclick: (ev) => busy(ev.target, async () => {
    const r = await api('POST', `/api/firms/${f.id}/quoting/commit`);
    banner(`${r.results.rates} rates and ${r.results.kits} kits loaded into Quoting${r.results.failed ? `, ${r.results.failed} refused (see below)` : ''}.`, !r.results.failed);
    reload('quoting');
  })});
  const labels = {new: 'new', merge: 'update', failed: 'need a fix', commit_failed: 'refused', skipped: 'skipped', committed: 'loaded'};
  const skipBtn = (r) => (r.outcome === 'committed' ? null : r.outcome === 'skipped'
    ? h('button', {class: 'link', text: 'Take back the skip', onclick: (ev) => busy(ev.target, async () => { await api('POST', `/api/firms/${f.id}/skip`, {kind: r.kind, ref: r.ref, undo: true}); reload('quoting'); })})
    : h('button', {class: 'link', text: 'Skip', onclick: (ev) => busy(ev.target, async () => {
      const reason = prompt('Why skip it?');
      if (!reason) return;
      await api('POST', `/api/firms/${f.id}/skip`, {kind: r.kind, ref: r.ref, reason}); reload('quoting');
    })}));

  cards.push(h('div', {class: 'card'},
    h('h2', {text: 'Kits'}), tally(review.summary.kit, labels),
    h('table', {}, h('tr', {}, h('th', {text: 'Kit'}), h('th', {text: 'Status'}), h('th', {text: 'Priced subtotal'}), h('th', {text: 'What to check'})),
      review.kits.map((k) => h('tr', {},
        h('td', {}, h('b', {text: k.label}), h('div', {class: 'muted small', text: `${k.data.lines.length} lines · ${k.data.questions.length} questions${k.data.jobType ? ` · ${k.data.jobType}` : ''}`})),
        h('td', {}, badge(k.outcome), k.skip_reason ? h('div', {class: 'small muted', text: k.skip_reason}) : null),
        h('td', {class: 'nowrap', text: `£${Number(k.data.subtotal).toLocaleString('en-GB', {minimumFractionDigits: 2})}${k.data.pendingCount ? ` + ${k.data.pendingCount} pending` : ''}`}),
        h('td', {}, k.commit_error ? h('div', {class: 'small', text: `Quoting said: ${k.commit_error}`}) : null, problemList(k.problems), skipBtn(k)))))));
  cards.push(h('div', {class: 'card'},
    h('h2', {text: 'Rates list'}), tally(review.summary.rate, labels),
    h('table', {}, h('tr', {}, h('th', {text: 'Rate'}), h('th', {text: 'Status'}), h('th', {text: 'Cost'}), h('th', {text: 'What to check'})),
      review.rates.map((r) => h('tr', {},
        h('td', {}, h('b', {text: r.data.code}), h('div', {class: 'muted small', text: `${r.data.description ?? ''} · ${r.data.group ?? ''}${r.data.jobTitles?.length ? ` · HR job titles: ${r.data.jobTitles.join(', ')}` : ''}`})),
        h('td', {}, badge(r.outcome)),
        h('td', {class: 'nowrap', text: r.data.rate !== null ? `£${r.data.rate} / ${r.data.unit ?? ''}` : ''}),
        h('td', {}, r.commit_error ? h('div', {class: 'small', text: `Quoting said: ${r.commit_error}`}) : null, problemList(r.problems), skipBtn(r)))))),
    h('p', {}, commit));
  return cards;
}

// ------------------------------------------------------------------ readiness

async function readyStep(f) {
  const rep = await api('GET', `/api/firms/${f.id}/readiness`);
  const icon = (c) => (c.ok ? h('div', {class: 'icon ok', text: '✓'}) : h('div', {class: `icon ${c.level}`, text: c.level === 'block' ? '!' : c.level === 'warn' ? '?' : 'i'}));
  const go = h('button', {class: 'primary', disabled: !rep.canGoLive || f.status === 'live', text: f.status === 'live' ? 'Live' : 'Go live', onclick: (ev) => busy(ev.target, async () => {
    await api('POST', `/api/firms/${f.id}/go-live`);
    banner('Live. Setup keeps its working copies for 30 days, then deletes them.', true);
    reload('ready');
  })});
  return [
    h('div', {class: 'card'},
      h('h2', {text: 'Readiness report'}),
      h('p', {class: 'muted', text: rep.canGoLive ? 'Nothing blocks go-live. Warnings can be cleared later.' : `${rep.blocking} check${rep.blocking === 1 ? '' : 's'} must be cleared before going live.`}),
      rep.checks.map((c) => h('div', {class: 'check-row'}, icon(c), h('div', {},
        h('div', {}, h('b', {text: c.title}), ' ', h('span', {class: 'muted small', text: c.app})),
        c.ok ? h('div', {class: 'small muted', text: c.okText}) : h('ul', {class: 'small problems'}, c.items.map((i) => h('li', {class: c.level, text: i})),
          c.count > c.items.length ? h('li', {text: `and ${c.count - c.items.length} more`}) : null)))),
      h('p', {}, go),
      f.status === 'live' && f.purge_after ? h('p', {class: 'small muted', text: `Staging copies will be deleted on ${new Date(f.purge_after).toLocaleDateString('en-GB')}.`}) : null),
    h('div', {class: 'card'},
      h('h2', {text: 'Copies in each app'}),
      h('p', {class: 'muted small', text: 'Setup reads every app back, so "loaded" means the record is really there.'}),
      h('table', {}, h('tr', {}, h('th', {text: 'App'}), h('th', {text: 'Record'}), h('th', {text: 'Status'}), h('th', {text: 'Count'})),
        rep.verify.copies.map((c) => h('tr', {}, h('td', {text: c.label}), h('td', {text: c.expected.replace('_', ' ')}), h('td', {}, badge(c.status)), h('td', {text: c.n}))))),
  ];
}

start();
