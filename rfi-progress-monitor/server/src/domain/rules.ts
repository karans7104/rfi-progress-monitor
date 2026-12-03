/**
 * Business rules for raising / submitting an RFI. Pure functions: the service layer loads
 * the data, these decide. Each failure carries a code, a human message and the stretches involved.
 */
import {
  type Range,
  contains,
  formatRange,
  formatRanges,
  gapAround,
  intersect,
  length,
  overlaps,
  subtract,
} from './chainage.js';

export type RuleResult = { ok: true } | { ok: false; code: string; message: string; stretches: Range[] };

const OK: RuleResult = { ok: true };

export interface ApprovedStretch extends Range {
  approvedAt: Date;
}

export function formatIst(d: Date): string {
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function checkWithinPackage(target: Range, bounds: Range, packageCode: string): RuleResult {
  if (target.to <= target.from) {
    return { ok: false, code: 'INVALID_RANGE', message: 'The end chainage must be after the start chainage.', stretches: [target] };
  }
  if (!contains(bounds, target)) {
    return {
      ok: false,
      code: 'OUTSIDE_PACKAGE',
      message: `${formatRange(target)} is outside package ${packageCode} (${formatRange(bounds)}).`,
      stretches: [target],
    };
  }
  return OK;
}

/**
 * Layer rule: a layer may be requested on a range only if the layer below is approved over the
 * whole range. With variant A, each approved piece below must also have finished curing.
 */
export function checkLayerRule(args: {
  target: Range;
  layerCode: string;
  lowerLayerCode: string | null;
  lowerApproved: ApprovedStretch[];
  curingHours?: number;
  now: Date;
}): RuleResult {
  const { target, layerCode, lowerLayerCode, lowerApproved, curingHours = 0, now } = args;
  if (!lowerLayerCode) return OK; // bottom layer

  const missing = subtract(target, lowerApproved);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'LOWER_LAYER_NOT_APPROVED',
      message: `${lowerLayerCode} not approved on ${formatRanges(missing)}`,
      stretches: missing,
    };
  }

  if (curingHours > 0) {
    const waitMs = curingHours * 3600_000;
    const curing = lowerApproved.filter((a) => a.approvedAt.getTime() + waitMs > now.getTime());
    const curingInTarget = intersect([target], curing);
    if (curingInTarget.length > 0) {
      const readyAt = new Date(
        Math.max(...curing.filter((c) => overlaps(c, target)).map((c) => c.approvedAt.getTime() + waitMs)),
      );
      return {
        ok: false,
        code: 'CURING_TIME',
        message:
          `${lowerLayerCode} on ${formatRanges(curingInTarget)} is still curing. ` +
          `${layerCode} can be requested from ${formatIst(readyAt)} IST (${curingHours} h after approval).`,
        stretches: curingInTarget,
      };
    }
  }
  return OK;
}

/** Two open or approved RFIs for the same layer may not overlap. */
export function checkNoOverlap(target: Range, others: Array<Range & { number: string }>): RuleResult {
  const clashes = others.filter((o) => overlaps(o, target));
  if (clashes.length === 0) return OK;
  return {
    ok: false,
    code: 'OVERLAP',
    message: `Overlaps ${clashes.map((c) => `${c.number} (${formatRange(c)})`).join(', ')} for the same layer.`,
    stretches: clashes.map((c) => ({ from: Math.max(c.from, target.from), to: Math.min(c.to, target.to) })),
  };
}

/**
 * Variant D: an RFI must cover at least `minLength` metres, unless it exactly fills a gap
 * shorter than `minLength` between two approved stretches of the same layer.
 */
export function checkMinLength(args: {
  target: Range;
  sameLayerApproved: Range[];
  bounds: Range;
  minLength: number;
}): RuleResult {
  const { target, sameLayerApproved, bounds, minLength } = args;
  const len = length(target);
  if (len >= minLength) return OK;

  const around = gapAround(sameLayerApproved, target, bounds);
  if (around && around.boundedBothSides && length(around.gap) < minLength) {
    if (around.gap.from === target.from && around.gap.to === target.to) return OK;
    return {
      ok: false,
      code: 'MIN_LENGTH',
      message: `An RFI shorter than ${minLength} m must fill the whole gap ${formatRange(around.gap)} between approved stretches.`,
      stretches: [around.gap],
    };
  }
  return {
    ok: false,
    code: 'MIN_LENGTH',
    message: `An RFI must cover at least ${minLength} m (this one is ${len} m). Shorter RFIs are allowed only to fill a gap shorter than ${minLength} m between approved stretches.`,
    stretches: [target],
  };
}
