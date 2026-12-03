import { useState } from 'react';
import { api, session } from '../api';
import { ErrorBox } from '../components/ui';

const DEMO = [
  ['apex', 'Contractor – Apex Infra (PKG-1)'],
  ['buildright', 'Contractor – BuildRight (PKG-2)'],
  ['eng1', 'Engineer – Ravi Kumar (PKG-1)'],
  ['eng2', 'Engineer – Anita Sharma (PKG-1)'],
  ['eng3', 'Engineer – Suresh Patel (PKG-2)'],
  ['pm', 'Project manager'],
  ['admin', 'Admin'],
];

export default function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [username, setUsername] = useState('');
  const [pw, setPw] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(u = username, p = pw) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ jwt: string }>('/auth/login', { body: { username: u, password: p } });
      session.set(res.jwt);
      onLoggedIn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form
        className="card login-card"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h1>RFI &amp; Progress Monitor</h1>
        <p className="muted">Requests for inspection, layer by layer, with progress worked out only from approvals.</p>
        <label>
          Username
          <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </label>
        <label>
          Password
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
        </label>
        <ErrorBox error={error} />
        <button className="primary" disabled={busy || !username || !pw}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="demo">
          <div className="muted small">Demo accounts (password <code>demo123</code>) — click to sign in:</div>
          {DEMO.map(([u, label]) => (
            <button type="button" key={u} className="chip" onClick={() => submit(u, 'demo123')} disabled={busy}>
              <code>{u}</code> {label}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
}
