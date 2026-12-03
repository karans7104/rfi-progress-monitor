import { clock } from '../clock.js';
import type { Db, Q } from '../db/index.js';
import { type Range, ChainageError, formatChainage, formatRanges, parseChainage, splitPartial } from '../domain/chainage.js';
import { type RfiFact, computeAtRisk } from '../domain/progress.js';
import {
  checkLayerRule,
  checkMinLength,
  checkNoOverlap,
  checkWithinPackage,
  formatIst,
  type RuleResult,
} from '../domain/rules.js';
import {
  type Action,
  APPROVED_STATUSES,
  HOLDS_RANGE,
  type Status,
  availableActions,
  checkTransition,
  isAction,
} from '../domain/stateMachine.js';
import { AppError, badRequest, conflict, forbidden, notFound, ruleViolation } from '../errors.js';
import {
  type Actor,
  type AuthUser,
  accessiblePackageIds,
  actorOf,
  assertPackageAccess,
  audit,
  diff,
  getMinLength,
  getPackage,
  getVariants,
  layersInOrder,
  SYSTEM,
} from './common.js';

export interface RfiRow {
  id: number;
  rfi_number: string;
  revision: number;
  package_id: number;
  layer_id: number;
  from_m: number;
  to_m: number;
  requested_from_m: number;
  requested_to_m: number;
  status: Status;
  description: string;
  created_by: number;
  submitted_at: Date | null;
  scheduled_for: Date | null;
  scheduled_by: number | null;
  inspected_at: Date | null;
  inspected_by: number | null;
  inspection_notes: string | null;
  decided_at: Date | null;
  decided_by: number | null;
  decision_reason: string | null;
  revoked_at: Date | null;
  revoked_by: number | null;
  revoke_reason: string | null;
  at_risk: boolean;
  at_risk_reason: string | null;
  parent_id: number | null;
  superseded_by: number | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  // joined
  package_code?: string;
  layer_code?: string;
  layer_name?: string;
  created_by_name?: string;
  decided_by_name?: string | null;
}

const SELECT_RFI = `
  SELECT r.*, p.code AS package_code, l.code AS layer_code, l.name AS layer_name,
         cu.name AS created_by_name, du.name AS decided_by_name
  FROM rfis r
  JOIN packages p ON p.id = r.package_id
  JOIN layers l ON l.id = r.layer_id
  JOIN users cu ON cu.id = r.created_by
  LEFT JOIN users du ON du.id = r.decided_by`;

export const displayNumber = (r: { rfi_number: string; revision: number }) =>
  r.revision > 0 ? `${r.rfi_number}/R${r.revision}` : r.rfi_number;

const OVERDUE_HOURS = 48;

export function toDto(r: RfiRow, now = clock.now()) {
  const waitingHours =
    (r.status === 'SUBMITTED' || r.status === 'SCHEDULED') && r.submitted_at
      ? Math.floor((now.getTime() - new Date(r.submitted_at).getTime()) / 3600_000)
      : null;
  return {
    id: r.id,
    number: displayNumber(r),
    rfiNumber: r.rfi_number,
    revision: r.revision,
    packageId: r.package_id,
    packageCode: r.package_code,
    layerId: r.layer_id,
    layerCode: r.layer_code,
    layerName: r.layer_name,
    from: r.from_m,
    to: r.to_m,
    fromChainage: formatChainage(r.from_m),
    toChainage: formatChainage(r.to_m),
    lengthM: r.to_m - r.from_m,
    requestedFrom: r.requested_from_m,
    requestedTo: r.requested_to_m,
    status: r.status,
    description: r.description,
    createdById: r.created_by,
    createdByName: r.created_by_name,
    submittedAt: r.submitted_at,
    scheduledFor: r.scheduled_for,
    inspectedAt: r.inspected_at,
    inspectionNotes: r.inspection_notes,
    decidedAt: r.decided_at,
    decidedByName: r.decided_by_name ?? null,
    decisionReason: r.decision_reason,
    revokedAt: r.revoked_at,
    revokeReason: r.revoke_reason,
    atRisk: r.at_risk,
    atRiskReason: r.at_risk_reason,
    parentId: r.parent_id,
    supersededBy: r.superseded_by,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    waitingHours,
    overdue: waitingHours !== null && waitingHours > OVERDUE_HOURS,
  };
}
export type RfiDto = ReturnType<typeof toDto>;

function parseRange(from: unknown, to: unknown): Range {
  try {
    return { from: parseChainage(from as string), to: parseChainage(to as string) };
  } catch (e) {
    if (e instanceof ChainageError) throw badRequest(e.message);
    throw e;
  }
}

function enforce(result: RuleResult, prefix = '') {
  if (!result.ok) {
    throw ruleViolation(result.code, prefix + result.message, {
      stretches: result.stretches.map((s) => ({ ...s, label: formatRanges([s]) })),
    });
  }
}

/**
 * Every rule that decides whether an RFI may be raised / submitted on a range.
 * Order: inside package -> minimum length (D) -> layer below approved -> curing (A) -> no overlap.
 */
async function validateRange(
  q: Q,
  args: { packageId: number; layerId: number; range: Range; excludeId?: number; checkOverlap: boolean; now: Date },
) {
  const { packageId, layerId, range, excludeId, checkOverlap, now } = args;
  const pkg = await getPackage(q, packageId);
  const bounds = { from: pkg.start_m, to: pkg.end_m };
  enforce(checkWithinPackage(range, bounds, pkg.code));

  const variants = await getVariants(q);
  const layers = await layersInOrder(q);
  const idx = layers.findIndex((l) => l.id === layerId);
  if (idx < 0) throw badRequest('Unknown layer');
  const layer = layers[idx];
  const lower = idx > 0 ? layers[idx - 1] : null;

  if (variants.includes('D')) {
    const { rows } = await q.query<{ from_m: number; to_m: number }>(
      `SELECT from_m, to_m FROM rfis WHERE package_id = $1 AND layer_id = $2 AND status = ANY($3)`,
      [packageId, layerId, APPROVED_STATUSES],
    );
    enforce(
      checkMinLength({
        target: range,
        sameLayerApproved: rows.map((r) => ({ from: r.from_m, to: r.to_m })),
        bounds,
        minLength: await getMinLength(q),
      }),
    );
  }

  if (lower) {
    const { rows } = await q.query<{ from_m: number; to_m: number; decided_at: Date }>(
      `SELECT from_m, to_m, decided_at FROM rfis
       WHERE package_id = $1 AND layer_id = $2 AND status = ANY($3) AND at_risk = false`,
      [packageId, lower.id, APPROVED_STATUSES],
    );
    let curingHours = 0;
    if (variants.includes('A')) {
      const c = await q.query<{ hours: number }>(`SELECT hours FROM curing_times WHERE layer_id = $1`, [lower.id]);
      curingHours = c.rows[0]?.hours ?? 0;
    }
    enforce(
      checkLayerRule({
        target: range,
        layerCode: layer.code,
        lowerLayerCode: lower.code,
        lowerApproved: rows.map((r) => ({ from: r.from_m, to: r.to_m, approvedAt: new Date(r.decided_at) })),
        curingHours,
        now,
      }),
    );
  }

  if (checkOverlap) {
    const { rows } = await q.query<RfiRow>(
      `SELECT * FROM rfis WHERE package_id = $1 AND layer_id = $2 AND status = ANY($3) AND id <> $4`,
      [packageId, layerId, HOLDS_RANGE, excludeId ?? 0],
    );
    enforce(checkNoOverlap(range, rows.map((r) => ({ from: r.from_m, to: r.to_m, number: displayNumber(r) }))));
  }
}

/** Re-check at decision time that the layer below is still approved (it may have been revoked). */
async function assertLowerStillApproved(q: Q, row: RfiRow, range: Range) {
  const layers = await layersInOrder(q);
  const idx = layers.findIndex((l) => l.id === row.layer_id);
  if (idx <= 0) return;
  const { rows } = await q.query<{ from_m: number; to_m: number; decided_at: Date }>(
    `SELECT from_m, to_m, decided_at FROM rfis
     WHERE package_id = $1 AND layer_id = $2 AND status = ANY($3) AND at_risk = false`,
    [row.package_id, layers[idx - 1].id, APPROVED_STATUSES],
  );
  enforce(
    checkLayerRule({
      target: range,
      layerCode: layers[idx].code,
      lowerLayerCode: layers[idx - 1].code,
      lowerApproved: rows.map((r) => ({ from: r.from_m, to: r.to_m, approvedAt: new Date(r.decided_at) })),
      now: clock.now(),
    }),
    'Cannot approve: ',
  );
}

async function nextSeq(q: Q, packageId: number, layerId: number): Promise<number> {
  const { rows } = await q.query<{ last_seq: number }>(
    `INSERT INTO rfi_counters (package_id, layer_id, last_seq) VALUES ($1, $2, 1)
     ON CONFLICT (package_id, layer_id) DO UPDATE SET last_seq = rfi_counters.last_seq + 1
     RETURNING last_seq`,
    [packageId, layerId],
  );
  return rows[0].last_seq;
}

async function nextRevision(q: Q, rfiNumber: string): Promise<number> {
  const { rows } = await q.query<{ max: number }>(
    `SELECT COALESCE(MAX(revision), 0)::int AS max FROM rfis WHERE rfi_number = $1`,
    [rfiNumber],
  );
  return rows[0].max + 1;
}

async function insertRfi(
  q: Q,
  v: {
    rfiNumber: string;
    revision: number;
    packageId: number;
    layerId: number;
    range: Range;
    description: string;
    createdBy: number;
    parentId: number | null;
    now: Date;
  },
): Promise<RfiRow> {
  const { rows } = await q.query<RfiRow>(
    `INSERT INTO rfis (rfi_number, revision, package_id, layer_id, from_m, to_m, requested_from_m, requested_to_m,
                       status, description, created_by, parent_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$5,$6,'DRAFT',$7,$8,$9,$10,$10) RETURNING *`,
    [v.rfiNumber, v.revision, v.packageId, v.layerId, v.range.from, v.range.to, v.description, v.createdBy, v.parentId, v.now],
  );
  return rows[0];
}

const AUDIT_FIELDS = (r: RfiRow) => ({
  number: displayNumber(r),
  status: r.status,
  from_m: r.from_m,
  to_m: r.to_m,
  description: r.description,
});

/** Applies column changes with an optimistic version check and writes one audit row. */
async function updateRfi(
  q: Q,
  before: RfiRow,
  changes: Record<string, unknown>,
  actor: Actor,
  action: string,
  now: Date,
): Promise<RfiRow> {
  const cols = Object.keys(changes);
  const sets = cols.map((c, i) => `${c} = $${i + 1}`);
  const params = [...Object.values(changes), now, before.id, before.version];
  const { rows } = await q.query<RfiRow>(
    `UPDATE rfis SET ${sets.join(', ')}, version = version + 1, updated_at = $${cols.length + 1}
     WHERE id = $${cols.length + 2} AND version = $${cols.length + 3} RETURNING *`,
    params,
  );
  if (!rows[0]) throw await staleError(q, before.id);
  const { oldV, newV } = diff(before as any, changes);
  await audit(q, actor, now, 'rfi', before.id, action, oldV, newV);
  return rows[0];
}

/** Clear message for the engineer who lost a race: who acted, what they did and when. */
async function staleError(q: Q, rfiId: number): Promise<AppError> {
  const { rows } = await q.query<{ user_name: string; action: string; at: Date }>(
    `SELECT user_name, action, at FROM audit_log WHERE entity = 'rfi' AND entity_id = $1 ORDER BY id DESC LIMIT 1`,
    [String(rfiId)],
  );
  const last = rows[0];
  const what = last ? `${last.user_name} already did "${last.action.replace('_', ' ')}" at ${formatIst(new Date(last.at))} IST` : 'Someone else changed it';
  return conflict('STALE_VERSION', `This RFI was changed while you were looking at it: ${what}. Your action was not applied. Reload to see the latest.`);
}

async function lockRfi(q: Q, user: AuthUser, id: number): Promise<RfiRow> {
  const { rows } = await q.query<RfiRow>(`SELECT * FROM rfis WHERE id = $1 FOR UPDATE`, [id]);
  const row = rows[0];
  if (!row) throw notFound('RFI not found');
  const ids = await accessiblePackageIds(q, user);
  if (ids !== 'all' && !ids.includes(row.package_id)) throw notFound('RFI not found');
  return row;
}

// ------------------------------------------------------------------ public API

export interface CreateRfiInput {
  packageId: number;
  layerId: number;
  from: string | number;
  to: string | number;
  description?: string;
  submit?: boolean;
}

export async function createRfi(db: Db, user: AuthUser, input: CreateRfiInput): Promise<RfiDto> {
  if (user.role !== 'contractor') throw forbidden('Only a contractor can raise an RFI.');
  const range = parseRange(input.from, input.to);
  const id = await db.tx(async (q) => {
    await assertPackageAccess(q, user, input.packageId);
    const now = clock.now();
    await validateRange(q, { packageId: input.packageId, layerId: input.layerId, range, checkOverlap: !!input.submit, now });
    const pkg = await getPackage(q, input.packageId);
    const { rows: lr } = await q.query<{ code: string }>(`SELECT code FROM layers WHERE id = $1`, [input.layerId]);
    const seq = await nextSeq(q, input.packageId, input.layerId);
    const rfiNumber = `${pkg.code}/${lr[0].code}/${String(seq).padStart(4, '0')}`;
    const row = await insertRfi(q, {
      rfiNumber,
      revision: 0,
      packageId: input.packageId,
      layerId: input.layerId,
      range,
      description: (input.description ?? '').trim(),
      createdBy: user.id,
      parentId: null,
      now,
    });
    await audit(q, actorOf(user), now, 'rfi', row.id, 'create', null, AUDIT_FIELDS(row));
    if (input.submit) {
      await updateRfi(q, row, { status: 'SUBMITTED', submitted_at: now }, actorOf(user), 'submit', now);
    }
    return row.id;
  });
  return getRfi(db, user, id).then((r) => r.rfi);
}

export async function editDraft(
  db: Db,
  user: AuthUser,
  id: number,
  input: { from?: string | number; to?: string | number; description?: string; version: number },
): Promise<RfiDto> {
  await db.tx(async (q) => {
    const row = await lockRfi(q, user, id);
    if (user.role !== 'contractor') throw forbidden('Only the contractor can edit an RFI.');
    if (row.version !== input.version) throw await staleError(q, id);
    if (row.status !== 'DRAFT') throw conflict('NOT_DRAFT', 'Only a draft RFI can be edited.');
    const range = parseRange(input.from ?? row.from_m, input.to ?? row.to_m);
    const now = clock.now();
    await validateRange(q, { packageId: row.package_id, layerId: row.layer_id, range, excludeId: id, checkOverlap: false, now });
    await updateRfi(
      q,
      row,
      {
        from_m: range.from,
        to_m: range.to,
        requested_from_m: range.from,
        requested_to_m: range.to,
        description: (input.description ?? row.description).trim(),
      },
      actorOf(user),
      'edit',
      now,
    );
  });
  return getRfi(db, user, id).then((r) => r.rfi);
}

export interface ActionInput {
  version: number;
  scheduledFor?: string;
  notes?: string;
  reason?: string;
  remarks?: string;
  approvedFrom?: string | number;
  approvedTo?: string | number;
}

/** Runs one state-machine action. Returns the id of the RFI to show next (a new revision for `revise`). */
export async function performAction(db: Db, user: AuthUser, id: number, action: string, input: ActionInput): Promise<number> {
  if (!isAction(action)) throw badRequest(`Unknown action "${action}"`);
  if (typeof input?.version !== 'number') throw badRequest('version is required (send the version you last saw).');

  return db.tx(async (q) => {
    // Row lock: a second engineer acting at the same moment waits here, then sees the new version.
    const row = await lockRfi(q, user, id);
    if (row.version !== input.version) throw await staleError(q, id);

    const variants = await getVariants(q);
    const check = checkTransition(action, row.status, user.role, variants);
    if (!check.ok) throw new AppError(check.status, check.code, check.reason);

    const now = clock.now();
    const actor = actorOf(user);
    const reason = (input.reason ?? '').trim();
    const needReason = (what: string) => {
      if (reason.length < 3) throw badRequest(`A reason is required to ${what}.`);
    };

    switch (action as Action) {
      case 'submit': {
        await validateRange(q, {
          packageId: row.package_id,
          layerId: row.layer_id,
          range: { from: row.from_m, to: row.to_m },
          excludeId: row.id,
          checkOverlap: true,
          now,
        });
        await updateRfi(q, row, { status: 'SUBMITTED', submitted_at: now }, actor, 'submit', now);
        return row.id;
      }
      case 'schedule': {
        const when = input.scheduledFor ? new Date(input.scheduledFor) : null;
        if (!when || Number.isNaN(when.getTime())) throw badRequest('Pick a date and time for the inspection.');
        await updateRfi(q, row, { status: 'SCHEDULED', scheduled_for: when, scheduled_by: user.id }, actor, 'schedule', now);
        return row.id;
      }
      case 'inspect': {
        await updateRfi(
          q,
          row,
          { status: 'INSPECTED', inspected_at: now, inspected_by: user.id, inspection_notes: (input.notes ?? '').trim() || null },
          actor,
          'inspect',
          now,
        );
        return row.id;
      }
      case 'approve': {
        await assertLowerStillApproved(q, row, { from: row.from_m, to: row.to_m });
        await updateRfi(
          q,
          row,
          { status: 'APPROVED', decided_at: now, decided_by: user.id, decision_reason: (input.remarks ?? '').trim() || null },
          actor,
          'approve',
          now,
        );
        await recomputeAtRisk(q, row.package_id, SYSTEM, now);
        return row.id;
      }
      case 'reject': {
        needReason('reject');
        await updateRfi(q, row, { status: 'REJECTED', decided_at: now, decided_by: user.id, decision_reason: reason }, actor, 'reject', now);
        return row.id;
      }
      case 'partly_approve': {
        needReason('reject the rest of the range');
        const approved = parseRange(input.approvedFrom, input.approvedTo);
        let split;
        try {
          split = splitPartial({ from: row.from_m, to: row.to_m }, approved);
        } catch (e) {
          if (e instanceof ChainageError) throw badRequest(e.message);
          throw e;
        }
        await assertLowerStillApproved(q, row, split.approved);
        await updateRfi(
          q,
          row,
          {
            status: 'PARTLY_APPROVED',
            from_m: split.approved.from,
            to_m: split.approved.to,
            decided_at: now,
            decided_by: user.id,
            decision_reason: reason,
          },
          actor,
          'partly_approve',
          now,
        );
        // The rejected part(s) become new revisions for the contractor to correct and resubmit.
        for (const piece of split.rejected) {
          const rev = await nextRevision(q, row.rfi_number);
          const child = await insertRfi(q, {
            rfiNumber: row.rfi_number,
            revision: rev,
            packageId: row.package_id,
            layerId: row.layer_id,
            range: piece,
            description: row.description,
            createdBy: row.created_by,
            parentId: row.id,
            now,
          });
          await audit(q, actor, now, 'rfi', child.id, 'create_from_partial_rejection', null, {
            ...AUDIT_FIELDS(child),
            parent: displayNumber(row),
            reason,
          });
        }
        await recomputeAtRisk(q, row.package_id, SYSTEM, now);
        return row.id;
      }
      case 'revoke': {
        needReason('revoke an approval');
        await updateRfi(
          q,
          row,
          { status: 'REVOKED', revoked_at: now, revoked_by: user.id, revoke_reason: reason },
          actor,
          'revoke',
          now,
        );
        await recomputeAtRisk(q, row.package_id, SYSTEM, now);
        return row.id;
      }
      case 'revise': {
        if (row.superseded_by) throw conflict('ALREADY_REVISED', 'This RFI already has a newer revision.');
        const rev = await nextRevision(q, row.rfi_number);
        const child = await insertRfi(q, {
          rfiNumber: row.rfi_number,
          revision: rev,
          packageId: row.package_id,
          layerId: row.layer_id,
          range: { from: row.from_m, to: row.to_m },
          description: row.description,
          createdBy: user.id,
          parentId: row.id,
          now,
        });
        await audit(q, actor, now, 'rfi', child.id, 'create_revision', null, { ...AUDIT_FIELDS(child), parent: displayNumber(row) });
        await updateRfi(q, row, { superseded_by: child.id }, actor, 'revise', now);
        return child.id;
      }
    }
  });
}

export async function loadFacts(q: Q, packageId: number): Promise<RfiFact[]> {
  const { rows } = await q.query<RfiRow>(`SELECT * FROM rfis WHERE package_id = $1`, [packageId]);
  return rows.map((r) => ({
    id: r.id,
    number: displayNumber(r),
    layerId: r.layer_id,
    from: r.from_m,
    to: r.to_m,
    status: r.status,
    atRisk: r.at_risk,
    decidedAt: r.decided_at ? new Date(r.decided_at) : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
    submittedAt: r.submitted_at ? new Date(r.submitted_at) : null,
  }));
}

/** Variant B: flag (or clear) "at risk" on every RFI whose layer below is no longer soundly approved. */
export async function recomputeAtRisk(q: Q, packageId: number, actor: Actor, now: Date) {
  if (!(await getVariants(q)).includes('B')) return;
  const layers = await layersInOrder(q);
  const facts = await loadFacts(q, packageId);
  const missing = computeAtRisk(
    layers.map((l) => l.id),
    facts,
  );
  for (const f of facts) {
    const gaps = missing.get(f.id);
    if (!gaps) continue;
    const shouldBe = gaps.length > 0;
    if (shouldBe === f.atRisk) continue;
    const idx = layers.findIndex((l) => l.id === f.layerId);
    const reason = shouldBe ? `${layers[idx - 1].code} below is no longer approved on ${formatRanges(gaps)}` : null;
    const { rows } = await q.query<RfiRow>(
      `UPDATE rfis SET at_risk = $1, at_risk_reason = $2, version = version + 1, updated_at = $3 WHERE id = $4 RETURNING *`,
      [shouldBe, reason, now, f.id],
    );
    await audit(
      q,
      actor,
      now,
      'rfi',
      f.id,
      shouldBe ? 'flag_at_risk' : 'clear_at_risk',
      { at_risk: f.atRisk },
      { at_risk: rows[0].at_risk, at_risk_reason: reason },
    );
  }
}

export async function getRfi(db: Db | Q, user: AuthUser, id: number) {
  const { rows } = await db.query<RfiRow>(`${SELECT_RFI} WHERE r.id = $1`, [id]);
  const row = rows[0];
  if (!row) throw notFound('RFI not found');
  const ids = await accessiblePackageIds(db, user);
  if (ids !== 'all' && !ids.includes(row.package_id)) throw notFound('RFI not found');

  const family = await db.query<RfiRow>(`${SELECT_RFI} WHERE r.rfi_number = $1 ORDER BY r.revision`, [row.rfi_number]);
  const history = await db.query(
    `SELECT id, at, user_name, action, old_value, new_value FROM audit_log
     WHERE entity = 'rfi' AND entity_id = $1 ORDER BY id`,
    [String(id)],
  );
  const parent = row.parent_id ? family.rows.find((f) => f.id === row.parent_id) : undefined;
  const variants = await getVariants(db);
  let actions = availableActions(row.status, user.role, variants);
  if (row.superseded_by) actions = actions.filter((a) => a !== 'revise');
  const now = clock.now();
  return {
    rfi: toDto(row, now),
    parent: parent ? { id: parent.id, number: displayNumber(parent), status: parent.status, reason: parent.decision_reason } : null,
    family: family.rows.map((f) => toDto(f, now)),
    history: history.rows,
    actions,
    canEdit: user.role === 'contractor' && row.status === 'DRAFT',
  };
}

export async function listRfis(
  db: Db,
  user: AuthUser,
  filter: { packageId?: number; layerId?: number; status?: string; overdue?: boolean },
): Promise<RfiDto[]> {
  const ids = await accessiblePackageIds(db, user);
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids !== 'all') {
    params.push(ids);
    where.push(`r.package_id = ANY($${params.length})`);
  }
  if (filter.packageId) {
    params.push(filter.packageId);
    where.push(`r.package_id = $${params.length}`);
  }
  if (filter.layerId) {
    params.push(filter.layerId);
    where.push(`r.layer_id = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status.split(','));
    where.push(`r.status = ANY($${params.length})`);
  }
  const { rows } = await db.query<RfiRow>(
    `${SELECT_RFI} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.updated_at DESC LIMIT 500`,
    params,
  );
  const now = clock.now();
  const out = rows.map((r) => toDto(r, now));
  return filter.overdue ? out.filter((r) => r.overdue) : out;
}
