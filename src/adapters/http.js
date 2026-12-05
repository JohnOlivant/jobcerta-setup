// The real apps, reached through the import APIs in docs/APP-CONTRACTS.md. Every call carries the
// app's service key for Setup and the firm id. Writes go through each app's own code, so its rules,
// audit trail and links to other apps (HR to the timesheet, Quoting to Scheduling) run exactly as
// they do when someone uses the app.

function client(app, baseUrl, serviceKey, fetchImpl = globalThis.fetch) {
  if (!baseUrl || !serviceKey) return null;
  const base = baseUrl.replace(/\/+$/, '');
  return async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}`},
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      const err = new Error(`${app} could not be reached (${e.name === 'TimeoutError' ? 'no answer in 30 seconds' : e.message}).`);
      err.status = 502;
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `${app} answered ${res.status}.`);
      err.status = res.status >= 500 ? 502 : res.status;
      throw err;
    }
    return data;
  };
}

const missing = (app) => async () => { const e = new Error(`${app} is not connected to Setup (set its URL and service key).`); e.status = 503; throw e; };
// The sign-in service's own app ids. HR has no entry: HR people sign in to Mi Timesheet, and HR's office users are added in HR.
const SIGNIN_APP = {timesheet: 'timesheets', quoting: 'quoting', scheduling: 'scheduling', finance: 'finance', mis: 'mis'};
const FROM_SIGNIN = Object.fromEntries(Object.entries(SIGNIN_APP).map(([ours, theirs]) => [theirs, ours]));
const q = (firmId) => `firm=${encodeURIComponent(firmId)}`;

/**
 * Env: HR_URL / HR_SETUP_KEY, QUOTING_URL / QUOTING_SETUP_KEY, SIGNIN_URL / SIGNIN_SETUP_KEY, and for
 * firm registration only TIMESHEET_URL, SCHEDULING_URL, FINANCE_URL, MIS_URL with their _SETUP_KEY.
 */
export function httpApps(env = process.env, fetchImpl) {
  const apps = {};
  for (const app of ['hr', 'quoting', 'signin', 'timesheet', 'scheduling', 'finance', 'mis']) {
    const up = app.toUpperCase();
    apps[app] = client(app, env[`${up}_URL`], env[`${up}_SETUP_KEY`], fetchImpl);
  }
  const call = (app) => apps[app] ?? missing(app);

  return {
    name: 'http',
    async registerFirm(app, firm) {
      return call(app)('PUT', `/api/setup/firm/${encodeURIComponent(firm.id)}`, {
        name: firm.name, legal_name: firm.legal_name, vat_number: firm.vat_number, cis_registered: firm.cis_registered,
        year_start_month: firm.year_start_month, pay_frequency: firm.pay_frequency, owner_email: firm.owner_email,
      });
    },
    hr: {
      existingPeople: async (firmId) => (await call('hr')('GET', `/api/setup/people?${q(firmId)}`)).people,
      importPerson: (firmId, payload) => call('hr')('POST', `/api/setup/people?${q(firmId)}`, payload),
      readBack: (firmId) => call('hr')('GET', `/api/setup/readback?${q(firmId)}`),
    },
    signin: {
      async provision(firmId, body) {
        if (!SIGNIN_APP[body.app]) return {skipped: true};
        return call('signin')('POST', '/api/service/setup-provision', {...body, app: SIGNIN_APP[body.app], tenantId: firmId});
      },
      async readBack(firmId) {
        const {accounts} = await call('signin')('POST', '/api/service/setup-accounts', {tenantId: firmId});
        return accounts.map((a) => ({...a, apps: Object.fromEntries(Object.entries(a.apps).map(([app, role]) => [FROM_SIGNIN[app] ?? app, role]))}));
      },
    },
    quoting: {
      knownPriceItems: async (firmId) => (await call('quoting')('GET', `/api/setup/price-items?${q(firmId)}`)).items,
      importRates: (firmId, body) => call('quoting')('POST', `/api/setup/rates?${q(firmId)}`, body),
      importKits: async (firmId, kits) => (await call('quoting')('POST', `/api/setup/kits?${q(firmId)}`, {kits})).kits,
      readBack: (firmId) => call('quoting')('GET', `/api/setup/readback?${q(firmId)}`),
    },
  };
}
