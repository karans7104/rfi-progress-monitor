import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Rfi } from '../api';
import { useApp } from '../App';
import { Empty, ErrorBox, PageHead, StatusBadge } from '../components/ui';
import { STATUS_LABEL, chRange, dt } from '../format';

const STATUS_FILTERS: Array<[string, string]> = [
  ['', 'All statuses'],
  ['SUBMITTED,SCHEDULED,INSPECTED', 'Waiting for engineer'],
  ['DRAFT', 'Drafts'],
  ['REJECTED', 'Rejected'],
  ['APPROVED,PARTLY_APPROVED', 'Approved'],
  ...Object.entries(STATUS_LABEL),
];

export default function RfiList() {
  const { meta } = useApp();
  const navigate = useNavigate();
  const isEngineer = meta.user.role === 'engineer';
  const [pkg, setPkg] = useState('');
  const [layer, setLayer] = useState('');
  const [status, setStatus] = useState(isEngineer ? 'SUBMITTED,SCHEDULED,INSPECTED' : '');
  const [overdue, setOverdue] = useState(false);
  const [rows, setRows] = useState<Rfi[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (pkg) qs.set('packageId', pkg);
    if (layer) qs.set('layerId', layer);
    if (status) qs.set('status', status);
    if (overdue) qs.set('overdue', 'true');
    api<Rfi[]>(`/rfis?${qs}`)
      .then(setRows)
      .catch(setError);
  }, [pkg, layer, status, overdue]);

  return (
    <>
      <PageHead
        title={isEngineer ? 'Inspection inbox' : 'Requests for inspection'}
        sub={isEngineer ? 'RFIs on the packages you are assigned to.' : 'Every RFI you can see, newest activity first.'}
      >
        {meta.user.role === 'contractor' && (
          <Link className="button primary" to="/rfis/new">
            + Raise an RFI
          </Link>
        )}
      </PageHead>
      <div className="filters card">
        {meta.packages.length > 1 && (
          <select value={pkg} onChange={(e) => setPkg(e.target.value)}>
            <option value="">All packages</option>
            {meta.packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code}
              </option>
            ))}
          </select>
        )}
        <select value={layer} onChange={(e) => setLayer(e.target.value)}>
          <option value="">All layers</option>
          {meta.layers.map((l) => (
            <option key={l.id} value={l.id}>
              {l.code} – {l.name}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUS_FILTERS.map(([v, label]) => (
            <option key={v + label} value={v}>
              {label}
            </option>
          ))}
        </select>
        <label className="inline">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> Only waiting &gt; 48 h
        </label>
      </div>
      <ErrorBox error={error} />
      {rows && rows.length === 0 && <Empty>No RFIs match these filters.</Empty>}
      {rows && rows.length > 0 && (
        <div className="card table-wrap">
          <table className="table clickable">
            <thead>
              <tr>
                <th>RFI</th>
                <th>Layer</th>
                <th>Chainage</th>
                <th className="num">Length</th>
                <th>Status</th>
                <th>Submitted</th>
                <th>Waiting</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => navigate(`/rfis/${r.id}`)}>
                  <td>
                    <Link to={`/rfis/${r.id}`} onClick={(e) => e.stopPropagation()}>
                      {r.number}
                    </Link>
                  </td>
                  <td>{r.layerCode}</td>
                  <td className="mono">{chRange(r.from, r.to)}</td>
                  <td className="num">{r.lengthM} m</td>
                  <td>
                    <StatusBadge status={r.status} atRisk={r.atRisk} />
                  </td>
                  <td>{dt(r.submittedAt)}</td>
                  <td className={r.overdue ? 'warn-text' : ''}>
                    {r.waitingHours !== null ? `${r.waitingHours} h${r.overdue ? ' – overdue' : ''}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
