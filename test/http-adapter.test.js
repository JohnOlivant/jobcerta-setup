// The real-app adapter: the paths and bodies it sends, and the sign-in's app names translated both ways.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {httpApps} from '../src/adapters/http.js';

function fake(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, method: init.method, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : undefined});
    const a = answers(url, init) ?? {};
    return {ok: true, status: 200, json: async () => a};
  };
  return {calls, fetchImpl};
}
const env = {SIGNIN_URL: 'https://signin.test/', SIGNIN_SETUP_KEY: 'k'.repeat(40), QUOTING_URL: 'https://q.test', QUOTING_SETUP_KEY: 'q'.repeat(40)};
const FIRM = '00000000-0000-4000-8000-000000000001';

test('sign-in: Mi Timesheet is "timesheets" there, HR is skipped, and read-back comes back in Setup\'s names', async () => {
  const {calls, fetchImpl} = fake((url) => url.endsWith('/setup-accounts')
    ? {accounts: [{email: 'a@x.test', needsPassword: true, apps: {timesheets: 'worker', quoting: 'admin'}}]} : {accountId: '1', created: true});
  const apps = httpApps(env, fetchImpl);
  assert.deepEqual(await apps.signin.provision(FIRM, {email: 'a@x.test', app: 'hr', role: 'admin'}), {skipped: true});
  await apps.signin.provision(FIRM, {email: 'a@x.test', app: 'timesheet', role: 'worker'});
  const back = await apps.signin.readBack(FIRM);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {url: 'https://signin.test/api/service/setup-provision', method: 'POST', auth: `Bearer ${'k'.repeat(40)}`,
    body: {email: 'a@x.test', app: 'timesheets', role: 'worker', tenantId: FIRM}});
  assert.deepEqual([calls[1].method, calls[1].url, calls[1].body], ['POST', 'https://signin.test/api/service/setup-accounts', {tenantId: FIRM}]);
  assert.deepEqual(back, [{email: 'a@x.test', needsPassword: true, apps: {timesheet: 'worker', quoting: 'admin'}}]);
});

test('quoting: firm registration and import paths', async () => {
  const {calls, fetchImpl} = fake(() => ({kits: []}));
  const apps = httpApps(env, fetchImpl);
  await apps.registerFirm('quoting', {id: FIRM, name: 'Fictional Ltd'});
  await apps.quoting.importKits(FIRM, []);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [`PUT https://q.test/api/setup/firm/${FIRM}`, `POST https://q.test/api/setup/kits?firm=${FIRM}`]);
  await assert.rejects(apps.registerFirm('hr', {id: FIRM, name: 'X'}), /not connected/);
});
