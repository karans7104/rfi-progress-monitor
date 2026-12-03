import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Rfi } from '../api';
import { useApp } from '../App';
import { ErrorBox, PageHead } from '../components/ui';
import { ch, parseCh } from '../format';

export default function RfiNew() {
  const { meta, packageId, setPackageId } = useApp();
  const navigate = useNavigate();
  const [layerId, setLayerId] = useState(meta.layers[0]?.id ?? 0);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!meta.packages.some((p) => p.id === packageId) && meta.packages[0]) setPackageId(meta.packages[0].id);
  }, [meta.packages, packageId, setPackageId]);

  if (meta.user.role !== 'contractor') {
    return <div className="alert">Only a contractor can raise an RFI.</div>;
  }

  const pkg = meta.packages.find((p) => p.id === packageId);
  const f = parseCh(from);
  const t = parseCh(to);
  const len = f !== null && t !== null ? t - f : null;
  const lowerLayer = meta.layers[meta.layers.findIndex((l) => l.id === layerId) - 1];

  async function save(submit: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<Rfi>('/rfis', { body: { packageId, layerId, from, to, description, submit } });
      navigate(`/rfis/${r.id}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title="Raise an RFI" sub="Ask the engineer to inspect finished work on one layer over a chainage range." />
      <form
        className="card form narrow"
        onSubmit={(e) => {
          e.preventDefault();
          save(true);
        }}
      >
        <label>
          Package
          <select value={packageId} onChange={(e) => setPackageId(Number(e.target.value))}>
            {meta.packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Layer
          <select value={layerId} onChange={(e) => setLayerId(Number(e.target.value))}>
            {meta.layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.seq}. {l.code} – {l.name}
              </option>
            ))}
          </select>
          <small className="muted">
            {lowerLayer
              ? `${lowerLayer.code} must already be approved over the whole range.`
              : 'Bottom layer – no layer below to check.'}
          </small>
        </label>
        <div className="row2">
          <label>
            From chainage
            <input placeholder="10+000" value={from} onChange={(e) => setFrom(e.target.value)} className="mono" required />
          </label>
          <label>
            To chainage
            <input placeholder="10+500" value={to} onChange={(e) => setTo(e.target.value)} className="mono" required />
          </label>
        </div>
        <small className="muted">
          Format km+metres, e.g. 12+300. {pkg && `Package runs ${ch(pkg.start_m)} to ${ch(pkg.end_m)}.`}{' '}
          {len !== null && (len > 0 ? <strong>Length: {len} m</strong> : <span className="warn-text">End must be after start.</span>)}
          {meta.variants.includes('D') && ` Minimum ${meta.minLengthM} m unless filling a smaller gap.`}
        </small>
        <label>
          Description of work
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </label>
        <ErrorBox error={error} />
        <div className="actions">
          <button type="button" onClick={() => save(false)} disabled={busy}>
            Save as draft
          </button>
          <button className="primary" disabled={busy}>
            Submit for inspection
          </button>
        </div>
      </form>
    </>
  );
}
