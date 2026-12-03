import { useCallback, useEffect, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';
import { useApp } from '../App';
import { ErrorBox, PackagePicker, PageHead } from '../components/ui';
import { dateOnly } from '../format';

interface Dash {
  package: { id: number; code: string; name: string; lengthKm: number };
  today: string;
  hasPlan: boolean;
  layers: Array<{
    layerId: number;
    code: string;
    name: string;
    kmDone: number;
    plannedToDate: number;
    plannedTotal: number;
    daysBehind: number | null;
    series: Array<{ date: string; isToday: boolean; planned: number | null; actual: number | null }>;
  }>;
}
interface Progress {
  asOf: string;
  layers: Array<{ layerId: number; code: string; kmDone: number; atRiskKm: number; percent: number }>;
}

export default function Dashboard() {
  const { packageId, meta } = useApp();
  const [dash, setDash] = useState<Dash | null>(null);
  const [asOf, setAsOf] = useState('');
  const [prog, setProg] = useState<Progress | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => {
    if (!packageId) return;
    api<Dash>(`/packages/${packageId}/dashboard`).then(setDash).catch(setError);
  }, [packageId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!packageId) return;
    api<Progress>(`/packages/${packageId}/progress${asOf ? `?asOf=${asOf}` : ''}`)
      .then(setProg)
      .catch(setError);
  }, [packageId, asOf, dash]);

  if (error) return <ErrorBox error={error} />;
  if (!dash || !prog) return <div className="muted">Loading…</div>;
  const canPlan = meta.user.role === 'pm' || meta.user.role === 'admin';

  return (
    <>
      <PageHead title="Progress dashboard" sub="km done = total length of approved stretches, overlaps counted once. Nothing else counts.">
        <PackagePicker />
      </PageHead>

      <section className="card">
        <div className="row-between">
          <h2>km done per layer {asOf ? `as on ${dateOnly(asOf)}` : '(today)'}</h2>
          <label className="inline">
            As on{' '}
            <input type="date" value={asOf} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setAsOf(e.target.value)} />
            {asOf && (
              <button className="link" onClick={() => setAsOf('')}>
                today
              </button>
            )}
          </label>
        </div>
        <div className="kpis">
          {[...dash.layers].reverse().map((l) => {
            const p = prog.layers.find((x) => x.layerId === l.layerId)!;
            return (
              <div className="kpi" key={l.layerId}>
                <div className="kpi-head">
                  <strong>{l.code}</strong>
                  <span className="muted small">{l.name}</span>
                </div>
                <div className="kpi-num">
                  {p.kmDone.toFixed(3)} <small>/ {dash.package.lengthKm} km</small>
                </div>
                <div className="bar">
                  <span style={{ width: `${Math.min(100, p.percent)}%` }} />
                </div>
                <div className="small">
                  {!asOf && dash.hasPlan && (
                    <>
                      Plan to date {l.plannedToDate.toFixed(2)} km ·{' '}
                      {l.daysBehind === null ? 'no plan' : l.daysBehind > 0 ? <span className="warn-text">{l.daysBehind} days behind</span> : <span className="ok-text">on plan</span>}
                    </>
                  )}
                  {p.atRiskKm > 0 && <div className="risk-text">{p.atRiskKm} km at risk (not counted)</div>}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="card">
        <h2>Planned vs actual (cumulative km)</h2>
        {!dash.hasPlan && <p className="muted">No monthly plan uploaded yet for {dash.package.code}.</p>}
        <div className="charts">
          {[...dash.layers].map((l) => (
            <div key={l.layerId} className="chart">
              <div className="chart-title">
                <strong>{l.code}</strong>{' '}
                {l.daysBehind !== null && l.daysBehind > 0 ? <span className="warn-text">{l.daysBehind} days behind</span> : l.daysBehind === 0 ? <span className="ok-text">on plan</span> : null}
              </div>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={l.series.map((s) => ({ ...s, label: s.isToday ? 'Today' : dateOnly(s.date) }))} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#eef0f3" />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 10 }} domain={[0, 'auto']} />
                  <Tooltip formatter={(v: number) => `${v} km`} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line type="monotone" dataKey="planned" name="Planned" stroke="#7a8aa0" strokeDasharray="5 4" dot={false} connectNulls />
                  <Line type="stepAfter" dataKey="actual" name="Actual (approved)" stroke="#2c7a3f" strokeWidth={2} dot={false} connectNulls={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ))}
        </div>
      </section>

      {canPlan && <PlanUpload packageId={packageId} code={dash.package.code} onDone={load} />}
    </>
  );
}

function PlanUpload({ packageId, code, onDone }: { packageId: number; code: string; onDone: () => void }) {
  const [csv, setCsv] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api<Array<{ month: string; layer: string; km: number }>>(`/packages/${packageId}/plan`)
      .then((rows) => setCsv(['month,layer,km', ...rows.map((r) => `${r.month},${r.layer},${r.km}`)].join('\n')))
      .catch(setError);
  }, [packageId]);

  async function upload() {
    setError(null);
    setMsg('');
    try {
      const rows = await api<unknown[]>(`/packages/${packageId}/plan`, { method: 'PUT', body: { csv } });
      setMsg(`Plan saved: ${rows.length} rows.`);
      onDone();
    } catch (e) {
      setError(e);
    }
  }
  return (
    <section className="card">
      <h2>Monthly plan for {code}</h2>
      <p className="muted small">
        One line per month and layer: <code>month,layer,km</code> (for example <code>2026-07,GSB,1.5</code>). Uploading replaces the whole plan for this package.
      </p>
      <div className="row-between">
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setCsv(await f.text());
          }}
        />
      </div>
      <textarea className="mono" rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} />
      <ErrorBox error={error} />
      {msg && <div className="alert ok">{msg}</div>}
      <div className="actions">
        <button className="primary" onClick={upload}>
          Upload plan
        </button>
      </div>
    </section>
  );
}
