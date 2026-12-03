import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { clock } from '../clock.js';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { type AuthUser, actorOf, audit, getVariants, layersInOrder, requireRole } from './common.js';

// ---------- users ----------

export const userInput = z.object({
  username: z.string().trim().min(3).max(40).regex(/^[a-z0-9._-]+$/i, 'letters, numbers, dot, dash or underscore'),
  name: z.string().trim().min(2).max(80),
  role: z.enum(['admin', 'contractor', 'engineer', 'pm']),
  company: z.string().trim().max(80).optional().nullable(),
  password: z.string().min(6).max(100),
  packageIds: z.array(z.number().int()).optional(),
});

export async function listUsers(db: Db, user: AuthUser) {
  requireRole(user, 'admin');
  const { rows } = await db.query(
    `SELECT u.id, u.username, u.name, u.role, u.company, u.active,
            COALESCE(array_agg(pe.package_id) FILTER (WHERE pe.package_id IS NOT NULL), '{}') AS package_ids
     FROM users u LEFT JOIN package_engineers pe ON pe.user_id = u.id
     GROUP BY u.id ORDER BY u.role, u.name`,
  );
  return rows;
}

export async function createUser(db: Db, user: AuthUser, raw: unknown) {
  requireRole(user, 'admin');
  const input = userInput.parse(raw);
  if (input.role === 'contractor' && !input.company) throw badRequest('A contractor needs a company name.');
  const now = clock.now();
  return db.tx(async (q) => {
    const exists = await q.query(`SELECT 1 FROM users WHERE username = $1`, [input.username]);
    if (exists.rows.length) throw conflict('USERNAME_TAKEN', `Username "${input.username}" is already used.`);
    const { rows } = await q.query<{ id: number }>(
      `INSERT INTO users (username, name, role, company, pw_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [input.username, input.name, input.role, input.company || null, await bcrypt.hash(input.password, 10), now],
    );
    const id = rows[0].id;
    for (const pid of input.role === 'engineer' ? input.packageIds ?? [] : []) {
      await q.query(`INSERT INTO package_engineers (package_id, user_id) VALUES ($1,$2)`, [pid, id]);
    }
    await audit(q, actorOf(user), now, 'user', id, 'create', null, {
      username: input.username,
      name: input.name,
      role: input.role,
      company: input.company ?? null,
      packageIds: input.packageIds ?? [],
    });
    return { id };
  });
}

export async function updateUser(db: Db, user: AuthUser, id: number, raw: unknown) {
  requireRole(user, 'admin');
  const input = z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      active: z.boolean().optional(),
      password: z.string().min(6).max(100).optional(),
      packageIds: z.array(z.number().int()).optional(),
    })
    .parse(raw);
  if (id === user.id && input.active === false) throw forbidden('You cannot deactivate yourself.');
  const now = clock.now();
  await db.tx(async (q) => {
    const { rows } = await q.query(`SELECT id, name, active, role FROM users WHERE id = $1 FOR UPDATE`, [id]);
    const before = rows[0];
    if (!before) throw notFound('User not found');
    const oldV: Record<string, unknown> = {};
    const newV: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== before.name) {
      await q.query(`UPDATE users SET name = $1 WHERE id = $2`, [input.name, id]);
      oldV.name = before.name;
      newV.name = input.name;
    }
    if (input.active !== undefined && input.active !== before.active) {
      await q.query(`UPDATE users SET active = $1 WHERE id = $2`, [input.active, id]);
      oldV.active = before.active;
      newV.active = input.active;
    }
    if (input.password) {
      await q.query(`UPDATE users SET pw_hash = $1 WHERE id = $2`, [await bcrypt.hash(input.password, 10), id]);
      newV.password = '(changed)';
    }
    if (input.packageIds && before.role === 'engineer') {
      const cur = await q.query<{ package_id: number }>(`SELECT package_id FROM package_engineers WHERE user_id = $1`, [id]);
      oldV.packageIds = cur.rows.map((r) => r.package_id);
      await q.query(`DELETE FROM package_engineers WHERE user_id = $1`, [id]);
      for (const pid of input.packageIds) await q.query(`INSERT INTO package_engineers VALUES ($1,$2)`, [pid, id]);
      newV.packageIds = input.packageIds;
    }
    if (Object.keys(newV).length) await audit(q, actorOf(user), now, 'user', id, 'update', oldV, newV);
  });
  return { ok: true };
}

// ---------- packages ----------

const packageInput = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/i),
  name: z.string().trim().min(2).max(120),
  startM: z.number().int().min(0).default(0),
  endM: z.number().int().positive().default(20000),
  contractorCompany: z.string().trim().min(2).max(80),
});

export async function listPackages(db: Db) {
  const { rows } = await db.query(
    `SELECT p.*, COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name)) FILTER (WHERE u.id IS NOT NULL), '[]') AS engineers
     FROM packages p LEFT JOIN package_engineers pe ON pe.package_id = p.id LEFT JOIN users u ON u.id = pe.user_id
     GROUP BY p.id ORDER BY p.code`,
  );
  return rows;
}

export async function createPackage(db: Db, user: AuthUser, raw: unknown) {
  requireRole(user, 'admin');
  const input = packageInput.parse(raw);
  if (input.endM <= input.startM) throw badRequest('End chainage must be after start chainage.');
  const now = clock.now();
  return db.tx(async (q) => {
    const exists = await q.query(`SELECT 1 FROM packages WHERE code = $1`, [input.code.toUpperCase()]);
    if (exists.rows.length) throw conflict('CODE_TAKEN', `Package ${input.code} already exists.`);
    const { rows } = await q.query<{ id: number }>(
      `INSERT INTO packages (code, name, start_m, end_m, contractor_company) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [input.code.toUpperCase(), input.name, input.startM, input.endM, input.contractorCompany],
    );
    await audit(q, actorOf(user), now, 'package', rows[0].id, 'create', null, input);
    return { id: rows[0].id };
  });
}

export async function updatePackage(db: Db, user: AuthUser, id: number, raw: unknown) {
  requireRole(user, 'admin');
  const input = packageInput.omit({ code: true }).partial().parse(raw);
  const now = clock.now();
  await db.tx(async (q) => {
    const { rows } = await q.query(`SELECT * FROM packages WHERE id = $1 FOR UPDATE`, [id]);
    const before = rows[0];
    if (!before) throw notFound('Package not found');
    const next = {
      name: input.name ?? before.name,
      start_m: input.startM ?? before.start_m,
      end_m: input.endM ?? before.end_m,
      contractor_company: input.contractorCompany ?? before.contractor_company,
    };
    if (next.end_m <= next.start_m) throw badRequest('End chainage must be after start chainage.');
    const outside = await q.query(`SELECT 1 FROM rfis WHERE package_id = $1 AND (from_m < $2 OR to_m > $3) LIMIT 1`, [
      id,
      next.start_m,
      next.end_m,
    ]);
    if (outside.rows.length) throw conflict('RFIS_OUTSIDE', 'Some RFIs lie outside the new chainage limits.');
    await q.query(`UPDATE packages SET name=$1, start_m=$2, end_m=$3, contractor_company=$4 WHERE id=$5`, [
      next.name,
      next.start_m,
      next.end_m,
      next.contractor_company,
      id,
    ]);
    await audit(
      q,
      actorOf(user),
      now,
      'package',
      id,
      'update',
      { name: before.name, start_m: before.start_m, end_m: before.end_m, contractor_company: before.contractor_company },
      next,
    );
  });
  return { ok: true };
}

// ---------- layers & curing ----------

export async function listLayers(db: Db) {
  const { rows } = await db.query(
    `SELECT l.id, l.code, l.name, l.seq, COALESCE(c.hours, 0) AS curing_hours
     FROM layers l LEFT JOIN curing_times c ON c.layer_id = l.id ORDER BY l.seq`,
  );
  return rows;
}

/** New bottom-to-top order. Refused once RFIs exist, because it would change what "the layer below" means. */
export async function reorderLayers(db: Db, user: AuthUser, layerIds: number[]) {
  requireRole(user, 'admin');
  const now = clock.now();
  await db.tx(async (q) => {
    const layers = await layersInOrder(q);
    const sameSet = layerIds.length === layers.length && layers.every((l) => layerIds.includes(l.id));
    if (!sameSet) throw badRequest('Send every layer id exactly once.');
    const used = await q.query(`SELECT 1 FROM rfis LIMIT 1`);
    if (used.rows.length) {
      throw conflict('LAYERS_IN_USE', 'The layer order cannot change after RFIs have been raised (it would change which layer is "below").');
    }
    for (let i = 0; i < layerIds.length; i++) await q.query(`UPDATE layers SET seq = $1 WHERE id = $2`, [i + 1, layerIds[i]]);
    await audit(q, actorOf(user), now, 'layers', 'order', 'reorder', layers.map((l) => l.code), layerIds.map((id) => layers.find((l) => l.id === id)!.code));
  });
  return listLayers(db);
}

export async function setCuringTimes(db: Db, user: AuthUser, raw: unknown) {
  requireRole(user, 'admin');
  const input = z.array(z.object({ layerId: z.number().int(), hours: z.number().int().min(0).max(24 * 60) })).parse(raw);
  const now = clock.now();
  await db.tx(async (q) => {
    for (const { layerId, hours } of input) {
      const before = await q.query<{ hours: number }>(`SELECT hours FROM curing_times WHERE layer_id = $1`, [layerId]);
      const old = before.rows[0]?.hours ?? 0;
      if (old === hours) continue;
      await q.query(
        `INSERT INTO curing_times (layer_id, hours) VALUES ($1,$2) ON CONFLICT (layer_id) DO UPDATE SET hours = EXCLUDED.hours`,
        [layerId, hours],
      );
      await audit(q, actorOf(user), now, 'curing_time', layerId, 'update', { hours: old }, { hours });
    }
  });
  return listLayers(db);
}

// ---------- settings (variants) & test clock ----------

export async function getSettings(db: Db) {
  const { rows } = await db.query<{ key: string; value: string }>(`SELECT key, value FROM settings`);
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    variants: await getVariants(db),
    minLengthM: Number(map.min_length_m ?? 100),
    clock: { now: clock.now(), offsetMs: clock.offsetMs(), testClockAllowed: config.allowTestClock },
  };
}

export async function updateSettings(db: Db, user: AuthUser, raw: unknown) {
  requireRole(user, 'admin');
  const input = z
    .object({ variants: z.array(z.enum(['A', 'B', 'D'])).optional(), minLengthM: z.number().int().min(1).max(5000).optional() })
    .parse(raw);
  const now = clock.now();
  const before = await getSettings(db);
  await db.tx(async (q) => {
    if (input.variants) {
      const v = [...new Set(input.variants)].sort().join(',');
      await q.query(`INSERT INTO settings VALUES ('variants', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [v]);
      await audit(q, actorOf(user), now, 'settings', 'variants', 'update', before.variants, v.split(',').filter(Boolean));
    }
    if (input.minLengthM) {
      await q.query(`INSERT INTO settings VALUES ('min_length_m', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [
        String(input.minLengthM),
      ]);
      await audit(q, actorOf(user), now, 'settings', 'min_length_m', 'update', before.minLengthM, input.minLengthM);
    }
  });
  return getSettings(db);
}

export async function setClock(db: Db, user: AuthUser, raw: unknown) {
  requireRole(user, 'admin');
  if (!config.allowTestClock) throw forbidden('The test clock is switched off on this server (ALLOW_TEST_CLOCK=false).');
  const input = z.object({ now: z.string().optional(), reset: z.boolean().optional(), advanceHours: z.number().optional() }).parse(raw);
  const before = clock.now();
  if (input.reset) clock.reset();
  else if (input.advanceHours) clock.set(new Date(before.getTime() + input.advanceHours * 3600_000));
  else if (input.now) {
    const d = new Date(input.now);
    if (Number.isNaN(d.getTime())) throw badRequest('Invalid date');
    clock.set(d);
  }
  await audit(db, actorOf(user), new Date(), 'clock', 'server', 'set', before.toISOString(), clock.now().toISOString());
  return getSettings(db);
}

export async function listAudit(db: Db, user: AuthUser, filter: { entity?: string; entityId?: string; limit?: number }) {
  requireRole(user, 'admin', 'pm');
  const params: unknown[] = [];
  const where: string[] = [];
  if (filter.entity) {
    params.push(filter.entity);
    where.push(`entity = $${params.length}`);
  }
  if (filter.entityId) {
    params.push(filter.entityId);
    where.push(`entity_id = $${params.length}`);
  }
  params.push(Math.min(filter.limit ?? 300, 1000));
  const { rows } = await db.query(
    `SELECT * FROM audit_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  return rows;
}
