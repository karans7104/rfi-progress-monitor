import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, type Meta, session, setUnauthorizedHandler } from './api';
import { ROLE_LABEL } from './format';
import Admin from './pages/Admin';
import Attention from './pages/Attention';
import AuditLog from './pages/AuditLog';
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import RfiDetailPage from './pages/RfiDetail';
import RfiList from './pages/RfiList';
import RfiNew from './pages/RfiNew';
import Strip from './pages/Strip';

interface AppCtx {
  meta: Meta;
  reloadMeta: () => Promise<void>;
  packageId: number;
  setPackageId: (id: number) => void;
}
const Ctx = createContext<AppCtx | null>(null);
export const useApp = () => useContext(Ctx)!;

export default function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(!!session.get());
  const [packageId, setPackageIdState] = useState<number>(() => Number(readPref('pkg')) || 0);
  const navigate = useNavigate();

  const logout = useCallback(() => {
    session.set(null);
    setMeta(null);
    navigate('/login');
  }, [navigate]);

  const reloadMeta = useCallback(async () => {
    const m = await api<Meta>('/meta');
    setMeta(m);
    setPackageIdState((cur) => (m.packages.some((p) => p.id === cur) ? cur : m.packages[0]?.id ?? 0));
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (session.get()) {
      reloadMeta()
        .catch(() => logout())
        .finally(() => setLoading(false));
    }
  }, [logout, reloadMeta]);

  const setPackageId = (id: number) => {
    setPackageIdState(id);
    writePref('pkg', String(id));
  };

  if (loading) return <div className="center muted">Loading…</div>;
  if (!meta) {
    return (
      <Routes>
        <Route path="*" element={<Login onLoggedIn={() => reloadMeta().then(() => navigate('/'))} />} />
      </Routes>
    );
  }

  const home = meta.user.role === 'pm' || meta.user.role === 'admin' ? '/dashboard' : '/rfis';
  return (
    <Ctx.Provider value={{ meta, reloadMeta, packageId, setPackageId }}>
      <div className="shell">
        <Sidebar onLogout={logout} />
        <main className="main">
          <Routes>
            <Route path="/" element={<Navigate to={home} replace />} />
            <Route path="/rfis" element={<RfiList />} />
            <Route path="/rfis/new" element={<RfiNew />} />
            <Route path="/rfis/:id" element={<RfiDetailPage />} />
            <Route path="/strip" element={<Strip />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/attention" element={<Attention />} />
            <Route path="/audit" element={<AuditLog />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="*" element={<Navigate to={home} replace />} />
          </Routes>
        </main>
      </div>
    </Ctx.Provider>
  );
}

function Sidebar({ onLogout }: { onLogout: () => void }) {
  const { meta } = useApp();
  const role = meta.user.role;
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [loc.pathname]);
  const links: Array<[string, string, boolean]> = [
    ['/dashboard', 'Progress dashboard', true],
    ['/strip', 'Strip view', true],
    ['/rfis', role === 'engineer' ? 'Inspection inbox' : 'RFIs', true],
    ['/rfis/new', 'Raise an RFI', role === 'contractor'],
    ['/attention', 'Stuck & overdue', true],
    ['/audit', 'Audit trail', role === 'admin' || role === 'pm'],
    ['/admin', 'Admin', role === 'admin'],
  ];
  return (
    <aside className={`side ${open ? 'open' : ''}`}>
      <div className="brand">
        <span className="logo" aria-hidden>
          ▤
        </span>
        <div>
          <strong>RFI Monitor</strong>
          <small>Layer-wise road progress</small>
        </div>
        <button className="menu-btn" onClick={() => setOpen(!open)} aria-label="Menu">
          ☰
        </button>
      </div>
      <nav>
        {links
          .filter(([, , show]) => show)
          .map(([to, label]) => (
            <NavLink key={to} to={to} end={to === '/rfis'}>
              {label}
            </NavLink>
          ))}
      </nav>
      <div className="who">
        <div>{meta.user.name}</div>
        <small>
          {ROLE_LABEL[meta.user.role]}
          {meta.user.company ? ` · ${meta.user.company}` : ''}
        </small>
        {meta.variants.length > 0 && <small className="variants">Variants on: {meta.variants.join(', ')}</small>}
        <button className="link" onClick={onLogout}>
          Log out
        </button>
      </div>
    </aside>
  );
}

function readPref(k: string) {
  try {
    return localStorage.getItem(`rfi.pref.${k}`);
  } catch {
    return null;
  }
}
function writePref(k: string, v: string) {
  try {
    localStorage.setItem(`rfi.pref.${k}`, v);
  } catch {
    /* ignore */
  }
}
