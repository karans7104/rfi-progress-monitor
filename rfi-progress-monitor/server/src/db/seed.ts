/**
 * Sample data. The history is replayed through the real services with the clock moved back in time,
 * so every seeded RFI obeyed the same rules a live one would, and the audit trail is complete.
 *
 * PKG-1 is set up exactly for the panel scenario: GSB approved on 10+000–10+500 and 10+700–11+000,
 * nothing approved for WMM anywhere.
 */
import bcrypt from 'bcryptjs';
import { clock, DAY, HOUR } from '../clock.js';
import { config } from '../config.js';
import type { Db } from './index.js';
import type { AuthUser } from '../services/common.js';
import { createRfi, performAction } from '../services/rfiService.js';
import { uploadPlan } from '../services/progressService.js';

export const DEMO_PASSWORD = 'demo123';

const LAYERS = [
  { code: 'EMB', name: 'Embankment', curing: 24 },
  { code: 'SG', name: 'Subgrade', curing: 24 },
  { code: 'GSB', name: 'Granular Sub-Base', curing: 24 },
  { code: 'WMM', name: 'Wet Mix Macadam', curing: 48 },
  { code: 'DBM', name: 'Dense Bituminous Macadam', curing: 72 },
  { code: 'BC', name: 'Bituminous Concrete', curing: 0 },
];

const USERS = [
  { username: 'admin', name: 'Asha Verma (Admin)', role: 'admin', company: null },
  { username: 'pm', name: 'Meera Iyer (Project Manager)', role: 'pm', company: null },
  { username: 'eng1', name: 'Ravi Kumar', role: 'engineer', company: null },
  { username: 'eng2', name: 'Anita Sharma', role: 'engineer', company: null },
  { username: 'eng3', name: 'Suresh Patel', role: 'engineer', company: null },
  { username: 'apex', name: 'Vikram Singh (Apex Infra)', role: 'contractor', company: 'Apex Infra Pvt Ltd' },
  { username: 'buildright', name: 'Karan Mehta (BuildRight)', role: 'contractor', company: 'BuildRight Constructions' },
] as const;

const PACKAGES = [
  { code: 'PKG-1', name: 'Package 1 – Rampur to Sitapur', company: 'Apex Infra Pvt Ltd', engineers: ['eng1', 'eng2'] },
  { code: 'PKG-2', name: 'Package 2 – Sitapur to Lakhpur', company: 'BuildRight Constructions', engineers: ['eng3'] },
];

type Outcome = 'approve' | 'reject' | 'partial' | 'submitted' | 'scheduled' | 'draft';
interface Step {
  pkg: string;
  layer: string;
  from: number;
  to: number;
  daysAgo: number;
  outcome: Outcome;
  partialTo?: number;
  reason?: string;
}

const HISTORY: Step[] = [
  // ---- PKG-1 (Apex Infra) — panel scenario lives here
  { pkg: 'PKG-1', layer: 'EMB', from: 0, to: 5000, daysAgo: 150, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'EMB', from: 5000, to: 12000, daysAgo: 130, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'SG', from: 0, to: 5000, daysAgo: 120, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'EMB', from: 12000, to: 16000, daysAgo: 70, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'SG', from: 5000, to: 11000, daysAgo: 60, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'GSB', from: 0, to: 4000, daysAgo: 50, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'SG', from: 11000, to: 13000, daysAgo: 45, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'GSB', from: 10000, to: 10500, daysAgo: 40, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'GSB', from: 10700, to: 11000, daysAgo: 38, outcome: 'approve' },
  { pkg: 'PKG-1', layer: 'GSB', from: 10500, to: 10700, daysAgo: 36, outcome: 'reject', reason: 'Field density 94% against 98% required' },
  { pkg: 'PKG-1', layer: 'GSB', from: 6000, to: 7000, daysAgo: 4, outcome: 'submitted' },
  { pkg: 'PKG-1', layer: 'SG', from: 13000, to: 14000, daysAgo: 1, outcome: 'scheduled' },
  { pkg: 'PKG-1', layer: 'EMB', from: 16000, to: 17000, daysAgo: 0.5, outcome: 'draft' },
  // ---- PKG-2 (BuildRight) — further along, shows WMM / DBM and a partial approval
  { pkg: 'PKG-2', layer: 'EMB', from: 0, to: 8000, daysAgo: 160, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'EMB', from: 8000, to: 14000, daysAgo: 125, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'SG', from: 0, to: 8000, daysAgo: 110, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'SG', from: 8000, to: 12000, daysAgo: 80, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'GSB', from: 0, to: 6000, daysAgo: 75, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'GSB', from: 6000, to: 9000, daysAgo: 55, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'WMM', from: 0, to: 4000, daysAgo: 45, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'WMM', from: 4000, to: 6000, daysAgo: 25, outcome: 'partial', partialTo: 5200, reason: 'Camber out of tolerance beyond 5+200' },
  { pkg: 'PKG-2', layer: 'DBM', from: 0, to: 3000, daysAgo: 15, outcome: 'approve' },
  { pkg: 'PKG-2', layer: 'DBM', from: 3000, to: 4000, daysAgo: 3, outcome: 'scheduled' },
];

/** Planned km per month, months relative to the current month (-5 = five months ago). */
const PLANS: Record<string, Record<string, number[]>> = {
  //            M-5 M-4 M-3 M-2 M-1  M  M+1 M+2
  'PKG-1': {
    EMB: [4, 4, 4, 3, 2, 2, 1, 0],
    SG: [0, 3, 3, 3, 3, 3, 3, 2],
    GSB: [0, 0, 2, 3, 3, 3, 3, 3],
    WMM: [0, 0, 0, 2, 2, 3, 3, 3],
    DBM: [0, 0, 0, 0, 1, 2, 3, 3],
    BC: [0, 0, 0, 0, 0, 1, 2, 3],
  },
  'PKG-2': {
    EMB: [5, 4, 4, 3, 2, 2, 0, 0],
    SG: [2, 3, 3, 3, 3, 3, 3, 0],
    GSB: [0, 2, 3, 3, 3, 3, 3, 3],
    WMM: [0, 0, 2, 2, 2, 3, 3, 3],
    DBM: [0, 0, 0, 1, 2, 2, 3, 3],
    BC: [0, 0, 0, 0, 1, 2, 2, 3],
  },
};

export async function seedIfEmpty(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM users`);
  if (rows[0].n > 0) return false;
  await seed(db, { history: true });
  return true;
}

/** Base data only (layers, users, packages, settings). Tests call this with history: false. */
export async function seed(db: Db, opts: { history: boolean; variants?: string[] }) {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const variants = (opts.variants ?? config.initialVariants).filter((v) => ['A', 'B', 'D'].includes(v));
  await db.tx(async (q) => {
    for (const [i, l] of LAYERS.entries()) {
      const { rows } = await q.query<{ id: number }>(`INSERT INTO layers (code, name, seq) VALUES ($1,$2,$3) RETURNING id`, [
        l.code,
        l.name,
        i + 1,
      ]);
      await q.query(`INSERT INTO curing_times (layer_id, hours) VALUES ($1,$2)`, [rows[0].id, l.curing]);
    }
    for (const u of USERS) {
      await q.query(`INSERT INTO users (username, name, role, company, pw_hash) VALUES ($1,$2,$3,$4,$5)`, [
        u.username,
        u.name,
        u.role,
        u.company,
        hash,
      ]);
    }
    for (const p of PACKAGES) {
      const { rows } = await q.query<{ id: number }>(
        `INSERT INTO packages (code, name, start_m, end_m, contractor_company) VALUES ($1,$2,0,20000,$3) RETURNING id`,
        [p.code, p.name, p.company],
      );
      for (const e of p.engineers) {
        await q.query(`INSERT INTO package_engineers (package_id, user_id) SELECT $1, id FROM users WHERE username = $2`, [
          rows[0].id,
          e,
        ]);
      }
    }
    await q.query(`INSERT INTO settings (key, value) VALUES ('variants', $1), ('min_length_m', '100')`, [variants.join(',')]);
  });
  if (opts.history) await seedHistory(db);
}

async function seedHistory(db: Db) {
  const users = new Map<string, AuthUser>();
  for (const u of (await db.query(`SELECT * FROM users`)).rows) {
    users.set(u.username, { id: u.id, username: u.username, name: u.name, role: u.role, company: u.company });
  }
  const pkgs = new Map<string, number>((await db.query(`SELECT id, code FROM packages`)).rows.map((r: any) => [r.code, r.id]));
  const layers = new Map<string, number>((await db.query(`SELECT id, code FROM layers`)).rows.map((r: any) => [r.code, r.id]));
  const contractorFor: Record<string, string> = { 'PKG-1': 'apex', 'PKG-2': 'buildright' };
  const engineerFor: Record<string, string[]> = { 'PKG-1': ['eng1', 'eng2'], 'PKG-2': ['eng3'] };
  const realNow = Date.now();

  try {
    const steps = [...HISTORY].sort((a, b) => b.daysAgo - a.daysAgo);
    for (const [i, s] of steps.entries()) {
      const contractor = users.get(contractorFor[s.pkg])!;
      const engs = engineerFor[s.pkg];
      const engineer = users.get(engs[i % engs.length])!;
      const t0 = realNow - s.daysAgo * DAY;
      const at = (offsetH: number) => clock.set(new Date(t0 + offsetH * HOUR));

      at(0);
      const rfi = await createRfi(db, contractor, {
        packageId: pkgs.get(s.pkg)!,
        layerId: layers.get(s.layer)!,
        from: s.from,
        to: s.to,
        description: `${s.layer} work completed between the given chainages, ready for inspection.`,
        submit: s.outcome !== 'draft',
      });
      if (s.outcome === 'draft' || s.outcome === 'submitted') continue;

      at(3);
      await performAction(db, engineer, rfi.id, 'schedule', { version: rfi.version, scheduledFor: new Date(t0 + 26 * HOUR).toISOString() });
      let v = rfi.version + 1; // every change bumps the version by one
      if (s.outcome === 'scheduled') continue;

      at(26);
      await performAction(db, engineer, rfi.id, 'inspect', { version: v, notes: 'Levels, camber and compaction checked on site.' });
      v += 1;

      at(28);
      if (s.outcome === 'approve') await performAction(db, engineer, rfi.id, 'approve', { version: v, remarks: 'Meets specification.' });
      else if (s.outcome === 'reject') await performAction(db, engineer, rfi.id, 'reject', { version: v, reason: s.reason });
      else await performAction(db, engineer, rfi.id, 'partly_approve', { version: v, approvedFrom: s.from, approvedTo: s.partialTo, reason: s.reason });
    }
  } finally {
    clock.reset();
  }

  const pm = users.get('pm')!;
  const now = new Date();
  for (const [code, perLayer] of Object.entries(PLANS)) {
    const lines = ['month,layer,km'];
    for (const [layer, kms] of Object.entries(perLayer)) {
      kms.forEach((km, i) => {
        if (km <= 0) return;
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i - 5, 1));
        lines.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')},${layer},${km}`);
      });
    }
    await uploadPlan(db, pm, pkgs.get(code)!, lines.join('\n'));
  }
}
