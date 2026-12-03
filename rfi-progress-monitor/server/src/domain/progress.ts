/**
 * Progress is worked out only from approved RFIs. Pure functions, unit tested.
 */
import { type Range, subtract, totalLength, union, overlaps } from './chainage.js';
import { APPROVED_STATUSES, HOLDS_RANGE, UNDER_INSPECTION, type Status } from './stateMachine.js';

const DAY = 24 * 3600_000;

export interface RfiFact extends Range {
  id: number;
  number: string;
  layerId: number;
  status: Status;
  atRisk: boolean;
  decidedAt: Date | null;
  revokedAt: Date | null;
  submittedAt: Date | null;
}

/**
 * Stretches of one layer that counted as approved at `asOf`.
 * An RFI counts from its decision time until it is revoked. "Current" progress (asOf = now)
 * also drops stretches flagged at risk (variant B), so progress falls to match a revocation.
 */
export function approvedStretches(rfis: RfiFact[], layerId: number, asOf: Date, isCurrent: boolean): Range[] {
  return union(
    rfis.filter((r) => {
      if (r.layerId !== layerId || !r.decidedAt) return false;
      const wasApproved = APPROVED_STATUSES.includes(r.status) || r.status === 'REVOKED';
      if (!wasApproved) return false;
      if (r.decidedAt.getTime() > asOf.getTime()) return false;
      if (r.revokedAt && r.revokedAt.getTime() <= asOf.getTime()) return false;
      if (isCurrent && r.atRisk) return false;
      return true;
    }),
  );
}

export function kmDone(rfis: RfiFact[], layerId: number, asOf: Date, isCurrent: boolean): number {
  return round3(totalLength(approvedStretches(rfis, layerId, asOf, isCurrent)) / 1000);
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ---------- planned vs actual ----------

export interface PlanPoint {
  date: Date;
  km: number;
}

/** 'YYYY-MM-01' -> Date at 00:00 UTC on that day. */
export function monthStart(month: string): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1));
}

export function nextMonthStart(month: string): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1));
}

/**
 * Cumulative planned curve: 0 at the start of the first planned month, then the running total at the
 * end of each month. Work is assumed to be spread evenly through a month.
 */
export function plannedCurve(rows: Array<{ month: string; km: number }>): PlanPoint[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort((a, b) => a.month.localeCompare(b.month));
  const points: PlanPoint[] = [{ date: monthStart(sorted[0].month), km: 0 }];
  let cum = 0;
  for (const r of sorted) {
    const start = monthStart(r.month);
    const last = points[points.length - 1];
    if (start.getTime() > last.date.getTime()) points.push({ date: start, km: cum }); // gap month(s) with no plan
    cum += r.km;
    points.push({ date: nextMonthStart(r.month), km: round3(cum) });
  }
  return points;
}

export function plannedAt(curve: PlanPoint[], at: Date): number {
  if (curve.length === 0) return 0;
  const t = at.getTime();
  if (t <= curve[0].date.getTime()) return 0;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (t <= b.date.getTime()) {
      const f = (t - a.date.getTime()) / (b.date.getTime() - a.date.getTime());
      return round3(a.km + f * (b.km - a.km));
    }
  }
  return curve[curve.length - 1].km;
}

/**
 * Days behind = how long ago the plan expected the km that has actually been done.
 * 0 when actual is on or ahead of plan; null when there is no plan.
 */
export function daysBehind(curve: PlanPoint[], actualKm: number, today: Date): number | null {
  if (curve.length === 0) return null;
  if (plannedAt(curve, today) <= actualKm + 1e-9) return 0;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (b.km >= actualKm) {
      const span = b.km - a.km;
      const f = span <= 0 ? 0 : Math.max(0, (actualKm - a.km) / span);
      const when = a.date.getTime() + f * (b.date.getTime() - a.date.getTime());
      return Math.max(0, Math.floor((today.getTime() - when) / DAY));
    }
  }
  return 0;
}

// ---------- strip view ----------

export type StripStatus = 'approved' | 'at_risk' | 'under_inspection' | 'rejected' | 'not_started';

const PRIORITY: Record<StripStatus, number> = {
  approved: 5,
  at_risk: 4,
  under_inspection: 3,
  rejected: 2,
  not_started: 0,
};

export function stripStatusOf(r: Pick<RfiFact, 'status' | 'atRisk'>): StripStatus {
  if (APPROVED_STATUSES.includes(r.status)) return r.atRisk ? 'at_risk' : 'approved';
  if (UNDER_INSPECTION.includes(r.status)) return r.atRisk ? 'at_risk' : 'under_inspection';
  if (r.status === 'REJECTED' || r.status === 'REVOKED') return 'rejected';
  return 'not_started'; // drafts
}

/** One row of the strip: the chainage of one layer split into stretches coloured by status. */
export function buildStripRow(rfis: RfiFact[], bounds: Range): Array<Range & { status: StripStatus }> {
  const points = new Set<number>([bounds.from, bounds.to]);
  for (const r of rfis) {
    if (r.to <= bounds.from || r.from >= bounds.to) continue;
    points.add(Math.max(bounds.from, r.from));
    points.add(Math.min(bounds.to, r.to));
  }
  const sorted = [...points].sort((a, b) => a - b);
  const out: Array<Range & { status: StripStatus }> = [];
  for (let i = 1; i < sorted.length; i++) {
    const seg = { from: sorted[i - 1], to: sorted[i] };
    let status: StripStatus = 'not_started';
    for (const r of rfis) {
      if (!overlaps(r, seg)) continue;
      const s = stripStatusOf(r);
      if (PRIORITY[s] > PRIORITY[status]) status = s;
    }
    const last = out[out.length - 1];
    if (last && last.status === status && last.to === seg.from) last.to = seg.to;
    else out.push({ ...seg, status });
  }
  return out;
}

// ---------- variant B: at-risk ----------

/**
 * An open or approved RFI is "at risk" when the layer directly below is no longer soundly approved
 * under the whole of its range (e.g. that approval was revoked after a failed lab test).
 * Works bottom-up, so a revocation cascades to every layer above.
 */
export function computeAtRisk(layerOrder: number[], rfis: RfiFact[]): Map<number, Range[]> {
  const result = new Map<number, Range[]>(); // rfi id -> missing stretches below (empty = sound)
  let soundBelow: Range[] | null = null;
  for (const layerId of layerOrder) {
    const here = rfis.filter((r) => r.layerId === layerId && HOLDS_RANGE.includes(r.status));
    for (const r of here) result.set(r.id, soundBelow === null ? [] : subtract(r, soundBelow));
    soundBelow = union(
      here.filter((r) => APPROVED_STATUSES.includes(r.status) && (result.get(r.id) ?? []).length === 0),
    );
  }
  return result;
}

// ---------- stuck stretches ----------

export interface StuckStretch extends Range {
  layerId: number;
  nextLayerId: number;
  rfiId: number;
  rfiNumber: string;
  approvedAt: Date;
  daysSinceApproval: number;
}

/** Stretches approved more than `days` ago where the next layer has not started (no live RFI). */
export function findStuckStretches(layerOrder: number[], rfis: RfiFact[], now: Date, days = 30): StuckStretch[] {
  const out: StuckStretch[] = [];
  for (let i = 0; i < layerOrder.length - 1; i++) {
    const layerId = layerOrder[i];
    const nextLayerId = layerOrder[i + 1];
    const nextStarted = rfis.filter((r) => r.layerId === nextLayerId && HOLDS_RANGE.includes(r.status));
    for (const r of rfis) {
      if (r.layerId !== layerId || !APPROVED_STATUSES.includes(r.status) || !r.decidedAt) continue;
      const age = (now.getTime() - r.decidedAt.getTime()) / DAY;
      if (age <= days) continue;
      for (const piece of subtract(r, nextStarted)) {
        out.push({
          ...piece,
          layerId,
          nextLayerId,
          rfiId: r.id,
          rfiNumber: r.number,
          approvedAt: r.decidedAt,
          daysSinceApproval: Math.floor(age),
        });
      }
    }
  }
  return out.sort((a, b) => b.daysSinceApproval - a.daysSinceApproval);
}

/** RFIs submitted more than `hours` ago and still not inspected. */
export function findWaitingForInspection(rfis: RfiFact[], now: Date, hours = 48) {
  return rfis
    .filter((r) => (r.status === 'SUBMITTED' || r.status === 'SCHEDULED') && r.submittedAt)
    .map((r) => ({ rfi: r, hoursWaiting: Math.floor((now.getTime() - r.submittedAt!.getTime()) / 3600_000) }))
    .filter((x) => x.hoursWaiting > hours)
    .sort((a, b) => b.hoursWaiting - a.hoursWaiting);
}
