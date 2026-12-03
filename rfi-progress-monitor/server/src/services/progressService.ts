import { clock } from '../clock.js';
import type { Db } from '../db/index.js';
import { formatChainage } from '../domain/chainage.js';
import {
  buildStripRow,
  daysBehind,
  findStuckStretches,
  findWaitingForInspection,
  kmDone,
  monthStart,
  plannedAt,
  plannedCurve,
  round3,
} from '../domain/progress.js';
import { badRequest } from '../errors.js';
import {
  type AuthUser,
  accessiblePackageIds,
  actorOf,
  assertPackageAccess,
  audit,
  getPackage,
  layersInOrder,
  requireRole,
} from './common.js';
import { loadFacts } from './rfiService.js';

function parseAsOf(asOf?: string): { at: Date; isCurrent: boolean } {
  if (!asOf) return { at: clock.now(), isCurrent: true };
  // A date means "as on the end of that day" (IST).
  const d = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? new Date(`${asOf}T23:59:59+05:30`) : new Date(asOf);
  if (Number.isNaN(d.getTime())) throw badRequest('Invalid as-on date');
  const now = clock.now();
  return d.getTime() >= now.getTime() ? { at: now, isCurrent: true } : { at: d, isCurrent: false };
}

/** km done per layer for a package, optionally as on a past date. */
export async function getProgress(db: Db, user: AuthUser, packageId: number, asOf?: string) {
  await assertPackageAccess(db, user, packageId);
  const pkg = await getPackage(db, packageId);
  const layers = await layersInOrder(db);
  const facts = await loadFacts(db, packageId);
  const { at, isCurrent } = parseAsOf(asOf);
  const lengthKm = (pkg.end_m - pkg.start_m) / 1000;
  return {
    package: { id: pkg.id, code: pkg.code, name: pkg.name, lengthKm },
    asOf: at,
    layers: layers.map((l) => {
      const km = kmDone(facts, l.id, at, isCurrent);
      const atRiskKm = isCurrent ? round3(kmDone(facts, l.id, at, false) - km) : 0;
      return { layerId: l.id, code: l.code, name: l.name, kmDone: km, atRiskKm, percent: round3((km / lengthKm) * 100) };
    }),
  };
}

export async function getStrip(db: Db, user: AuthUser, packageId: number) {
  await assertPackageAccess(db, user, packageId);
  const pkg = await getPackage(db, packageId);
  const layers = await layersInOrder(db);
  const facts = await loadFacts(db, packageId);
  const bounds = { from: pkg.start_m, to: pkg.end_m };
  return {
    package: { id: pkg.id, code: pkg.code, name: pkg.name, start: pkg.start_m, end: pkg.end_m },
    layers: layers.map((l) => ({
      id: l.id,
      code: l.code,
      name: l.name,
      seq: l.seq,
      segments: buildStripRow(
        facts.filter((f) => f.layerId === l.id),
        bounds,
      ),
    })),
    rfis: facts.map((f) => ({ id: f.id, number: f.number, layerId: f.layerId, from: f.from, to: f.to, status: f.status, atRisk: f.atRisk })),
  };
}

export async function getDashboard(db: Db, user: AuthUser, packageId: number) {
  await assertPackageAccess(db, user, packageId);
  const pkg = await getPackage(db, packageId);
  const layers = await layersInOrder(db);
  const facts = await loadFacts(db, packageId);
  const now = clock.now();
  const { rows: plan } = await db.query<{ layer_id: number; month: string; planned_km: number }>(
    `SELECT layer_id, to_char(month, 'YYYY-MM-DD') AS month, planned_km FROM monthly_plans WHERE package_id = $1 ORDER BY month`,
    [packageId],
  );

  // Timeline: the 1st of every month from the first plan month (or 6 months back) to the last plan month, plus today.
  const firstMonth = plan[0]?.month ?? isoMonth(addMonths(now, -6));
  const lastPlan = plan.length ? plan[plan.length - 1].month : isoMonth(now);
  const dates: Date[] = [];
  for (let d = monthStart(firstMonth); d.getTime() <= Math.max(addMonths(monthStart(lastPlan), 1).getTime(), now.getTime()); d = addMonths(d, 1)) {
    dates.push(d);
  }
  dates.push(now);
  dates.sort((a, b) => a.getTime() - b.getTime());

  const layerData = layers.map((l) => {
    const curve = plannedCurve(plan.filter((p) => p.layer_id === l.id).map((p) => ({ month: p.month, km: p.planned_km })));
    const actual = kmDone(facts, l.id, now, true);
    return {
      layerId: l.id,
      code: l.code,
      name: l.name,
      kmDone: actual,
      plannedToDate: plannedAt(curve, now),
      plannedTotal: curve.length ? curve[curve.length - 1].km : 0,
      daysBehind: daysBehind(curve, actual, now),
      series: dates.map((d) => ({
        date: d.toISOString(),
        isToday: d === now,
        planned: curve.length ? plannedAt(curve, d) : null,
        actual: d.getTime() <= now.getTime() ? kmDone(facts, l.id, d, d === now) : null,
      })),
    };
  });

  return {
    package: { id: pkg.id, code: pkg.code, name: pkg.name, lengthKm: (pkg.end_m - pkg.start_m) / 1000 },
    today: now,
    hasPlan: plan.length > 0,
    layers: layerData,
  };
}

function addMonths(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}
function isoMonth(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

export async function getStuck(db: Db, user: AuthUser, packageId?: number) {
  const ids = await accessiblePackageIds(db, user);
  const { rows: pkgs } = await db.query<{ id: number; code: string }>(`SELECT id, code FROM packages ORDER BY code`);
  const visible = pkgs.filter((p) => (ids === 'all' || ids.includes(p.id)) && (!packageId || p.id === packageId));
  const layers = await layersInOrder(db);
  const code = (id: number) => layers.find((l) => l.id === id)?.code ?? '?';
  const now = clock.now();
  const stuck = [];
  const waiting = [];
  for (const p of visible) {
    const facts = await loadFacts(db, p.id);
    for (const s of findStuckStretches(
      layers.map((l) => l.id),
      facts,
      now,
    )) {
      stuck.push({
        packageId: p.id,
        packageCode: p.code,
        layer: code(s.layerId),
        nextLayer: code(s.nextLayerId),
        from: s.from,
        to: s.to,
        label: `${formatChainage(s.from)} to ${formatChainage(s.to)}`,
        lengthM: s.to - s.from,
        rfiId: s.rfiId,
        rfiNumber: s.rfiNumber,
        approvedAt: s.approvedAt,
        daysSinceApproval: s.daysSinceApproval,
      });
    }
    for (const w of findWaitingForInspection(facts, now)) {
      waiting.push({
        packageId: p.id,
        packageCode: p.code,
        rfiId: w.rfi.id,
        rfiNumber: w.rfi.number,
        layer: code(w.rfi.layerId),
        status: w.rfi.status,
        label: `${formatChainage(w.rfi.from)} to ${formatChainage(w.rfi.to)}`,
        submittedAt: w.rfi.submittedAt,
        hoursWaiting: w.hoursWaiting,
      });
    }
  }
  return { stuck, waiting };
}

// ---------- monthly plan ----------

export async function getPlan(db: Db, user: AuthUser, packageId: number) {
  await assertPackageAccess(db, user, packageId);
  const { rows } = await db.query(
    `SELECT to_char(m.month, 'YYYY-MM') AS month, l.code AS layer, m.planned_km AS km
     FROM monthly_plans m JOIN layers l ON l.id = m.layer_id WHERE m.package_id = $1 ORDER BY m.month, l.seq`,
    [packageId],
  );
  return rows;
}

/** CSV: month,layer,km  e.g. 2026-07,GSB,1.5 — replaces the whole plan for the package. */
export async function uploadPlan(db: Db, user: AuthUser, packageId: number, csv: string) {
  requireRole(user, 'pm', 'admin');
  await assertPackageAccess(db, user, packageId);
  const pkg = await getPackage(db, packageId);
  const layers = await layersInOrder(db);
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length && /month/i.test(lines[0])) lines.shift();
  if (lines.length === 0) throw badRequest('The plan is empty. Use lines like: 2026-07,GSB,1.5');

  const seen = new Set<string>();
  const errors: string[] = [];
  const parsed: Array<{ month: string; layerId: number; km: number }> = [];
  const totals = new Map<number, number>();
  lines.forEach((line, i) => {
    const [month, layerCode, kmStr] = line.split(',').map((s) => s?.trim());
    const n = i + 1;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) return errors.push(`Line ${n}: month must look like 2026-07`);
    const layer = layers.find((l) => l.code.toLowerCase() === (layerCode ?? '').toLowerCase());
    if (!layer) return errors.push(`Line ${n}: unknown layer "${layerCode}" (use ${layers.map((l) => l.code).join(', ')})`);
    const km = Number(kmStr);
    if (!Number.isFinite(km) || km < 0) return errors.push(`Line ${n}: km must be a number of 0 or more`);
    const key = `${month}|${layer.id}`;
    if (seen.has(key)) return errors.push(`Line ${n}: ${layer.code} for ${month} appears twice`);
    seen.add(key);
    totals.set(layer.id, (totals.get(layer.id) ?? 0) + km);
    parsed.push({ month: `${month}-01`, layerId: layer.id, km });
  });
  const lengthKm = (pkg.end_m - pkg.start_m) / 1000;
  for (const [layerId, total] of totals) {
    if (total > lengthKm + 1e-9) {
      errors.push(`${layers.find((l) => l.id === layerId)!.code}: plan adds up to ${round3(total)} km, more than the package length of ${lengthKm} km`);
    }
  }
  if (errors.length) throw badRequest('The plan has errors', { errors });

  const now = clock.now();
  await db.tx(async (q) => {
    const before = await q.query(`SELECT COUNT(*)::int AS n FROM monthly_plans WHERE package_id = $1`, [packageId]);
    await q.query(`DELETE FROM monthly_plans WHERE package_id = $1`, [packageId]);
    for (const p of parsed) {
      await q.query(
        `INSERT INTO monthly_plans (package_id, layer_id, month, planned_km, uploaded_by, uploaded_at) VALUES ($1,$2,$3,$4,$5,$6)`,
        [packageId, p.layerId, p.month, p.km, user.id, now],
      );
    }
    await audit(q, actorOf(user), now, 'monthly_plan', packageId, 'upload', { rows: before.rows[0].n }, { rows: parsed.length, csv: lines.join('\n') });
  });
  return getPlan(db, user, packageId);
}
