/**
 * Single source of "now" for every rule (48 h overdue, 30-day stuck, curing time).
 * In demo mode an admin can move it forward to show time-based rules without waiting.
 */
let offsetMs = 0;

export const clock = {
  now(): Date {
    return new Date(Date.now() + offsetMs);
  },
  set(at: Date): void {
    offsetMs = at.getTime() - Date.now();
  },
  reset(): void {
    offsetMs = 0;
  },
  offsetMs(): number {
    return offsetMs;
  },
};

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
