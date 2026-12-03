/**
 * Replays the panel's test scenario against a running server, over HTTP, exactly like two browsers would.
 *
 *   BASE_URL=http://localhost:3000 npm run panel        (from the repo root)
 *
 * It changes data, so run `npm run seed:reset` (or restart docker compose with a fresh volume) afterwards
 * if you want the panel to start from the clean sample data.
 */
const BASE = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '') + '/api';
const PW = process.env.DEMO_PASSWORD ?? 'demo123';

async function call(jwt: string | null, path: string, body?: unknown, method?: string) {
  const res = await fetch(BASE + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const login = async (u: string) => (await call(null, '/auth/login', { username: u, password: PW })).body.jwt as string;
const ok = (cond: boolean, msg: string) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);

const [apex, eng1, eng2, pm] = await Promise.all(['apex', 'eng1', 'eng2', 'pm'].map(login));
const meta = (await call(apex, '/meta')).body;
const pkg = meta.packages.find((p: any) => p.code === 'PKG-1').id;
const wmm = meta.layers.find((l: any) => l.code === 'WMM').id;

async function toInspected(from: string, to: string) {
  const c = await call(apex, '/rfis', { packageId: pkg, layerId: wmm, from, to, submit: true });
  if (c.status !== 201) throw new Error(`Could not raise ${from}-${to}: ${c.body.error?.message}`);
  let r = c.body;
  r = (await call(eng1, `/rfis/${r.id}/actions/schedule`, { version: r.version, scheduledFor: new Date().toISOString() })).body.rfi;
  r = (await call(eng1, `/rfis/${r.id}/actions/inspect`, { version: r.version, notes: 'Checked on site' })).body.rfi;
  return r;
}

console.log(`Panel scenario against ${BASE}\n`);

// 1. WMM over a GSB gap must be refused, naming the gap.
const refused = await call(apex, '/rfis', { packageId: pkg, layerId: wmm, from: '10+000', to: '11+000', submit: true });
console.log(`      → ${refused.status} ${refused.body.error?.message}`);
ok(refused.status === 422 && /10\+500 to 10\+700/.test(refused.body.error?.message), 'WMM 10+000–11+000 refused, naming 10+500 to 10+700');

// 2. WMM 10+000–10+500, approve only 10+000–10+300 -> km done 0.3
const r = await toInspected('10+000', '10+500');
const part = await call(eng1, `/rfis/${r.id}/actions/partly_approve`, { version: r.version, approvedFrom: '10+000', approvedTo: '10+300', reason: 'Thickness short beyond 10+300' });
console.log(`      → ${r.number}: ${part.body.rfi?.status}; rejected part became ${part.body.family?.find((f: any) => f.revision > 0)?.number}`);
const prog = (await call(pm, `/packages/${pkg}/progress`)).body;
const km = prog.layers.find((l: any) => l.code === 'WMM').kmDone;
ok(km === 0.3, `WMM km done = ${km}`);

// 3. Two engineers approve the same RFI at the same moment.
const r2 = await toInspected('10+700', '11+000');
const results = await Promise.all([
  call(eng1, `/rfis/${r2.id}/actions/approve`, { version: r2.version }),
  call(eng2, `/rfis/${r2.id}/actions/approve`, { version: r2.version }),
]);
for (const [i, x] of results.entries()) console.log(`      → engineer ${i + 1}: ${x.status} ${x.status === 200 ? x.body.rfi.status : x.body.error.message}`);
ok(results.map((x) => x.status).sort().join() === '200,409', 'exactly one approval succeeded, the other got a clear message');
