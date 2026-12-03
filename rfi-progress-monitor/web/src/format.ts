import type { Status } from './api';

export function ch(m: number): string {
  const km = Math.floor(m / 1000);
  return `${km}+${String(m - km * 1000).padStart(3, '0')}`;
}

export function chRange(from: number, to: number): string {
  return `${ch(from)} – ${ch(to)}`;
}

/** Accepts "12+300" or plain metres. Returns null when invalid. */
export function parseCh(s: string): number | null {
  const t = s.trim();
  const m = /^(\d{1,4})\+(\d{3})$/.exec(t);
  if (m) return Number(m[1]) * 1000 + Number(m[2]);
  if (/^\d{1,8}$/.test(t)) return Number(t);
  return null;
}

export function dt(v: string | null | undefined): string {
  if (!v) return '—';
  return new Date(v).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function dateOnly(v: string | Date): string {
  return new Date(v).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' });
}

export const STATUS_LABEL: Record<Status, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  SCHEDULED: 'Scheduled',
  INSPECTED: 'Inspected',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PARTLY_APPROVED: 'Partly approved',
  REVOKED: 'Revoked',
};

export const ACTION_LABEL: Record<string, string> = {
  create: 'Created',
  edit: 'Edited',
  submit: 'Submitted',
  schedule: 'Scheduled inspection',
  inspect: 'Inspected',
  approve: 'Approved',
  reject: 'Rejected',
  partly_approve: 'Partly approved',
  revoke: 'Revoked approval',
  revise: 'Revised',
  create_revision: 'Created as revision',
  create_from_partial_rejection: 'Created from rejected part',
  flag_at_risk: 'Flagged at risk',
  clear_at_risk: 'At-risk flag cleared',
};

export const ROLE_LABEL = { admin: 'Admin', contractor: 'Contractor', engineer: 'Engineer', pm: 'Project manager' } as const;
