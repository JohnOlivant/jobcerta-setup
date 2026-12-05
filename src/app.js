// HTTP API and static screens. node:http only.
import {readFile} from 'node:fs/promises';
import {join, extname, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as setup from './setup.js';
import {FIELDS} from './people/fields.js';
import {SOURCES} from './people/stage.js';
import {peopleTemplate} from './people/template.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const MAX_UPLOAD = 20 * 1024 * 1024;
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml'};

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function send(res, status, body, headers = {}) {
  const json = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(json ? JSON.stringify(body) : body);
}

async function body(req, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new setup.SetupError(413, limit === MAX_UPLOAD ? 'The file is larger than 20 MB.' : 'Request too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const json = async (req) => {
  const b = await body(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw new setup.SetupError(400, 'Request body is not JSON.'); }
};

/**
 * Who is asking. Jobcerta staff (anyone with Setup access at SETUP_SERVICE_TENANT) can create and open
 * every firm, as the paid setup service. A customer's own people open only their firm (the sign-in
 * tenant id is the firm id). In development SETUP_DEV_USER signs everyone in as Jobcerta staff.
 */
export function makeAuth({signin, serviceTenant, devUser}) {
  return async function auth(req) {
    if (devUser) return {email: devUser, label: devUser, service: true, firms: null, csrf: null};
    if (!signin) return null;
    const s = await signin.authenticate(req);
    if (!s) return null;
    const service = s.access.some((a) => a.tenantId === serviceTenant);
    return {email: s.email, label: s.displayName || s.email, service, firms: service ? null : s.access.map((a) => a.tenantId), csrf: s.csrfToken};
  };
}

export function createApp({db, apps, auth, signin}) {
  return async function handler(req, res) {
    const url = new URL(req.url, 'http://setup.local');
    const path = url.pathname;
    try {
      if (!path.startsWith('/api/')) return await serveStatic(res, path);
      if (path === '/api/health') return send(res, 200, {ok: true, apps: apps.name});

      const user = await auth(req);
      if (!user) return send(res, 401, {error: 'Sign in to use Jobcerta Setup.', signIn: signin ? signin.signInUrl(`${url.origin}/`) : null});
      if (req.method !== 'GET' && user.csrf && req.headers['x-csrf-token'] !== user.csrf) return send(res, 403, {error: 'Your session has changed. Reload the page.'});
      const actor = user.email;
      const m = (re) => path.match(re);

      if (path === '/api/me' && req.method === 'GET') return send(res, 200, {email: user.email, label: user.label, service: user.service, firms: user.firms, csrf: user.csrf});
      if (path === '/api/fields' && req.method === 'GET') {
        return send(res, 200, {fields: FIELDS.filter((f) => !f.hidden || f.key === 'full_name').map((f) => ({key: f.key, label: f.label})),
          sources: Object.entries(SOURCES).map(([key, s]) => ({key, label: s.label}))});
      }
      if (path === '/api/templates/people.xlsx' && req.method === 'GET') {
        return send(res, 200, await peopleTemplate(), {'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="jobcerta-people-template.xlsx"'});
      }
      if (path === '/api/templates/bom.xlsx' && req.method === 'GET') {
        return send(res, 200, await readFile(join(ROOT, 'templates', 'jobcerta-bom-import-template.xlsx')),
          {'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="jobcerta-bom-import-template.xlsx"'});
      }
      if (path === '/api/firms') {
        if (!user.service) return send(res, 403, {error: 'Only the Jobcerta setup team can list or create firms.'});
        if (req.method === 'GET') return send(res, 200, {firms: await setup.listFirms(db)});
        if (req.method === 'POST') return send(res, 201, await setup.createFirm(db, apps, actor, await json(req)));
      }

      const fm = m(/^\/api\/firms\/([0-9a-f-]{36})(\/.*)?$/i);
      if (fm) {
        const [, firmId, rest = ''] = fm;
        if (!user.service && !user.firms.includes(firmId)) return send(res, 404, {error: 'No such firm.'});
        const r = `${req.method} ${rest}`;
        switch (r) {
          case 'GET ': return send(res, 200, await setup.getFirm(db, firmId));
          case 'POST /register': await setup.registerApps(db, apps, actor, firmId); return send(res, 200, await setup.getFirm(db, firmId));
          case 'GET /people': return send(res, 200, await setup.reviewPeople(db, firmId));
          case 'POST /people/files': {
            const buf = await body(req, MAX_UPLOAD);
            return send(res, 200, await setup.uploadPeople(db, apps, actor, firmId, {buffer: buf, source: url.searchParams.get('source'),
              fileName: decodeURIComponent(req.headers['x-file-name'] || 'upload')}));
          }
          case 'DELETE /people/files':
            return send(res, 200, await setup.removePeopleFile(db, apps, actor, firmId, {name: url.searchParams.get('name'), source: url.searchParams.get('source')}));
          case 'POST /people/mapping': return send(res, 200, await setup.setPeopleMapping(db, apps, actor, firmId, await json(req)));
          case 'POST /people/fix': return send(res, 200, await setup.fixPerson(db, apps, actor, firmId, await json(req)));
          case 'POST /people/recheck': return send(res, 200, await setup.restagePeople(db, apps, firmId));
          case 'POST /people/commit': return send(res, 200, await setup.commitPeople(db, apps, actor, firmId));
          case 'GET /quoting': return send(res, 200, await setup.reviewQuoting(db, firmId));
          case 'POST /quoting/file': {
            const buf = await body(req, MAX_UPLOAD);
            return send(res, 200, await setup.uploadBom(db, apps, actor, firmId, {buffer: buf, includeExamples: url.searchParams.get('examples') === '1',
              fileName: decodeURIComponent(req.headers['x-file-name'] || 'upload')}));
          }
          case 'POST /quoting/recheck': return send(res, 200, await setup.restageQuoting(db, apps, firmId));
          case 'POST /quoting/commit': return send(res, 200, await setup.commitQuoting(db, apps, actor, firmId));
          case 'POST /skip': return send(res, 200, await setup.skipRecord(db, apps, actor, firmId, await json(req)));
          case 'GET /verify': return send(res, 200, await setup.verifyFirm(db, apps, firmId));
          case 'GET /readiness': return send(res, 200, await setup.readiness(db, apps, firmId));
          case 'POST /go-live': return send(res, 200, await setup.goLive(db, apps, actor, firmId));
          default: break;
        }
      }
      return send(res, 404, {error: 'Not found.'});
    } catch (e) {
      if (e instanceof setup.SetupError) return send(res, e.status, {error: e.message});
      console.error(e);
      return send(res, 500, {error: 'Something went wrong in Setup. Check the review screen to see what was loaded, then try again; tell Jobcerta if it keeps happening.'});
    }
  };
}

async function serveStatic(res, path) {
  const file = path === '/' ? 'index.html' : normalize(path).replace(/^([/\\])+/, '');
  if (file.includes('..') || !TYPES[extname(file)]) return send(res, 404, 'Not found');
  try {
    const data = await readFile(join(PUBLIC, file));
    return send(res, 200, data, {'Content-Type': TYPES[extname(file)], 'Cache-Control': 'no-cache'});
  } catch {
    return send(res, 404, 'Not found');
  }
}
