import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../App';
import { Empty, ErrorBox, PageHead } from '../components/ui';
import { dt, dateOnly } from '../format';

interface Stuck {
  stuck: Array<{ packageCode: string; layer: string; nextLayer: string; label: string; lengthM: number; rfiId: number; rfiNumber: string; approvedAt: string; daysSinceApproval: number }>;
  waiting: Array<{ packageCode: string; rfiId: number; rfiNumber: string; layer: string; status: string; label: string; submittedAt: string; hoursWaiting: number }>;
}

export default function Attention() {
  const { meta } = useApp();
  const [pkg, setPkg] = useState('');
  const [data, setData] = useState<Stuck | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<Stuck>(`/stuck${pkg ? `?packageId=${pkg}` : ''}`)
      .then(setData)
      .catch(setError);
  }, [pkg]);

  return (
    <>
      <PageHead title="Stuck stretches & overdue inspections" sub="Where work has stopped, worked out from RFIs.">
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
      </PageHead>
      <ErrorBox error={error} />
      {data && (
        <>
          <section className="card">
            <h2>RFIs waiting more than 48 hours for inspection ({data.waiting.length})</h2>
            {data.waiting.length === 0 ? (
              <Empty>Nothing is waiting more than 48 hours.</Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>RFI</th>
                    <th>Layer</th>
                    <th>Chainage</th>
                    <th>Status</th>
                    <th>Submitted</th>
                    <th className="num">Waiting</th>
                  </tr>
                </thead>
                <tbody>
                  {data.waiting.map((w) => (
                    <tr key={w.rfiId}>
                      <td>
                        <Link to={`/rfis/${w.rfiId}`}>{w.rfiNumber}</Link>
                      </td>
                      <td>{w.layer}</td>
                      <td className="mono">{w.label}</td>
                      <td>{w.status.toLowerCase()}</td>
                      <td>{dt(w.submittedAt)}</td>
                      <td className="num warn-text">{w.hoursWaiting} h</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="card">
            <h2>Approved over 30 days ago, next layer not started ({data.stuck.length})</h2>
            {data.stuck.length === 0 ? (
              <Empty>No stuck stretches.</Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Package</th>
                    <th>Layer approved</th>
                    <th>Stretch</th>
                    <th className="num">Length</th>
                    <th>Waiting for</th>
                    <th>Approved</th>
                    <th className="num">Days</th>
                  </tr>
                </thead>
                <tbody>
                  {data.stuck.map((s, i) => (
                    <tr key={i}>
                      <td>{s.packageCode}</td>
                      <td>
                        {s.layer} (<Link to={`/rfis/${s.rfiId}`}>{s.rfiNumber}</Link>)
                      </td>
                      <td className="mono">{s.label}</td>
                      <td className="num">{s.lengthM} m</td>
                      <td>{s.nextLayer}</td>
                      <td>{dateOnly(s.approvedAt)}</td>
                      <td className="num warn-text">{s.daysSinceApproval}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </>
  );
}
