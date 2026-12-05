// Deletes staging copies 30 days after go-live. Run daily (deploy/setup-purge.timer).
import pg from 'pg';
import {purgeStaging} from './setup.js';

const db = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 1});
const n = await purgeStaging(db);
console.log(`Staging data deleted for ${n} firm${n === 1 ? '' : 's'}.`);
await db.end();
