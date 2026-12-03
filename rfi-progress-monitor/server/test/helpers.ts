import { createDb, type Db } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import type { AuthUser } from '../src/services/common.js';

export interface TestEnv {
  db: Db;
  users: Record<string, AuthUser>;
  pkg: Record<string, number>;
  layer: Record<string, number>;
}

/** Fresh in-memory Postgres (PGlite) with layers, users and packages but no RFIs. */
export async function makeEnv(variants: string[] = []): Promise<TestEnv> {
  const db = await createDb();
  await migrate(db);
  await seed(db, { history: false, variants });
  const users: Record<string, AuthUser> = {};
  for (const u of (await db.query(`SELECT * FROM users`)).rows) {
    users[u.username] = { id: u.id, username: u.username, name: u.name, role: u.role, company: u.company };
  }
  const pkg = Object.fromEntries((await db.query(`SELECT id, code FROM packages`)).rows.map((r: any) => [r.code, r.id]));
  const layer = Object.fromEntries((await db.query(`SELECT id, code FROM layers`)).rows.map((r: any) => [r.code, r.id]));
  return { db, users, pkg, layer };
}

let counter = 0;
/** Puts an already-approved stretch straight into the database (test set-up only). */
export async function insertApproved(
  env: TestEnv,
  pkgCode: string,
  layerCode: string,
  from: number,
  to: number,
  decidedAt = new Date(Date.now() - 40 * 24 * 3600_000),
): Promise<number> {
  counter += 1;
  const { rows } = await env.db.query<{ id: number }>(
    `INSERT INTO rfis (rfi_number, revision, package_id, layer_id, from_m, to_m, requested_from_m, requested_to_m,
                       status, created_by, submitted_at, decided_at, decided_by, created_at, updated_at)
     VALUES ($1, 0, $2, $3, $4, $5, $4, $5, 'APPROVED', $6, $7, $7, $8, $7, $7) RETURNING id`,
    [`${pkgCode}/${layerCode}/T${counter}`, env.pkg[pkgCode], env.layer[layerCode], from, to, env.users.apex.id, decidedAt, env.users.eng1.id],
  );
  return rows[0].id;
}
