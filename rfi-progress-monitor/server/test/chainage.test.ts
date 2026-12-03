import { describe, expect, it } from 'vitest';
import {
  covers,
  formatChainage,
  formatRanges,
  gapAround,
  intersect,
  parseChainage,
  splitPartial,
  subtract,
  totalLength,
  union,
} from '../src/domain/chainage.js';

describe('parse / format chainage', () => {
  it('reads km+m into metres and back', () => {
    expect(parseChainage('12+300')).toBe(12300);
    expect(parseChainage(' 0+000 ')).toBe(0);
    expect(parseChainage('20+000')).toBe(20000);
    expect(parseChainage('10500')).toBe(10500);
    expect(formatChainage(10500)).toBe('10+500');
    expect(formatChainage(7)).toBe('0+007');
  });
  it('rejects malformed input', () => {
    expect(() => parseChainage('12+30')).toThrow();
    expect(() => parseChainage('12.3')).toThrow();
    expect(() => parseChainage('-1')).toThrow();
    expect(() => parseChainage('abc')).toThrow();
  });
});

describe('gaps', () => {
  const gsb = [
    { from: 10000, to: 10500 },
    { from: 10700, to: 11000 },
  ];
  it('finds the missing stretch inside a requested range (panel scenario)', () => {
    const missing = subtract({ from: 10000, to: 11000 }, gsb);
    expect(missing).toEqual([{ from: 10500, to: 10700 }]);
    expect(formatRanges(missing)).toBe('10+500 to 10+700');
  });
  it('finds several gaps and gaps at both ends', () => {
    expect(subtract({ from: 9800, to: 11200 }, gsb)).toEqual([
      { from: 9800, to: 10000 },
      { from: 10500, to: 10700 },
      { from: 11000, to: 11200 },
    ]);
  });
  it('touching stretches leave no gap (ranges are half-open)', () => {
    expect(covers([{ from: 0, to: 500 }, { from: 500, to: 1000 }], { from: 0, to: 1000 })).toBe(true);
  });
  it('a fully covered range has no gaps', () => {
    expect(subtract({ from: 10100, to: 10400 }, gsb)).toEqual([]);
  });
});

describe('overlaps are counted once', () => {
  it('merges overlapping and touching ranges', () => {
    expect(
      union([
        { from: 500, to: 900 },
        { from: 0, to: 600 },
        { from: 900, to: 1000 },
        { from: 2000, to: 2100 },
      ]),
    ).toEqual([
      { from: 0, to: 1000 },
      { from: 2000, to: 2100 },
    ]);
  });
  it('total length ignores double counting', () => {
    expect(totalLength([{ from: 0, to: 300 }, { from: 200, to: 500 }, { from: 200, to: 500 }])).toBe(500);
  });
  it('intersects range sets', () => {
    expect(intersect([{ from: 0, to: 1000 }], [{ from: 500, to: 1500 }, { from: 1800, to: 1900 }])).toEqual([{ from: 500, to: 1000 }]);
  });
});

describe('partial approval split', () => {
  it('approving the start rejects the end', () => {
    expect(splitPartial({ from: 10000, to: 10500 }, { from: 10000, to: 10300 })).toEqual({
      approved: { from: 10000, to: 10300 },
      rejected: [{ from: 10300, to: 10500 }],
    });
  });
  it('approving the middle rejects both ends', () => {
    expect(splitPartial({ from: 0, to: 1000 }, { from: 200, to: 700 }).rejected).toEqual([
      { from: 0, to: 200 },
      { from: 700, to: 1000 },
    ]);
  });
  it('refuses a part outside the range, an empty part or the whole range', () => {
    expect(() => splitPartial({ from: 0, to: 1000 }, { from: 900, to: 1100 })).toThrow(/inside/);
    expect(() => splitPartial({ from: 0, to: 1000 }, { from: 300, to: 300 })).toThrow();
    expect(() => splitPartial({ from: 0, to: 1000 }, { from: 0, to: 1000 })).toThrow(/whole range/);
  });
});

describe('gapAround (minimum length variant)', () => {
  const approved = [
    { from: 0, to: 1000 },
    { from: 1060, to: 2000 },
  ];
  it('returns the gap bounded on both sides', () => {
    expect(gapAround(approved, { from: 1000, to: 1060 }, { from: 0, to: 20000 })).toEqual({
      gap: { from: 1000, to: 1060 },
      boundedBothSides: true,
    });
  });
  it('an open-ended stretch is not bounded on both sides', () => {
    expect(gapAround(approved, { from: 2000, to: 2050 }, { from: 0, to: 20000 })?.boundedBothSides).toBe(false);
  });
  it('null when the target overlaps an approved stretch', () => {
    expect(gapAround(approved, { from: 950, to: 1010 }, { from: 0, to: 20000 })).toBeNull();
  });
});
