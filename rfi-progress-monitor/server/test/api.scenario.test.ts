/**
 * End-to-end through the HTTP API, on a real Postgres engine (PGlite), replaying the panel's scenario.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DEMO_PASSWORD } from '../src/db/seed.js';
import { insertApproved, makeEnv, type TestEnv } from './helpers.js';

let env: TestEnv;
let app: ReturnType<typeof createApp>;
const jwt: Record<string, string> = {};

async function loginAs(username: string) {
  const res = await request(app).post('/api/auth/login').send({ username, password: DEMO_PASSWORD });
  expect(res.status).toBe(200);
  jwt[username] = res.body.jwt;
}
const as = (u: string) => ({ Authorization: `Bearer ${jwt[u]}` });
const act = (u: string, id: number, action: string, body: object) =>
  request(app).post(`/api/rfis/${id}/actions/${action}`).set(as(u)).send(body);

/** Contractor raises + submits; engineer schedules and inspects. Returns the RFI at INSPECTED. */
async function raiseToInspected(layer: string, from: string, to: string) {
  const created = await request(app)
    .post('/api/rfis')
    .set(as('apex'))
    .send({ packageId: env.pkg['PKG-1'], layerId: env.layer[layer], from, to, submit: true });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  let r = created.body;
  r = (await act('eng1', r.id, 'schedule', { version: r.version, scheduledFor: new Date().toISOString() })).body.rfi;
  r = (await act('eng1', r.id, 'inspect', { version: r.version, notes: 'checked' })).body.rfi;
  expect(r.status).toBe('INSPECTED');
  return r;
}

beforeAll(async () => {
  env = await makeEnv();
  app = createApp(env.db);
  for (const u of ['apex', 'buildright', 'eng1', 'eng2', 'eng3', 'pm', 'admin']) await loginAs(u);
  // Panel set-up: GSB approved on 10+000–10+500 and 10+700–11+000 in PKG-1 (with the layers below it).
  await insertApproved(env, 'PKG-1', 'EMB', 9000, 12000);
  await insertApproved(env, 'PKG-1', 'SG', 9000, 12000);
  await insertApproved(env, 'PKG-1', 'GSB', 10000, 10500);
  await insertApproved(env, 'PKG-1', 'GSB', 10700, 11000);
});
afterAll(async () => env.db.close());

describe('panel scenario', () => {
  let wmmId: number;

  it('1. refuses WMM 10+000 to 11+000, naming 10+500 to 10+700', async () => {
    const res = await request(app)
      .post('/api/rfis')
      .set(as('apex'))
      .send({ packageId: env.pkg['PKG-1'], layerId: env.layer.WMM, from: '10+000', to: '11+000', submit: true });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LOWER_LAYER_NOT_APPROVED');
    expect(res.body.error.message).toBe('GSB not approved on 10+500 to 10+700');
    const count = await env.db.query(`SELECT COUNT(*)::int AS n FROM rfis WHERE layer_id = $1`, [env.layer.WMM]);
    expect(count.rows[0].n).toBe(0); // nothing was saved
  });

  it('2. WMM 10+000 to 10+500, approve only 10+000 to 10+300 -> WMM km done = 0.3', async () => {
    const r = await raiseToInspected('WMM', '10+000', '10+500');
    wmmId = r.id;
    expect(r.number).toBe('PKG-1/WMM/0001');
    const res = await act('eng1', r.id, 'partly_approve', {
      version: r.version,
      approvedFrom: '10+000',
      approvedTo: '10+300',
      reason: 'Thickness short beyond 10+300',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rfi).toMatchObject({ status: 'PARTLY_APPROVED', from: 10000, to: 10300, requestedTo: 10500 });

    const progress = await request(app).get(`/api/packages/${env.pkg['PKG-1']}/progress`).set(as('pm'));
    const wmm = progress.body.layers.find((l: any) => l.code === 'WMM');
    expect(wmm.kmDone).toBe(0.3);
  });

  it('2b. the rejected part became revision R1 for the contractor to correct', async () => {
    const detail = await request(app).get(`/api/rfis/${wmmId}`).set(as('apex'));
    const r1 = detail.body.family.find((f: any) => f.revision === 1);
    expect(r1).toMatchObject({ number: 'PKG-1/WMM/0001/R1', status: 'DRAFT', from: 10300, to: 10500, parentId: wmmId });
    // The contractor corrects and resubmits it.
    const sub = await act('apex', r1.id, 'submit', { version: r1.version });
    expect(sub.status).toBe(200);
    expect(sub.body.rfi.status).toBe('SUBMITTED');
  });

  it('3. two engineers approve the same RFI at the same moment: exactly one wins', async () => {
    const r = await raiseToInspected('WMM', '10+700', '11+000');
    const [a, b] = await Promise.all([
      act('eng1', r.id, 'approve', { version: r.version }),
      act('eng2', r.id, 'approve', { version: r.version }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe('STALE_VERSION');
    expect(loser.body.error.message).toMatch(/already did "approve"/);
    const audits = await env.db.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'approve'`, [String(r.id)]);
    expect(audits.rows[0].n).toBe(1);
  });
});

describe('server-side state machine and rules', () => {
  it('refuses a skipped step, the wrong role and an unknown action', async () => {
    const created = await request(app)
      .post('/api/rfis')
      .set(as('apex'))
      .send({ packageId: env.pkg['PKG-1'], layerId: env.layer.EMB, from: '0+000', to: '0+500', submit: true });
    const r = created.body;
    expect(created.status, JSON.stringify(r)).toBe(201);
    const skip = await act('eng1', r.id, 'approve', { version: r.version });
    expect(skip.status).toBe(409);
    expect(skip.body.error.message).toMatch(/Cannot approve an RFI that is submitted/);
    const wrongRole = await act('apex', r.id, 'schedule', { version: r.version, scheduledFor: new Date().toISOString() });
    expect(wrongRole.status).toBe(403);
    expect((await act('eng1', r.id, 'teleport', { version: r.version })).status).toBe(400);
    expect((await act('eng1', r.id, 'schedule', {})).status).toBe(400); // version required
  });

  it('refuses overlapping open RFIs for the same layer', async () => {
    const res = await request(app)
      .post('/api/rfis')
      .set(as('apex'))
      .send({ packageId: env.pkg['PKG-1'], layerId: env.layer.EMB, from: '0+400', to: '0+900', submit: true });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('OVERLAP');
  });

  it('the database itself blocks an overlap even if the app check is bypassed', async () => {
    await expect(
      env.db.query(
        `INSERT INTO rfis (rfi_number, package_id, layer_id, from_m, to_m, requested_from_m, requested_to_m, status, created_by, created_at, updated_at)
         VALUES ('X', $1, $2, 100, 200, 100, 200, 'SUBMITTED', $3, now(), now())`,
        [env.pkg['PKG-1'], env.layer.EMB, env.users.apex.id],
      ),
    ).rejects.toThrow(/rfis_no_overlap/);
  });

  it('rejection needs a reason; a rejected RFI is revised as R1 of the same number', async () => {
    const r = await raiseToInspected('EMB', '2+000', '2+500');
    expect((await act('eng1', r.id, 'reject', { version: r.version })).status).toBe(400);
    const rej = await act('eng1', r.id, 'reject', { version: r.version, reason: 'Compaction failed' });
    expect(rej.body.rfi.status).toBe('REJECTED');
    const rev = await act('apex', r.id, 'revise', { version: rej.body.rfi.version });
    expect(rev.status).toBe(200);
    expect(rev.body.rfi.number).toBe(`${r.number}/R1`);
    expect(rev.body.rfi.status).toBe('DRAFT');
    // A second revise of the same rejected RFI is refused.
    const again = await act('apex', r.id, 'revise', { version: rej.body.rfi.version + 1 });
    expect(again.status).toBe(409);
  });
});

describe('security', () => {
  it('a contractor cannot see another company’s package or RFIs (404, not 403)', async () => {
    const list = await request(app).get('/api/rfis').set(as('buildright'));
    expect(list.body.every((r: any) => r.packageCode === 'PKG-2')).toBe(true);
    const anyPkg1 = await env.db.query(`SELECT id FROM rfis WHERE package_id = $1 LIMIT 1`, [env.pkg['PKG-1']]);
    expect((await request(app).get(`/api/rfis/${anyPkg1.rows[0].id}`).set(as('buildright'))).status).toBe(404);
    expect((await request(app).get(`/api/packages/${env.pkg['PKG-1']}/strip`).set(as('buildright'))).status).toBe(404);
  });

  it('an engineer of another package cannot act', async () => {
    const r = await env.db.query(`SELECT id, version FROM rfis WHERE package_id = $1 AND status = 'SUBMITTED' LIMIT 1`, [env.pkg['PKG-1']]);
    const res = await act('eng3', r.rows[0].id, 'schedule', { version: r.rows[0].version, scheduledFor: new Date().toISOString() });
    expect(res.status).toBe(404);
  });

  it('requires a valid login', async () => {
    expect((await request(app).get('/api/rfis')).status).toBe(401);
    expect((await request(app).get('/api/rfis').set({ Authorization: 'Bearer nonsense' })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ username: 'apex', password: 'wrong' })).status).toBe(401);
  });

  it('only admin can change settings or users', async () => {
    expect((await request(app).put('/api/admin/settings').set(as('pm')).send({ variants: ['A'] })).status).toBe(403);
    expect((await request(app).get('/api/admin/users').set(as('eng1'))).status).toBe(403);
  });
});

describe('audit trail', () => {
  it('records who, what, old value, new value and when for every change', async () => {
    const { rows } = await env.db.query(`SELECT * FROM audit_log WHERE entity = 'rfi' AND action = 'partly_approve'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].user_name).toBe('Ravi Kumar');
    expect(rows[0].old_value).toMatchObject({ status: 'INSPECTED', to_m: 10500 });
    expect(rows[0].new_value).toMatchObject({ status: 'PARTLY_APPROVED', to_m: 10300 });
    expect(rows[0].at).toBeInstanceOf(Date);
  });

  it('cannot be edited or deleted, even directly in the database', async () => {
    await expect(env.db.query(`UPDATE audit_log SET user_name = 'someone else'`)).rejects.toThrow(/append-only/);
    await expect(env.db.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
    await expect(env.db.query(`TRUNCATE audit_log`)).rejects.toThrow(/append-only/);
  });
});

describe('monthly plan upload', () => {
  it('validates the CSV and shows planned vs actual', async () => {
    const bad = await request(app)
      .put(`/api/packages/${env.pkg['PKG-1']}/plan`)
      .set(as('pm'))
      .send({ csv: 'month,layer,km\n2026-13,WMM,1\n2026-10,XYZ,1' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.errors).toHaveLength(2);
    const ok = await request(app)
      .put(`/api/packages/${env.pkg['PKG-1']}/plan`)
      .set(as('pm'))
      .send({ csv: 'month,layer,km\n2026-10,WMM,2\n2026-11,WMM,2' });
    expect(ok.status).toBe(200);
    expect((await request(app).put(`/api/packages/${env.pkg['PKG-1']}/plan`).set(as('apex')).send({ csv: '2026-10,WMM,2' })).status).toBe(403);
    const dash = await request(app).get(`/api/packages/${env.pkg['PKG-1']}/dashboard`).set(as('pm'));
    const wmm = dash.body.layers.find((l: any) => l.code === 'WMM');
    expect(wmm.plannedTotal).toBe(4);
    expect(wmm.daysBehind).toBeGreaterThan(0);
  });
});
