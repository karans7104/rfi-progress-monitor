import { useCallback, useEffect, useState } from 'react';
import { api, type Layer, type Pkg, type Role } from '../api';
import { useApp } from '../App';
import { ErrorBox, PageHead } from '../components/ui';
import { ROLE_LABEL, ch, dt, parseCh } from '../format';

type Tab = 'settings' | 'users' | 'packages' | 'layers';

export default function Admin() {
  const { meta } = useApp();
  const [tab, setTab] = useState<Tab>('settings');
  if (meta.user.role !== 'admin') return <div className="alert">Admins only.</div>;
  return (
    <>
      <PageHead title="Admin" sub="Packages, layer order, users, curing times and variant switches." />
      <div className="seg tabs">
        {(
          [
            ['settings', 'Variants & clock'],
            ['packages', 'Packages'],
            ['layers', 'Layers & curing'],
            ['users', 'Users'],
          ] as Array<[Tab, string]>
        ).map(([t, label]) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'settings' && <SettingsTab />}
      {tab === 'packages' && <PackagesTab />}
      {tab === 'layers' && <LayersTab />}
      {tab === 'users' && <UsersTab />}
    </>
  );
}

const VARIANTS = [
  ['A', 'Curing time', 'The next layer can be requested only after the waiting time (Layers & curing tab) from the approval of the layer below.'],
  ['B', 'Revoked approval', 'An engineer can revoke an approval after a failed lab test. Every RFI above it is flagged at risk and progress drops.'],
  ['D', 'Minimum length', 'An RFI must cover at least the minimum length, unless it exactly fills a smaller gap between approved stretches.'],
] as const;

function SettingsTab() {
  const { reloadMeta } = useApp();
  const [s, setS] = useState<{ variants: string[]; minLengthM: number; clock: { now: string; offsetMs: number; testClockAllowed: boolean } } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [jump, setJump] = useState('');
  const load = useCallback(() => api('/admin/settings').then(setS).catch(setError), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!s) return <ErrorBox error={error} />;

  const save = async (body: object) => {
    setError(null);
    try {
      setS(await api('/admin/settings', { method: 'PUT', body }));
      await reloadMeta();
    } catch (e) {
      setError(e);
    }
  };
  const clock = async (body: object) => {
    setError(null);
    try {
      setS(await api('/admin/clock', { body }));
      await reloadMeta();
    } catch (e) {
      setError(e);
    }
  };
  const toggle = (v: string) => save({ variants: s.variants.includes(v) ? s.variants.filter((x) => x !== v) : [...s.variants, v] });

  return (
    <div className="grid2">
      <section className="card">
        <h2>Assignment variant</h2>
        <p className="muted small">Switch on the variant you were assigned. The rules apply on the server immediately.</p>
        {VARIANTS.map(([v, title, text]) => (
          <label key={v} className="variant">
            <input type="checkbox" checked={s.variants.includes(v)} onChange={() => toggle(v)} />
            <div>
              <strong>
                {v}. {title}
              </strong>
              <div className="muted small">{text}</div>
            </div>
          </label>
        ))}
        <label className="inline">
          Minimum RFI length (variant D){' '}
          <input type="number" className="short" defaultValue={s.minLengthM} onBlur={(e) => save({ minLengthM: Number(e.target.value) })} /> m
        </label>
      </section>
      <section className="card">
        <h2>Test clock</h2>
        <p className="muted small">
          Moves the server's "now" so time rules (48 h overdue, 30-day stuck, curing time) can be shown without waiting.
        </p>
        <p>
          Server time: <strong>{dt(s.clock.now)}</strong>
          {s.clock.offsetMs !== 0 && <span className="warn-text"> (moved {Math.round(s.clock.offsetMs / 3600_000)} h)</span>}
        </p>
        {s.clock.testClockAllowed ? (
          <div className="stack">
            <div className="actions left">
              <button onClick={() => clock({ advanceHours: 24 })}>+1 day</button>
              <button onClick={() => clock({ advanceHours: 72 })}>+3 days</button>
              <button onClick={() => clock({ advanceHours: 24 * 7 })}>+1 week</button>
              <button onClick={() => clock({ reset: true })}>Reset to real time</button>
            </div>
            <label className="inline">
              Jump to <input type="datetime-local" value={jump} onChange={(e) => setJump(e.target.value)} />
              <button disabled={!jump} onClick={() => clock({ now: new Date(jump).toISOString() })}>
                Set
              </button>
            </label>
          </div>
        ) : (
          <p className="muted">Switched off on this server (ALLOW_TEST_CLOCK=false).</p>
        )}
      </section>
      <ErrorBox error={error} />
    </div>
  );
}

function PackagesTab() {
  const { reloadMeta } = useApp();
  const [rows, setRows] = useState<Pkg[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({ code: '', name: '', start: '0+000', end: '20+000', contractorCompany: '' });
  const load = useCallback(() => api<{ packages: Pkg[] }>('/meta').then((m) => setRows(m.packages)), []);
  useEffect(() => {
    load().catch(setError);
  }, [load]);

  async function create() {
    setError(null);
    try {
      await api('/admin/packages', {
        body: { code: form.code, name: form.name, startM: parseCh(form.start), endM: parseCh(form.end), contractorCompany: form.contractorCompany },
      });
      setForm({ code: '', name: '', start: '0+000', end: '20+000', contractorCompany: '' });
      await load();
      await reloadMeta();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <>
      <section className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Chainage</th>
              <th>Contractor</th>
              <th>Engineers</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td>{p.code}</td>
                <td>{p.name}</td>
                <td className="mono">
                  {ch(p.start_m)} – {ch(p.end_m)}
                </td>
                <td>{p.contractor_company}</td>
                <td>{p.engineers.map((e) => e.name).join(', ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card form">
        <h2>New package</h2>
        <div className="row3">
          <label>
            Code
            <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="PKG-3" />
          </label>
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            Contractor company
            <input value={form.contractorCompany} onChange={(e) => setForm({ ...form, contractorCompany: e.target.value })} />
          </label>
          <label>
            Start
            <input className="mono" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
          </label>
          <label>
            End
            <input className="mono" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} />
          </label>
        </div>
        <p className="muted small">Assign engineers to the package from the Users tab.</p>
        <ErrorBox error={error} />
        <div className="actions">
          <button className="primary" onClick={create}>
            Create package
          </button>
        </div>
      </section>
    </>
  );
}

function LayersTab() {
  const { reloadMeta } = useApp();
  const [layers, setLayers] = useState<Layer[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api<{ layers: Layer[] }>('/meta').then((m) => setLayers(m.layers)).catch(setError);
  }, []);

  const move = (i: number, d: number) => {
    const next = [...layers];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setLayers(next);
  };
  async function saveOrder() {
    setError(null);
    setMsg('');
    try {
      await api('/admin/layers/order', { method: 'PUT', body: { layerIds: layers.map((l) => l.id) } });
      setMsg('Layer order saved.');
      await reloadMeta();
    } catch (e) {
      setError(e);
    }
  }
  async function saveCuring() {
    setError(null);
    setMsg('');
    try {
      await api('/admin/curing', { method: 'PUT', body: { items: layers.map((l) => ({ layerId: l.id, hours: Number(l.curing_hours) })) } });
      setMsg('Curing times saved.');
      await reloadMeta();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <section className="card">
      <h2>Layer order (bottom to top) and curing times</h2>
      <p className="muted small">
        Curing time = hours to wait after this layer is approved before the next layer can be requested (variant A). The order cannot change once RFIs exist.
      </p>
      <table className="table">
        <thead>
          <tr>
            <th>#</th>
            <th>Layer</th>
            <th>Curing after approval (h)</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {layers.map((l, i) => (
            <tr key={l.id}>
              <td>{i + 1}</td>
              <td>
                <strong>{l.code}</strong> {l.name}
              </td>
              <td>
                <input
                  type="number"
                  min={0}
                  className="short"
                  value={l.curing_hours}
                  onChange={(e) => setLayers(layers.map((x) => (x.id === l.id ? { ...x, curing_hours: Number(e.target.value) } : x)))}
                />
              </td>
              <td className="nowrap">
                <button className="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move down the stack">
                  ↑
                </button>
                <button className="ghost" disabled={i === layers.length - 1} onClick={() => move(i, 1)} aria-label="Move up the stack">
                  ↓
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorBox error={error} />
      {msg && <div className="alert ok">{msg}</div>}
      <div className="actions">
        <button onClick={saveOrder}>Save order</button>
        <button className="primary" onClick={saveCuring}>
          Save curing times
        </button>
      </div>
    </section>
  );
}

interface UserRow {
  id: number;
  username: string;
  name: string;
  role: Role;
  company: string | null;
  active: boolean;
  package_ids: number[];
}

function UsersTab() {
  const { meta } = useApp();
  const [rows, setRows] = useState<UserRow[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({ username: '', name: '', role: 'engineer' as Role, company: '', password: '', packageIds: [] as number[] });
  const load = useCallback(() => api<UserRow[]>('/admin/users').then(setRows).catch(setError), []);
  useEffect(() => {
    load();
  }, [load]);

  async function create() {
    setError(null);
    try {
      await api('/admin/users', { body: { ...form, company: form.company || null } });
      setForm({ username: '', name: '', role: 'engineer', company: '', password: '', packageIds: [] });
      load();
    } catch (e) {
      setError(e);
    }
  }
  async function patch(id: number, body: object) {
    setError(null);
    try {
      await api(`/admin/users/${id}`, { method: 'PATCH', body });
      load();
    } catch (e) {
      setError(e);
    }
  }
  const pkgToggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

  return (
    <>
      <section className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th>Company / packages</th>
              <th>Active</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'muted'}>
                <td>
                  {u.name} <code className="small">{u.username}</code>
                </td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>
                  {u.role === 'engineer'
                    ? meta.packages.map((p) => (
                        <label key={p.id} className="inline small">
                          <input type="checkbox" checked={u.package_ids.includes(p.id)} onChange={() => patch(u.id, { packageIds: pkgToggle(u.package_ids, p.id) })} />
                          {p.code}{' '}
                        </label>
                      ))
                    : u.company ?? '—'}
                </td>
                <td>
                  <input type="checkbox" checked={u.active} disabled={u.id === meta.user.id} onChange={(e) => patch(u.id, { active: e.target.checked })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card form">
        <h2>New user</h2>
        <div className="row3">
          <label>
            Username
            <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          </label>
          <label>
            Full name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {Object.entries(ROLE_LABEL).map(([r, l]) => (
                <option key={r} value={r}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {form.role === 'contractor' && (
            <label>
              Company (must match the package's contractor)
              <input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
            </label>
          )}
          <label>
            Initial password
            <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" />
          </label>
        </div>
        {form.role === 'engineer' && (
          <div>
            Packages:{' '}
            {meta.packages.map((p) => (
              <label key={p.id} className="inline">
                <input type="checkbox" checked={form.packageIds.includes(p.id)} onChange={() => setForm({ ...form, packageIds: pkgToggle(form.packageIds, p.id) })} />
                {p.code}{' '}
              </label>
            ))}
          </div>
        )}
        <ErrorBox error={error} />
        <div className="actions">
          <button className="primary" onClick={create}>
            Create user
          </button>
        </div>
      </section>
    </>
  );
}
