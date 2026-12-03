/**
 * Chainage maths. A chainage is a whole number of metres from the start of the road.
 * A Range is half-open [from, to): it includes `from`, excludes `to`, and its length is to - from.
 * All functions are pure so they can be unit tested without a database.
 */
export interface Range {
  from: number;
  to: number;
}

export class ChainageError extends Error {}

/** "12+300" -> 12300. Also accepts a plain number of metres ("12300"). */
export function parseChainage(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input < 0) throw new ChainageError(`Invalid chainage: ${input}`);
    return input;
  }
  const s = input.trim();
  const km = /^(\d{1,4})\+(\d{3})$/.exec(s);
  if (km) return Number(km[1]) * 1000 + Number(km[2]);
  if (/^\d{1,8}$/.test(s)) return Number(s);
  throw new ChainageError(`Invalid chainage "${input}". Use km+metres, for example 12+300.`);
}

/** 12300 -> "12+300" */
export function formatChainage(m: number): string {
  const km = Math.floor(m / 1000);
  const rest = m - km * 1000;
  return `${km}+${String(rest).padStart(3, '0')}`;
}

export function formatRange(r: Range): string {
  return `${formatChainage(r.from)} to ${formatChainage(r.to)}`;
}

export function formatRanges(rs: Range[]): string {
  return rs.map(formatRange).join(', ');
}

export function length(r: Range): number {
  return Math.max(0, r.to - r.from);
}

export function isValid(r: Range): boolean {
  return Number.isInteger(r.from) && Number.isInteger(r.to) && r.from >= 0 && r.to > r.from;
}

export function overlaps(a: Range, b: Range): boolean {
  return a.from < b.to && b.from < a.to;
}

/** Sorts and merges overlapping or touching ranges into the smallest set of disjoint ranges. */
export function union(ranges: Range[]): Range[] {
  const sorted = ranges.filter((r) => r.to > r.from).sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else out.push({ from: r.from, to: r.to });
  }
  return out;
}

/** Total length in metres, counting overlaps once. */
export function totalLength(ranges: Range[]): number {
  return union(ranges).reduce((sum, r) => sum + length(r), 0);
}

/** Parts of `base` not covered by any of `cuts` (the "missing stretches"). */
export function subtract(base: Range, cuts: Range[]): Range[] {
  let pieces: Range[] = [{ from: base.from, to: base.to }];
  for (const c of union(cuts)) {
    const next: Range[] = [];
    for (const p of pieces) {
      if (!overlaps(p, c)) {
        next.push(p);
        continue;
      }
      if (c.from > p.from) next.push({ from: p.from, to: c.from });
      if (c.to < p.to) next.push({ from: c.to, to: p.to });
    }
    pieces = next;
  }
  return pieces;
}

export function intersect(a: Range[], b: Range[]): Range[] {
  const out: Range[] = [];
  for (const x of union(a)) {
    for (const y of union(b)) {
      const from = Math.max(x.from, y.from);
      const to = Math.min(x.to, y.to);
      if (to > from) out.push({ from, to });
    }
  }
  return union(out);
}

export function covers(ranges: Range[], target: Range): boolean {
  return subtract(target, ranges).length === 0;
}

export function contains(outer: Range, inner: Range): boolean {
  return inner.from >= outer.from && inner.to <= outer.to;
}

/**
 * Partial approval: approve `approved` (a sub-range of `original`) and reject the rest.
 * Returns the rejected pieces (one or two), which become new revisions.
 */
export function splitPartial(original: Range, approved: Range): { approved: Range; rejected: Range[] } {
  if (!isValid(approved)) throw new ChainageError('The approved part must have a positive length.');
  if (!contains(original, approved)) {
    throw new ChainageError(`The approved part must lie inside ${formatRange(original)}.`);
  }
  const rejected = subtract(original, [approved]);
  if (rejected.length === 0) {
    throw new ChainageError('The approved part covers the whole range; use Approve instead.');
  }
  return { approved: { ...approved }, rejected };
}

/**
 * The uncovered gap that contains `target`, if `target` lies entirely in one gap
 * between `ranges` inside `bounds`. Also says whether both ends of the gap touch a range.
 */
export function gapAround(
  ranges: Range[],
  target: Range,
  bounds: Range,
): { gap: Range; boundedBothSides: boolean } | null {
  const merged = union(ranges);
  if (merged.some((r) => overlaps(r, target))) return null;
  let from = bounds.from;
  let to = bounds.to;
  let leftTouch = false;
  let rightTouch = false;
  for (const r of merged) {
    if (r.to <= target.from && r.to >= from) {
      from = r.to;
      leftTouch = true;
    }
    if (r.from >= target.to && r.from <= to) {
      to = r.from;
      rightTouch = true;
    }
  }
  return { gap: { from, to }, boundedBothSides: leftTouch && rightTouch };
}
