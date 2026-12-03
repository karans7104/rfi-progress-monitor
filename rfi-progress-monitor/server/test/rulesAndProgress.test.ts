import { describe, expect, it } from 'vitest';
import {
  buildStripRow,
  computeAtRisk,
  daysBehind,
  findStuckStretches,
  findWaitingForInspection,
  kmDone,
  plannedAt,
  plannedCurve,
  type RfiFact,
} from '../src/domain/progress.js';
import { checkLayerRule, checkMinLength, checkNoOverlap } from '../src/domain/rules.js';

const DAY = 24 * 3600_000;
const now = new Date('2026-12-02T10:00:00Z');
const ago = (days: number) => new Date(now.getTime() - days * DAY);

let nextId = 1;
const fact = (p: Partial<RfiFact> & { layerId: number; from: number; to: number }): RfiFact => ({
  id: nextId++,
  number: `X/${nextId}`,
  status: 'APPROVED',
  atRisk: false,
  decidedAt: ago(10),
  revokedAt: null,
  submittedAt: ago(11),
  ...p,
});

describe('layer rule', () => {
  const gsb = [
    { from: 10000, to: 10500, approvedAt: ago(40) },
    { from: 10700, to: 11000, approvedAt: ago(38) },
  ];
  it('refuses WMM 10+000 to 11+000 naming the missing GSB stretch', () => {
    const r = checkLayerRule({ target: { from: 10000, to: 11000 }, layerCode: 'WMM', lowerLayerCode: 'GSB', lowerApproved: gsb, now });
    expect(r).toMatchObject({ ok: false, code: 'LOWER_LAYER_NOT_APPROVED', message: 'GSB not approved on 10+500 to 10+700' });
  });
  it('accepts WMM where GSB is approved', () => {
    expect(checkLayerRule({ target: { from: 10000, to: 10500 }, layerCode: 'WMM', lowerLayerCode: 'GSB', lowerApproved: gsb, now }).ok).toBe(true);
  });
  it('the bottom layer has no rule', () => {
    expect(checkLayerRule({ target: { from: 0, to: 20000 }, layerCode: 'EMB', lowerLayerCode: null, lowerApproved: [], now }).ok).toBe(true);
  });
  it('variant A: refuses while the layer below is still curing', () => {
    const fresh = [{ from: 0, to: 1000, approvedAt: new Date(now.getTime() - 10 * 3600_000) }];
    const r = checkLayerRule({ target: { from: 0, to: 1000 }, layerCode: 'WMM', lowerLayerCode: 'GSB', lowerApproved: fresh, curingHours: 24, now });
    expect(r).toMatchObject({ ok: false, code: 'CURING_TIME' });
    const later = new Date(now.getTime() + 15 * 3600_000);
    expect(checkLayerRule({ target: { from: 0, to: 1000 }, layerCode: 'WMM', lowerLayerCode: 'GSB', lowerApproved: fresh, curingHours: 24, now: later }).ok).toBe(true);
  });
});

describe('no overlap rule', () => {
  it('refuses an overlap and allows touching ranges', () => {
    const others = [{ from: 10000, to: 10300, number: 'PKG-1/WMM/0001' }];
    expect(checkNoOverlap({ from: 10200, to: 10400 }, others)).toMatchObject({ ok: false, code: 'OVERLAP' });
    expect(checkNoOverlap({ from: 10300, to: 10500 }, others).ok).toBe(true);
  });
});

describe('variant D minimum length', () => {
  const bounds = { from: 0, to: 20000 };
  const approved = [
    { from: 0, to: 1000 },
    { from: 1060, to: 2000 },
  ];
  it('100 m or more is fine', () => {
    expect(checkMinLength({ target: { from: 5000, to: 5100 }, sameLayerApproved: [], bounds, minLength: 100 }).ok).toBe(true);
  });
  it('refuses a short RFI in open ground', () => {
    expect(checkMinLength({ target: { from: 5000, to: 5060 }, sameLayerApproved: approved, bounds, minLength: 100 })).toMatchObject({ ok: false, code: 'MIN_LENGTH' });
  });
  it('allows a short RFI that exactly fills a short gap', () => {
    expect(checkMinLength({ target: { from: 1000, to: 1060 }, sameLayerApproved: approved, bounds, minLength: 100 }).ok).toBe(true);
  });
  it('refuses filling only part of a short gap', () => {
    const r = checkMinLength({ target: { from: 1000, to: 1030 }, sameLayerApproved: approved, bounds, minLength: 100 });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/whole gap 1\+000 to 1\+060/) });
  });
});

describe('progress from approvals', () => {
  it('counts overlapping approvals once and ignores non-approved RFIs', () => {
    const rfis = [
      fact({ layerId: 4, from: 10000, to: 10300, status: 'PARTLY_APPROVED' }),
      fact({ layerId: 4, from: 10200, to: 10500, status: 'APPROVED' }),
      fact({ layerId: 4, from: 12000, to: 13000, status: 'INSPECTED', decidedAt: null }),
      fact({ layerId: 4, from: 14000, to: 15000, status: 'REJECTED' }),
    ];
    expect(kmDone(rfis, 4, now, true)).toBe(0.5);
  });
  it('km done as on a past date', () => {
    const rfis = [fact({ layerId: 3, from: 0, to: 1000, decidedAt: ago(20) }), fact({ layerId: 3, from: 1000, to: 1500, decidedAt: ago(5) })];
    expect(kmDone(rfis, 3, ago(10), false)).toBe(1);
    expect(kmDone(rfis, 3, now, true)).toBe(1.5);
  });
  it('a revoked approval counts until it was revoked; at-risk drops out of current progress', () => {
    const rfis = [
      fact({ layerId: 3, from: 0, to: 1000, status: 'REVOKED', decidedAt: ago(20), revokedAt: ago(2) }),
      fact({ layerId: 3, from: 1000, to: 2000, atRisk: true }),
    ];
    expect(kmDone(rfis, 3, ago(5), false)).toBe(2);
    expect(kmDone(rfis, 3, now, true)).toBe(0);
  });
});

describe('planned vs actual', () => {
  const curve = plannedCurve([
    { month: '2026-10-01', km: 3 },
    { month: '2026-11-01', km: 3 },
    { month: '2026-12-01', km: 3 },
  ]);
  it('builds a cumulative curve', () => {
    expect(curve.map((p) => p.km)).toEqual([0, 3, 6, 9]);
    expect(plannedAt(curve, new Date('2026-11-01T00:00:00Z'))).toBe(3);
    expect(plannedAt(curve, new Date('2027-06-01T00:00:00Z'))).toBe(9);
  });
  it('days behind = how long ago the plan expected the actual km', () => {
    // Plan reached 3 km on 1 Nov; on 2 Dec with 3 km done we are 31 days behind.
    expect(daysBehind(curve, 3, now)).toBe(31);
    expect(daysBehind(curve, 7, now)).toBe(0); // ahead of plan
    expect(daysBehind([], 1, now)).toBeNull();
  });
});

describe('strip view', () => {
  it('colours stretches with approved winning over older rejected attempts', () => {
    const rfis = [
      fact({ layerId: 3, from: 0, to: 500 }),
      fact({ layerId: 3, from: 500, to: 700, status: 'REJECTED' }),
      fact({ layerId: 3, from: 700, to: 1000, status: 'SUBMITTED', decidedAt: null }),
    ];
    expect(buildStripRow(rfis, { from: 0, to: 2000 })).toEqual([
      { from: 0, to: 500, status: 'approved' },
      { from: 500, to: 700, status: 'rejected' },
      { from: 700, to: 1000, status: 'under_inspection' },
      { from: 1000, to: 2000, status: 'not_started' },
    ]);
  });
});

describe('variant B at-risk cascade', () => {
  it('flags every upper layer above a revoked stretch', () => {
    const sg = fact({ layerId: 2, from: 0, to: 1000, status: 'REVOKED' });
    const gsb = fact({ layerId: 3, from: 0, to: 1000 });
    const wmm = fact({ layerId: 4, from: 200, to: 600 });
    const emb = fact({ layerId: 1, from: 0, to: 1000 });
    const res = computeAtRisk([1, 2, 3, 4], [emb, sg, gsb, wmm]);
    expect(res.get(emb.id)).toEqual([]);
    expect(res.get(gsb.id)).toEqual([{ from: 0, to: 1000 }]);
    expect(res.get(wmm.id)).toEqual([{ from: 200, to: 600 }]);
  });
});

describe('stuck stretches', () => {
  it('lists approved stretches over 30 days old with no next layer, and RFIs waiting > 48 h', () => {
    const rfis = [
      fact({ layerId: 3, from: 0, to: 4000, decidedAt: ago(50) }),
      fact({ layerId: 4, from: 0, to: 1000, status: 'SUBMITTED', decidedAt: null, submittedAt: ago(3) }),
      fact({ layerId: 3, from: 5000, to: 6000, decidedAt: ago(10) }),
      fact({ layerId: 4, from: 2000, to: 3000, status: 'SUBMITTED', decidedAt: null, submittedAt: ago(1) }),
    ];
    const stuck = findStuckStretches([1, 2, 3, 4], rfis, now);
    expect(stuck.map((s) => [s.from, s.to])).toEqual([
      [1000, 2000],
      [3000, 4000],
    ]);
    const waiting = findWaitingForInspection(rfis, now);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].hoursWaiting).toBe(72);
  });
});
