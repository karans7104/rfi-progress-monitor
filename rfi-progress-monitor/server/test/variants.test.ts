/** Variants A, B and D, through the service layer on a real Postgres engine (PGlite). */
import { afterEach, describe, expect, it } from 'vitest';
import { clock } from '../src/clock.js';
import { getProgress } from '../src/services/progressService.js';
import { createRfi, getRfi, performAction } from '../src/services/rfiService.js';
import { insertApproved, makeEnv, type TestEnv } from './helpers.js';

const H = 3600_000;

async function toInspected(env: TestEnv, layer: string, from: number, to: number) {
  let r = await createRfi(env.db, env.users.apex, { packageId: env.pkg['PKG-1'], layerId: env.layer[layer], from, to, submit: true });
  await performAction(env.db, env.users.eng1, r.id, 'schedule', { version: r.version, scheduledFor: new Date().toISOString() });
  await performAction(env.db, env.users.eng1, r.id, 'inspect', { version: r.version + 1 });
  r = (await getRfi(env.db, env.users.eng1, r.id)).rfi;
  return r;
}

afterEach(() => clock.reset());

describe('variant A – curing time', () => {
  it('blocks the next layer until the curing time from the table has passed', async () => {
    const env = await makeEnv(['A']);
    const gsb = await toInspected(env, 'GSB', 0, 0 + 1000).catch(() => null);
    expect(gsb).toBeNull(); // SG is not approved yet, so even GSB is refused
    await insertApproved(env, 'PKG-1', 'SG', 0, 1000);
    const g = await toInspected(env, 'GSB', 0, 1000);
    await performAction(env.db, env.users.eng1, g.id, 'approve', { version: g.version });

    // GSB curing is 24 h (curing_times table). 10 h later WMM is refused …
    clock.set(new Date(Date.now() + 10 * H));
    await expect(
      createRfi(env.db, env.users.apex, { packageId: env.pkg['PKG-1'], layerId: env.layer.WMM, from: 0, to: 1000 }),
    ).rejects.toMatchObject({ code: 'CURING_TIME' });

    // … and accepted after 24 h.
    clock.set(new Date(Date.now() + 25 * H));
    const ok = await createRfi(env.db, env.users.apex, { packageId: env.pkg['PKG-1'], layerId: env.layer.WMM, from: 0, to: 1000, submit: true });
    expect(ok.status).toBe('SUBMITTED');
    await env.db.close();
  });
});

describe('variant B – revoked approval', () => {
  it('revoking flags every upper-layer RFI on that stretch at risk and drops progress', async () => {
    const env = await makeEnv(['B']);
    await insertApproved(env, 'PKG-1', 'EMB', 0, 2000);
    const sgId = await insertApproved(env, 'PKG-1', 'SG', 0, 2000);
    const gsb = await toInspected(env, 'GSB', 0, 2000);
    await performAction(env.db, env.users.eng1, gsb.id, 'approve', { version: gsb.version });
    const wmm = await toInspected(env, 'WMM', 500, 1500);
    await performAction(env.db, env.users.eng1, wmm.id, 'approve', { version: wmm.version });

    let p = await getProgress(env.db, env.users.pm, env.pkg['PKG-1']);
    expect(p.layers.find((l) => l.code === 'GSB')!.kmDone).toBe(2);
    expect(p.layers.find((l) => l.code === 'WMM')!.kmDone).toBe(1);

    // Lab test fails on the subgrade: the engineer revokes it.
    const sg = (await getRfi(env.db, env.users.eng1, sgId)).rfi;
    await performAction(env.db, env.users.eng1, sg.id, 'revoke', { version: sg.version, reason: 'Lab CBR test failed' });

    const gsbNow = (await getRfi(env.db, env.users.eng1, gsb.id)).rfi;
    const wmmNow = (await getRfi(env.db, env.users.eng1, wmm.id)).rfi;
    expect(gsbNow.atRisk).toBe(true);
    expect(gsbNow.atRiskReason).toMatch(/SG below is no longer approved on 0\+000 to 2\+000/);
    expect(wmmNow.atRisk).toBe(true);

    p = await getProgress(env.db, env.users.pm, env.pkg['PKG-1']);
    expect(p.layers.find((l) => l.code === 'SG')!.kmDone).toBe(0);
    expect(p.layers.find((l) => l.code === 'GSB')!.kmDone).toBe(0);
    expect(p.layers.find((l) => l.code === 'GSB')!.atRiskKm).toBe(2);
    expect(p.layers.find((l) => l.code === 'WMM')!.kmDone).toBe(0);

    // Re-done subgrade approved again -> the flags clear and progress comes back.
    const sg2 = await toInspected(env, 'SG', 0, 2000);
    await performAction(env.db, env.users.eng1, sg2.id, 'approve', { version: sg2.version });
    expect((await getRfi(env.db, env.users.eng1, wmm.id)).rfi.atRisk).toBe(false);
    p = await getProgress(env.db, env.users.pm, env.pkg['PKG-1']);
    expect(p.layers.find((l) => l.code === 'WMM')!.kmDone).toBe(1);
    await env.db.close();
  });

  it('revoke is refused when variant B is off', async () => {
    const env = await makeEnv([]);
    const id = await insertApproved(env, 'PKG-1', 'EMB', 0, 1000);
    const r = (await getRfi(env.db, env.users.eng1, id)).rfi;
    await expect(performAction(env.db, env.users.eng1, id, 'revoke', { version: r.version, reason: 'test' })).rejects.toMatchObject({
      code: 'VARIANT_DISABLED',
    });
    await env.db.close();
  });
});

describe('variant D – minimum length', () => {
  it('needs 100 m unless the RFI exactly fills a shorter gap between approved stretches', async () => {
    const env = await makeEnv(['D']);
    const raise = (from: number, to: number) =>
      createRfi(env.db, env.users.apex, { packageId: env.pkg['PKG-1'], layerId: env.layer.EMB, from, to, submit: true });

    await expect(raise(5000, 5060)).rejects.toMatchObject({ code: 'MIN_LENGTH' });
    await insertApproved(env, 'PKG-1', 'EMB', 0, 1000);
    await insertApproved(env, 'PKG-1', 'EMB', 1060, 2000);
    await expect(raise(1000, 1030)).rejects.toMatchObject({ code: 'MIN_LENGTH' });
    const ok = await raise(1000, 1060);
    expect(ok.lengthM).toBe(60);
    await env.db.close();
  });
});
