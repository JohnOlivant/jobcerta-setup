// Starts Jobcerta Setup. See README.md for the settings.
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import pg from 'pg';
import {createApp, makeAuth} from './app.js';
import {httpApps} from './adapters/http.js';
import {memoryApps} from './adapters/memory.js';

const require = createRequire(import.meta.url);
const {createSignInClient} = require('./signin-client.cjs');
const env = process.env;

if (!env.DATABASE_URL) { console.error('Set DATABASE_URL (Setup\'s own database role, setup_app).'); process.exit(1); }
const devUser = env.SETUP_DEV_USER && env.NODE_ENV !== 'production' ? env.SETUP_DEV_USER : null;
if (env.SETUP_DEV_USER && !devUser) { console.error('SETUP_DEV_USER is refused when NODE_ENV=production.'); process.exit(1); }

const db = new pg.Pool({connectionString: env.DATABASE_URL, max: 10});
const apps = env.SETUP_APPS === 'memory' ? memoryApps() : httpApps(env);
if (apps.name === 'memory' && env.NODE_ENV === 'production') { console.error('SETUP_APPS=memory is for trying Setup out, not production.'); process.exit(1); }
const signin = env.SIGNIN_URL && env.SIGNIN_KEY ? createSignInClient({signinUrl: env.SIGNIN_URL, appId: 'setup', serviceKey: env.SIGNIN_KEY}) : null;
if (!signin && !devUser) { console.error('Set SIGNIN_URL and SIGNIN_KEY (or SETUP_DEV_USER for local testing).'); process.exit(1); }

const auth = makeAuth({signin, serviceTenant: env.SETUP_SERVICE_TENANT, devUser});
const port = Number(env.PORT || 3040);
createServer(createApp({db, apps, auth, signin})).listen(port, env.HOST || '127.0.0.1', () => {
  console.log(`Jobcerta Setup on http://${env.HOST || '127.0.0.1'}:${port} (apps: ${apps.name}${devUser ? `, signed in as ${devUser}` : ''})`);
});
