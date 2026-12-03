import { describe, expect, it } from 'vitest';
import { type Action, type Role, type Status, STATUSES, TRANSITIONS, availableActions, checkTransition } from '../src/domain/stateMachine.js';

const ALL_ROLES: Role[] = ['admin', 'contractor', 'engineer', 'pm'];

describe('state machine', () => {
  it('allows exactly the documented happy path', () => {
    const path: Array<[Action, Status, Role, Status]> = [
      ['submit', 'DRAFT', 'contractor', 'SUBMITTED'],
      ['schedule', 'SUBMITTED', 'engineer', 'SCHEDULED'],
      ['inspect', 'SCHEDULED', 'engineer', 'INSPECTED'],
      ['approve', 'INSPECTED', 'engineer', 'APPROVED'],
    ];
    for (const [action, from, role, to] of path) {
      expect(checkTransition(action, from, role)).toEqual({ ok: true, to });
    }
    expect(checkTransition('reject', 'INSPECTED', 'engineer')).toEqual({ ok: true, to: 'REJECTED' });
    expect(checkTransition('partly_approve', 'INSPECTED', 'engineer')).toEqual({ ok: true, to: 'PARTLY_APPROVED' });
    expect(checkTransition('revise', 'REJECTED', 'contractor')).toEqual({ ok: true, to: null });
  });

  it('refuses skipping steps, with a reason', () => {
    const r = checkTransition('approve', 'SUBMITTED', 'engineer');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(409);
      expect(r.reason).toMatch(/Cannot approve an RFI that is submitted/);
    }
    expect(checkTransition('inspect', 'SUBMITTED', 'engineer').ok).toBe(false);
    expect(checkTransition('submit', 'APPROVED', 'contractor').ok).toBe(false);
    expect(checkTransition('approve', 'APPROVED', 'engineer').ok).toBe(false); // no double approval
    expect(checkTransition('reject', 'REJECTED', 'engineer').ok).toBe(false);
  });

  it('refuses the wrong role, with 403', () => {
    const r = checkTransition('approve', 'INSPECTED', 'contractor');
    expect(r).toMatchObject({ ok: false, status: 403, code: 'WRONG_ROLE' });
    expect(checkTransition('submit', 'DRAFT', 'engineer')).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition('approve', 'INSPECTED', 'admin')).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition('approve', 'INSPECTED', 'pm')).toMatchObject({ ok: false, status: 403 });
  });

  it('every (action, status, role) combination outside the table is refused', () => {
    for (const action of Object.keys(TRANSITIONS) as Action[]) {
      for (const status of STATUSES) {
        for (const role of ALL_ROLES) {
          const rule = TRANSITIONS[action];
          const expected = rule.from.includes(status) && rule.roles.includes(role) && !rule.variant;
          expect(checkTransition(action, status, role).ok, `${action} ${status} ${role}`).toBe(expected);
        }
      }
    }
  });

  it('revoke only exists with variant B', () => {
    expect(checkTransition('revoke', 'APPROVED', 'engineer')).toMatchObject({ ok: false, code: 'VARIANT_DISABLED' });
    expect(checkTransition('revoke', 'APPROVED', 'engineer', ['B'])).toEqual({ ok: true, to: 'REVOKED' });
    expect(checkTransition('revoke', 'PARTLY_APPROVED', 'engineer', ['B']).ok).toBe(true);
    expect(checkTransition('revoke', 'INSPECTED', 'engineer', ['B']).ok).toBe(false);
  });

  it('lists available actions for the UI', () => {
    expect(availableActions('INSPECTED', 'engineer')).toEqual(['approve', 'reject', 'partly_approve']);
    expect(availableActions('INSPECTED', 'contractor')).toEqual([]);
    expect(availableActions('REJECTED', 'contractor')).toEqual(['revise']);
  });
});
