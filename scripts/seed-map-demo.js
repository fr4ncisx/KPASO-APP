import { Pool } from 'pg';
import { seedMapDemo } from '../apps/api/src/database/seed-map-demo.ts';

if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.PGHOST ?? '') || process.env.PGDATABASE !== 'kpaso') {
  throw new Error('The demonstration seed requires the local KPASO database');
}
const pool = new Pool({ connectionTimeoutMillis: 5000 });
try {
  console.log(JSON.stringify(await seedMapDemo(pool), null, 2));
} finally {
  await pool.end();
}
