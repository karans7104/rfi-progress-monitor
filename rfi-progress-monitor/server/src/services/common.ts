import type { Q } from '../db/index.js';
import type { Role, Variant } from '../domain/stateMachine.js';
import { forbidden, notFound } from '../errors.js';

export interface AuthUser {
  id: number;
  username: string;
  name: string;
  role: Role;
  company: string | null;
}

export interface Actor {
  id: number | null;
  name: string;
}

export const actorOf = (u: AuthUser): Actor => ({ id: u.id, name: u.name });
export const SYSTEM: Actor = { id: null, name: 'System' };

/** Appends one row to the audit trail. The table itself refuses UPDATE / DELETE / TRUNCATE. */
export async function audit(
  q: Q,
  actor: Actor,
  at: Date,
  entity: string,
  entityId: string | number,
  action: string,
  oldValue: unknown,
  newValue: unknown,
): Promise<void> {
  await q.query(
    `INSERT INTO audit_log (at, user_id, user_name, entity, entity_id, action, old_value, new_value)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      at,
      actor.id,
      actor.name,
      entity,
      String(entityId),
      action,
      oldValue === undefined ? null : JSON.stringify(oldValue),
      newValue === undefined ? null : JSON.stringify(newValue),
    ],
  );
}

/** Only the fields that changed, as {old, new} objects. */
export function diff(before: Record<string, unknown>, changes: Record<string, unknown>) {
  const oldV: Record<string, unknown> = {};
  const newV: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(changes)) {
    const b = before[k] instanceof Date ? (before[k] as Date).toISOString() : before[k];
    const a = v instanceof Date ? v.toISOString() : v;
    if (b !== a) {
      oldV[k] = b ?? null;
      newV[k] = a ?? null;
    }
  }
  return { oldV, newV };
}

export async function getVariants(q: Q): Promise<Variant[]> {
  const { rows } = await q.query<{ value: string }>(`SELECT value FROM settings WHERE key = 'variants'`);
  return (rows[0]?.value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is Variant => s === 'A' || s === 'B' || s === 'D');
}

export async function getMinLength(q: Q): Promise<number> {
  const { rows } = await q.query<{ value: string }>(`SELECT value FROM settings WHERE key = 'min_length_m'`);
  return Number(rows[0]?.value ?? 100);
}

/** Package ids the user may see: 'all' for admin / PM, own company for contractors, assigned for engineers. */
export async function accessiblePackageIds(q: Q, user: AuthUser): Promise<number[] | 'all'> {
  if (user.role === 'admin' || user.role === 'pm') return 'all';
  if (user.role === 'contractor') {
    const { rows } = await q.query<{ id: number }>(`SELECT id FROM packages WHERE contractor_company = $1`, [
      user.company,
    ]);
    return rows.map((r) => r.id);
  }
  const { rows } = await q.query<{ package_id: number }>(
    `SELECT package_id FROM package_engineers WHERE user_id = $1`,
    [user.id],
  );
  return rows.map((r) => r.package_id);
}

export async function canSeePackage(q: Q, user: AuthUser, packageId: number): Promise<boolean> {
  const ids = await accessiblePackageIds(q, user);
  return ids === 'all' || ids.includes(packageId);
}

/** 404 (not 403) so users cannot probe which packages exist. */
export async function assertPackageAccess(q: Q, user: AuthUser, packageId: number) {
  if (!(await canSeePackage(q, user, packageId))) throw notFound('Package not found');
}

export function requireRole(user: AuthUser, ...roles: Role[]) {
  if (!roles.includes(user.role)) throw forbidden(`This needs the ${roles.join(' or ')} role.`);
}

export interface LayerRow {
  id: number;
  code: string;
  name: string;
  seq: number;
}

export async function layersInOrder(q: Q): Promise<LayerRow[]> {
  const { rows } = await q.query<LayerRow>(`SELECT id, code, name, seq FROM layers ORDER BY seq`);
  return rows;
}

export interface PackageRow {
  id: number;
  code: string;
  name: string;
  start_m: number;
  end_m: number;
  contractor_company: string;
}

export async function getPackage(q: Q, id: number): Promise<PackageRow> {
  const { rows } = await q.query<PackageRow>(`SELECT * FROM packages WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Package not found');
  return rows[0];
}
