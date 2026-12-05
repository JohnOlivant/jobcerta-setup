// Stand-in apps held in memory, behaving as docs/APP-CONTRACTS.md says the real ones do: HR makes a
// timesheet worker for every active person (its existing link) and the sign-in provisions logins.
// Used by the tests and by demo mode (SETUP_APPS=memory), so Setup can be tried end to end without
// the other apps running.
import {randomUUID} from 'node:crypto';

export function memoryApps({failOn = {}} = {}) {
  const firms = new Map();          // firmId -> {apps:Set}
  const people = new Map();         // firmId -> Map(person_id -> person)
  const workers = new Map();        // firmId -> Map(person_id -> worker)
  const accounts = new Map();       // firmId -> Map(email -> {apps:{app:role}})
  const lists = new Map();          // firmId -> {rates: {id, items: Map(code -> item)}, suppliers: [...]}
  const kits = new Map();           // firmId -> Map(setup_ref -> kit)
  const of = (m, firmId, make) => { if (!m.has(firmId)) m.set(firmId, make()); return m.get(firmId); };
  const need = (firmId, app) => { if (!firms.get(firmId)?.apps.has(app)) { const e = new Error(`${app}: firm ${firmId} is not registered.`); e.status = 404; throw e; } };

  return {
    name: 'memory',
    _state: {firms, people, workers, accounts, lists, kits},

    async registerFirm(app, firm) {
      if (failOn.register === app) throw new Error(`${app} refused the firm.`);
      of(firms, firm.id, () => ({apps: new Set(), name: firm.name})).apps.add(app);
      return {ok: true};
    },

    hr: {
      async existingPeople(firmId) {
        need(firmId, 'hr');
        return [...of(people, firmId, () => new Map()).values()].map((p) => ({person_id: p.person_id, email: p.person.email,
          first_name: p.person.first_name, last_name: p.person.last_name}));
      },
      async importPerson(firmId, payload) {
        need(firmId, 'hr');
        if (failOn.person && payload.person.last_name === failOn.person) { const e = new Error('HR refused: the line manager is not a timesheet supervisor.'); e.status = 422; throw e; }
        const all = of(people, firmId, () => new Map());
        let existing = [...all.values()].find((p) => p.setup_ref === payload.setup_ref)
          || (payload.person_id && all.get(payload.person_id))
          || (payload.person.ni_number && [...all.values()].find((p) => p.person.ni_number === payload.person.ni_number))
          || (payload.person.email && [...all.values()].find((p) => p.person.email === payload.person.email));
        if (payload.position.manager_person_id && !all.has(payload.position.manager_person_id)) {
          const e = new Error('HR refused: the line manager is not in HR.'); e.status = 422; throw e;
        }
        const person_id = existing?.person_id ?? randomUUID();
        all.set(person_id, {...payload, person_id});
        // HR's own link: an active person gets a timesheet worker (integration.upsert_worker_v1).
        if (payload.status === 'active' && !failOn.timesheetFor?.includes(payload.person.last_name)) {
          of(workers, firmId, () => new Map()).set(person_id, {worker_id: `W-${person_id.slice(0, 8)}`, person_id,
            job_title: payload.position.job_title, supervisor_person_id: payload.position.manager_person_id});
        }
        return {person_id, created: !existing, catch_up_tasks: payload.catch_up.length};
      },
      async readBack(firmId) {
        need(firmId, 'hr');
        return {
          people: [...of(people, firmId, () => new Map()).values()].map((p) => ({person_id: p.person_id, status: p.status,
            email: p.person.email, first_name: p.person.first_name, last_name: p.person.last_name, job_title: p.position.job_title,
            engagement_type: p.employment.engagement_type, has_leave_balance: !!p.leave,
            timesheet_worker_id: workers.get(firmId)?.get(p.person_id)?.worker_id ?? null})),
        };
      },
    },

    signin: {
      async provision(firmId, {email, displayName, app, role, active = true, temporaryPassword}) {
        if (failOn.signin === email) throw new Error('Sign-in refused the account.');
        // As the real sign-in: HR is not one of its apps.
        if (app === 'hr') return {skipped: true};
        const accts = of(accounts, firmId, () => new Map());
        const a = accts.get(email) ?? {displayName, apps: {}, needsPassword: typeof temporaryPassword !== 'string'};
        if (active) a.apps[app] = role; else delete a.apps[app];
        const created = !accts.has(email);
        accts.set(email, a);
        return {accountId: `acct-${email}`, created, needsPassword: a.needsPassword};
      },
      async readBack(firmId) {
        return [...of(accounts, firmId, () => new Map()).entries()].map(([email, a]) => ({email, displayName: a.displayName, needsPassword: a.needsPassword, apps: a.apps}));
      },
    },

    quoting: {
      async knownPriceItems(firmId) {
        need(firmId, 'quoting');
        const l = of(lists, firmId, () => ({rates: null, suppliers: []}));
        const out = {};
        for (const s of l.suppliers) for (const it of s.items) out[it.code.toLowerCase()] = it;
        return out;
      },
      async importRates(firmId, {list, items}) {
        need(firmId, 'quoting');
        const l = of(lists, firmId, () => ({rates: null, suppliers: []}));
        l.rates ??= {id: randomUUID(), name: list.name, items: new Map()};
        for (const it of items) {
          const cur = l.rates.items.get(it.code.toLowerCase());
          l.rates.items.set(it.code.toLowerCase(), {...it, id: cur?.id ?? randomUUID()});
        }
        return {list_id: l.rates.id, items: [...l.rates.items.values()].map((it) => ({code: it.code, id: it.id}))};
      },
      async importKits(firmId, list) {
        need(firmId, 'quoting');
        const all = of(kits, firmId, () => new Map());
        const ids = new Set([...(lists.get(firmId)?.rates?.items.values() ?? [])].map((i) => i.id));
        for (const s of lists.get(firmId)?.suppliers ?? []) for (const it of s.items) ids.add(it.id);
        return list.map((kit) => {
          const bad = kit.definition.lines.find((l) => l.priceItemId && !ids.has(l.priceItemId));
          if (bad) return {setup_ref: kit.setup_ref, error: `Line ${bad.description} names a price item Quoting does not have.`};
          const cur = all.get(kit.setup_ref);
          if (cur && cur.status !== 'draft') return {setup_ref: kit.setup_ref, error: `Kit ${kit.name} is already in use in Quoting, so Setup will not change it.`};
          const id = cur?.id ?? randomUUID();
          all.set(kit.setup_ref, {...kit, id, status: 'draft'});
          return {setup_ref: kit.setup_ref, id};
        });
      },
      async readBack(firmId) {
        need(firmId, 'quoting');
        const l = lists.get(firmId);
        return {
          items: [...(l?.rates?.items.values() ?? [])].map((it) => ({id: it.id, code: it.code, line_type: it.line_type, rate: it.rate,
            rate_confirmed: it.rate_confirmed, valid_to: it.valid_to, hr_job_titles: it.raw?.hr_job_titles ?? []})),
          kits: [...(kits.get(firmId)?.values() ?? [])].map((k) => ({id: k.id, name: k.name, status: k.status,
            lines: k.definition.lines.map((x) => ({priceItemId: x.priceItemId ?? null}))})),
        };
      },
    },

    /** Test helper: a supplier price list already in Quoting. */
    _addSupplierList(firmId, name, items) {
      const l = of(lists, firmId, () => ({rates: null, suppliers: []}));
      l.suppliers.push({name, items: items.map((it) => ({...it, id: it.id ?? randomUUID()}))});
    },
  };
}
