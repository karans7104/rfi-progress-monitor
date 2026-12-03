import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, type AuditEntry, type RfiDetail } from '../api';
import { useApp } from '../App';
import { ErrorBox, PageHead, StatusBadge } from '../components/ui';
import { ACTION_LABEL, ch, chRange, dt } from '../format';

export default function RfiDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<RfiDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(() => {
    api<RfiDetail>(`/rfis/${id}`)
      .then((d) => {
        setData(d);
        setLoadError(null);
      })
      .catch(setLoadError);
  }, [id]);
  useEffect(() => {
    setError(null);
    load();
  }, [load]);

  async function run(action: string, body: Record<string, unknown> = {}) {
    if (!data) return;
    setError(null);
    try {
      const next = await api<RfiDetail>(`/rfis/${data.rfi.id}/actions/${action}`, { body: { version: data.rfi.version, ...body } });
      if (next.rfi.id !== data.rfi.id) navigate(`/rfis/${next.rfi.id}`);
      else setData(next);
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.code === 'STALE_VERSION') load(); // show what the other person did
    }
  }

  if (loadError) return <ErrorBox error={loadError} />;
  if (!data) return <div className="muted">Loading…</div>;
  const r = data.rfi;
  const wasPartial = r.status === 'PARTLY_APPROVED' && (r.requestedFrom !== r.from || r.requestedTo !== r.to);

  return (
    <>
      <PageHead
        title={r.number}
        sub={
          <>
            {r.packageCode} · {r.layerCode} ({r.layerName}) · <span className="mono">{chRange(r.from, r.to)}</span> · {r.lengthM} m
          </>
        }
      >
        <StatusBadge status={r.status} atRisk={r.atRisk} />
      </PageHead>

      <ErrorBox error={error} />
      {r.atRisk && (
        <div className="alert risk">
          <strong>At risk.</strong> {r.atRiskReason}. This stretch does not count towards progress until the layer below is approved again.
        </div>
      )}
      {r.overdue && <div className="alert warn">Waiting {r.waitingHours} hours for inspection (more than 48 h).</div>}
      {data.parent && (
        <div className="alert info">
          Revision of <Link to={`/rfis/${data.parent.id}`}>{data.parent.number}</Link>
          {data.parent.reason ? ` — rejected because: “${data.parent.reason}”` : ''}. Correct the work, then submit.
        </div>
      )}

      <div className="grid2">
        <section className="card">
          <h2>Details</h2>
          <dl className="kv">
            <dt>Raised by</dt>
            <dd>{r.createdByName}</dd>
            <dt>Description</dt>
            <dd>{r.description || '—'}</dd>
            {wasPartial && (
              <>
                <dt>Requested</dt>
                <dd className="mono">{chRange(r.requestedFrom, r.requestedTo)}</dd>
                <dt>Approved part</dt>
                <dd className="mono">{chRange(r.from, r.to)}</dd>
              </>
            )}
            <dt>Submitted</dt>
            <dd>{dt(r.submittedAt)}</dd>
            <dt>Inspection planned</dt>
            <dd>{dt(r.scheduledFor)}</dd>
            <dt>Inspected</dt>
            <dd>{dt(r.inspectedAt)}</dd>
            {r.inspectionNotes && (
              <>
                <dt>Inspection notes</dt>
                <dd>{r.inspectionNotes}</dd>
              </>
            )}
            <dt>Decision</dt>
            <dd>
              {r.decidedAt ? `${dt(r.decidedAt)} by ${r.decidedByName}` : '—'}
              {r.decisionReason && <div className="muted">“{r.decisionReason}”</div>}
            </dd>
            {r.revokedAt && (
              <>
                <dt>Revoked</dt>
                <dd>
                  {dt(r.revokedAt)} — “{r.revokeReason}”
                </dd>
              </>
            )}
          </dl>
        </section>

        <section className="card">
          <h2>Actions</h2>
          {data.canEdit && <EditDraft data={data} onSaved={setData} onError={setError} />}
          <ActionPanel data={data} run={run} />
          {data.actions.length === 0 && !data.canEdit && <p className="muted">Nothing for you to do on this RFI right now.</p>}
        </section>
      </div>

      {data.family.length > 1 && (
        <section className="card">
          <h2>Revisions of {r.rfiNumber}</h2>
          <table className="table">
            <tbody>
              {data.family.map((f) => (
                <tr key={f.id} className={f.id === r.id ? 'current' : ''}>
                  <td>
                    <Link to={`/rfis/${f.id}`}>{f.number}</Link>
                  </td>
                  <td className="mono">{chRange(f.from, f.to)}</td>
                  <td>
                    <StatusBadge status={f.status} atRisk={f.atRisk} />
                  </td>
                  <td>{dt(f.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>History (audit trail)</h2>
        <History entries={data.history} />
      </section>
    </>
  );
}

function ActionPanel({ data, run }: { data: RfiDetail; run: (a: string, b?: Record<string, unknown>) => Promise<void> }) {
  const r = data.rfi;
  const has = (a: string) => data.actions.includes(a);
  const [busy, setBusy] = useState(false);
  const [when, setWhen] = useState(() => localInput(new Date(Date.now() + 24 * 3600_000)));
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [remarks, setRemarks] = useState('');
  const [mode, setMode] = useState<'approve' | 'reject' | 'partial'>('approve');
  const [pFrom, setPFrom] = useState(ch(r.from));
  const [pTo, setPTo] = useState(ch(r.from + Math.floor((r.to - r.from) / 2)));

  const go = async (a: string, body?: Record<string, unknown>) => {
    setBusy(true);
    try {
      await run(a, body);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {has('submit') && (
        <button className="primary" disabled={busy} onClick={() => go('submit')}>
          Submit for inspection
        </button>
      )}
      {has('revise') && (
        <div className="stack">
          <p className="muted">Rejected work can be corrected and raised again as a new revision of the same number.</p>
          <button className="primary" disabled={busy} onClick={() => go('revise')}>
            Create revision R{(data.family.at(-1)?.revision ?? 0) + 1}
          </button>
        </div>
      )}
      {has('schedule') && (
        <div className="stack">
          <label>
            Inspection date and time
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <button className="primary" disabled={busy} onClick={() => go('schedule', { scheduledFor: new Date(when).toISOString() })}>
            Schedule inspection
          </button>
        </div>
      )}
      {has('inspect') && (
        <div className="stack">
          <label>
            Site notes
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Levels, compaction, thickness…" />
          </label>
          <button className="primary" disabled={busy} onClick={() => go('inspect', { notes })}>
            Mark as inspected
          </button>
        </div>
      )}
      {has('approve') && (
        <div className="stack">
          <div className="seg">
            {(['approve', 'partial', 'reject'] as const).map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} type="button">
                {m === 'approve' ? 'Approve' : m === 'partial' ? 'Approve part' : 'Reject'}
              </button>
            ))}
          </div>
          {mode === 'approve' && (
            <>
              <label>
                Remarks (optional)
                <input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
              </label>
              <button className="primary ok" disabled={busy} onClick={() => go('approve', { remarks })}>
                Approve {chRange(r.from, r.to)}
              </button>
            </>
          )}
          {mode === 'partial' && (
            <>
              <div className="row2">
                <label>
                  Approve from
                  <input className="mono" value={pFrom} onChange={(e) => setPFrom(e.target.value)} />
                </label>
                <label>
                  to
                  <input className="mono" value={pTo} onChange={(e) => setPTo(e.target.value)} />
                </label>
              </div>
              <label>
                Why is the rest rejected?
                <input value={reason} onChange={(e) => setReason(e.target.value)} required />
              </label>
              <small className="muted">The rest of {chRange(r.from, r.to)} becomes a new revision for the contractor to correct.</small>
              <button className="primary" disabled={busy || reason.trim().length < 3} onClick={() => go('partly_approve', { approvedFrom: pFrom, approvedTo: pTo, reason })}>
                Approve {pFrom} – {pTo}, reject the rest
              </button>
            </>
          )}
          {mode === 'reject' && (
            <>
              <label>
                Reason for rejection
                <input value={reason} onChange={(e) => setReason(e.target.value)} required />
              </label>
              <button className="primary danger" disabled={busy || reason.trim().length < 3} onClick={() => go('reject', { reason })}>
                Reject
              </button>
            </>
          )}
        </div>
      )}
      {has('revoke') && (
        <div className="stack">
          <p className="muted">Variant B: if a lab test fails on this approved stretch, revoke it. Every RFI above it is flagged at risk.</p>
          <label>
            Reason (e.g. lab test result)
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button className="danger" disabled={busy || reason.trim().length < 3} onClick={() => go('revoke', { reason })}>
            Revoke approval
          </button>
        </div>
      )}
    </div>
  );
}

function EditDraft({ data, onSaved, onError }: { data: RfiDetail; onSaved: (d: RfiDetail) => void; onError: (e: unknown) => void }) {
  const r = data.rfi;
  const [from, setFrom] = useState(ch(r.from));
  const [to, setTo] = useState(ch(r.to));
  const [description, setDescription] = useState(r.description);
  async function save() {
    onError(null);
    try {
      await api(`/rfis/${r.id}`, { method: 'PATCH', body: { from, to, description, version: r.version } });
      onSaved(await api<RfiDetail>(`/rfis/${r.id}`));
    } catch (e) {
      onError(e);
    }
  }
  return (
    <div className="stack edit-draft">
      <div className="row2">
        <label>
          From
          <input className="mono" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      <label>
        Description
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <button onClick={save}>Save draft</button>
    </div>
  );
}

export function History({ entries }: { entries: AuditEntry[] }) {
  if (entries.length === 0) return <p className="muted">No history.</p>;
  return (
    <ol className="timeline">
      {entries.map((e) => (
        <li key={e.id}>
          <div>
            <strong>{ACTION_LABEL[e.action] ?? e.action}</strong> by {e.user_name} <span className="muted">· {dt(e.at)}</span>
          </div>
          <Changes oldV={e.old_value} newV={e.new_value} />
        </li>
      ))}
    </ol>
  );
}

export function Changes({ oldV, newV }: { oldV: Record<string, unknown> | null; newV: Record<string, unknown> | null }) {
  // *_by columns hold user ids; the entry already says who acted, so they are left out here.
  const keys = [...new Set([...Object.keys(oldV ?? {}), ...Object.keys(newV ?? {})])].filter((k) => !k.endsWith('_by'));
  if (keys.length === 0) return null;
  return (
    <table className="changes">
      <tbody>
        {keys.map((k) => (
          <tr key={k}>
            <td className="muted">{k}</td>
            <td className="old">{fmt(k, oldV?.[k])}</td>
            <td>→</td>
            <td className="new">{fmt(k, newV?.[k])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function fmt(k: string, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number' && /_m$/.test(k)) return ch(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return dt(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function localInput(d: Date) {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
}
