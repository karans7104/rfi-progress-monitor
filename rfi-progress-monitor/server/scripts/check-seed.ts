/** Loads the sample data into an in-memory database and prints a summary (sanity check). */
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { seedIfEmpty } from '../src/db/seed.js';
import { getProgress, getStuck, getDashboard } from '../src/services/progressService.js';

const db = await createDb();
await migrate(db);
await seedIfEmpty(db);
const pm = (await db.query(`SELECT * FROM users WHERE username = 'pm'`)).rows[0];
for (const p of (await db.query(`SELECT id, code FROM packages ORDER BY code`)).rows) {
  const prog = await getProgress(db, pm, p.id);
  console.log(p.code, prog.layers.map((l) => `${l.code}=${l.kmDone}`).join(' '));
  const dash = await getDashboard(db, pm, p.id);
  console.log('  behind:', dash.layers.map((l) => `${l.code}:${l.daysBehind}d plan ${l.plannedToDate}`).join(' '));
}
const s = await getStuck(db, pm);
console.log('stuck:', s.stuck.map((x) => `${x.packageCode} ${x.layer} ${x.label} ${x.daysSinceApproval}d`).join(' | '));
console.log('waiting:', s.waiting.map((x) => `${x.rfiNumber} ${x.hoursWaiting}h`).join(' | '));
console.log('rfis:', (await db.query(`SELECT status, COUNT(*)::int n FROM rfis GROUP BY status ORDER BY status`)).rows);
console.log('audit rows:', (await db.query(`SELECT COUNT(*)::int n FROM audit_log`)).rows[0].n);
await db.close();
