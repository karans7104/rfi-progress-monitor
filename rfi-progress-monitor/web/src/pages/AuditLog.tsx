import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AuditEntry } from '../api';
import { ErrorBox, PageHead } from '../components/ui';
import { ACTION_LABEL, dt } from '../format';
import { Changes } from './RfiDetail';

export default function AuditLog() {
  const [entity, setEntity] = useState('');
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<AuditEntry[]>(`/audit?limit=300${entity ? `&entity=${entity}` : ''}`)
      .then(setRows)
      .catch(setError);
  }, [entity]);

  return (
    <>
      <PageHead title="Audit trail" sub="Every change: who, what, old value, new value and when. The database refuses edits and deletes on this table.">
        <select value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">Everything</option>
          <option value="rfi">RFIs</option>
          <option value="monthly_plan">Monthly plans</option>
          <option value="user">Users</option>
          <option value="package">Packages</option>
          <option value="settings">Settings</option>
          <option value="curing_time">Curing times</option>
          <option value="clock">Test clock</option>
        </select>
      </PageHead>
      <ErrorBox error={error} />
      {rows && (
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When (IST)</th>
                <th>Who</th>
                <th>What</th>
                <th>Changes (old → new)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{dt(r.at)}</td>
                  <td>{r.user_name}</td>
                  <td>
                    {ACTION_LABEL[r.action] ?? r.action}{' '}
                    {r.entity === 'rfi' ? <Link to={`/rfis/${r.entity_id}`}>RFI #{r.entity_id}</Link> : <span className="muted">{r.entity} {r.entity_id}</span>}
                  </td>
                  <td>
                    <Changes oldV={r.old_value} newV={r.new_value} />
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
