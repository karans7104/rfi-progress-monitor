/**
 * RFI state machine. The server is the only authority: every transition is checked here,
 * whatever the UI sends.
 *
 *   DRAFT -> SUBMITTED -> SCHEDULED -> INSPECTED -> APPROVED | REJECTED | PARTLY_APPROVED
 *   APPROVED | PARTLY_APPROVED -> REVOKED          (variant B only)
 *   REJECTED --(revise)--> new revision Rn in DRAFT (the old row stays REJECTED for history)
 */
export const STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'SCHEDULED',
  'INSPECTED',
  'APPROVED',
  'REJECTED',
  'PARTLY_APPROVED',
  'REVOKED',
] as const;
export type Status = (typeof STATUSES)[number];

export type Role = 'admin' | 'contractor' | 'engineer' | 'pm';

export type Action =
  | 'submit'
  | 'schedule'
  | 'inspect'
  | 'approve'
  | 'reject'
  | 'partly_approve'
  | 'revoke'
  | 'revise';

export type Variant = 'A' | 'B' | 'D';

interface TransitionRule {
  from: Status[];
  /** Status the RFI moves to. For `revise` the old RFI keeps its status and a new revision is created. */
  to: Status | null;
  roles: Role[];
  variant?: Variant;
  label: string;
}

export const TRANSITIONS: Record<Action, TransitionRule> = {
  submit: { from: ['DRAFT'], to: 'SUBMITTED', roles: ['contractor'], label: 'submit' },
  schedule: { from: ['SUBMITTED'], to: 'SCHEDULED', roles: ['engineer'], label: 'schedule' },
  inspect: { from: ['SCHEDULED'], to: 'INSPECTED', roles: ['engineer'], label: 'mark as inspected' },
  approve: { from: ['INSPECTED'], to: 'APPROVED', roles: ['engineer'], label: 'approve' },
  reject: { from: ['INSPECTED'], to: 'REJECTED', roles: ['engineer'], label: 'reject' },
  partly_approve: { from: ['INSPECTED'], to: 'PARTLY_APPROVED', roles: ['engineer'], label: 'partly approve' },
  revoke: { from: ['APPROVED', 'PARTLY_APPROVED'], to: 'REVOKED', roles: ['engineer'], variant: 'B', label: 'revoke' },
  revise: { from: ['REJECTED'], to: null, roles: ['contractor'], label: 'revise' },
};

/** Statuses that occupy chainage (used by the no-overlap rule). */
export const HOLDS_RANGE: Status[] = ['SUBMITTED', 'SCHEDULED', 'INSPECTED', 'APPROVED', 'PARTLY_APPROVED'];
export const UNDER_INSPECTION: Status[] = ['SUBMITTED', 'SCHEDULED', 'INSPECTED'];
export const APPROVED_STATUSES: Status[] = ['APPROVED', 'PARTLY_APPROVED'];

export type TransitionCheck =
  | { ok: true; to: Status | null }
  | { ok: false; status: 403 | 409 | 422; code: string; reason: string };

export function isAction(a: string): a is Action {
  return a in TRANSITIONS;
}

export function checkTransition(
  action: Action,
  current: Status,
  role: Role,
  enabledVariants: Variant[] = [],
): TransitionCheck {
  const rule = TRANSITIONS[action];
  if (rule.variant && !enabledVariants.includes(rule.variant)) {
    return {
      ok: false,
      status: 422,
      code: 'VARIANT_DISABLED',
      reason: `"${rule.label}" is only available when variant ${rule.variant} is switched on.`,
    };
  }
  if (!rule.roles.includes(role)) {
    return {
      ok: false,
      status: 403,
      code: 'WRONG_ROLE',
      reason: `Only a ${rule.roles.join(' or ')} can ${rule.label} an RFI (you are ${article(role)} ${role}).`,
    };
  }
  if (!rule.from.includes(current)) {
    return {
      ok: false,
      status: 409,
      code: 'INVALID_TRANSITION',
      reason: `Cannot ${rule.label} an RFI that is ${pretty(current)}. Allowed only when it is ${rule.from
        .map(pretty)
        .join(' or ')}.`,
    };
  }
  return { ok: true, to: rule.to };
}

/** Actions a given role could take on an RFI in a given status (drives the UI buttons). */
export function availableActions(current: Status, role: Role, enabledVariants: Variant[] = []): Action[] {
  return (Object.keys(TRANSITIONS) as Action[]).filter((a) => checkTransition(a, current, role, enabledVariants).ok);
}

export function pretty(s: Status): string {
  return s.replace('_', ' ').toLowerCase();
}

function article(word: string) {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}
