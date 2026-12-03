import type { ReactNode } from 'react';
import { ApiError, type Status } from '../api';
import { useApp } from '../App';
import { STATUS_LABEL } from '../format';

export function StatusBadge({ status, atRisk }: { status: Status; atRisk?: boolean }) {
  return (
    <span className="badges">
      <span className={`badge s-${status.toLowerCase()}`}>{STATUS_LABEL[status]}</span>
      {atRisk && <span className="badge s-risk">At risk</span>}
    </span>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const stretches: Array<{ label: string }> | undefined = e.details?.stretches;
  const errors: string[] | undefined = e.details?.errors;
  return (
    <div className="alert error" role="alert">
      <strong>{e.status === 409 ? 'Not applied' : e.status === 422 ? 'Refused by the rules' : 'Error'}</strong>
      <div>{e.message ?? String(error)}</div>
      {stretches && stretches.length > 1 && (
        <ul>
          {stretches.map((s) => (
            <li key={s.label}>{s.label}</li>
          ))}
        </ul>
      )}
      {errors && (
        <ul>
          {errors.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PackagePicker() {
  const { meta, packageId, setPackageId } = useApp();
  if (meta.packages.length <= 1) {
    const p = meta.packages[0];
    return p ? <span className="pill">{p.code} · {p.name}</span> : null;
  }
  return (
    <label className="inline">
      Package{' '}
      <select value={packageId} onChange={(e) => setPackageId(Number(e.target.value))}>
        {meta.packages.map((p) => (
          <option key={p.id} value={p.id}>
            {p.code} · {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      <div className="head-tools">{children}</div>
    </header>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
