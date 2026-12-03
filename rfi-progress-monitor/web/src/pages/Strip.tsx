import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Status } from '../api';
import { useApp } from '../App';
import { ErrorBox, PackagePicker, PageHead, StatusBadge } from '../components/ui';
import { ch, chRange, parseCh } from '../format';

type StripStatus = 'approved' | 'at_risk' | 'under_inspection' | 'rejected' | 'not_started';
interface StripData {
  package: { id: number; code: string; name: string; start: number; end: number };
  layers: Array<{ id: number; code: string; name: string; seq: number; segments: Array<{ from: number; to: number; status: StripStatus }> }>;
  rfis: Array<{ id: number; number: string; layerId: number; from: number; to: number; status: Status; atRisk: boolean }>;
}

export const STRIP_COLORS: Record<StripStatus, string> = {
  approved: '#3f9a4b',
  at_risk: '#8e5bd0',
  under_inspection: '#e4a72b',
  rejected: '#d2493c',
  not_started: '#e3e7ed',
};
const LABEL: Record<StripStatus, string> = {
  approved: 'Approved',
  at_risk: 'At risk (layer below revoked)',
  under_inspection: 'Under inspection',
  rejected: 'Rejected / revoked',
  not_started: 'Not started',
};

const W = 1100;
const LEFT = 70;
const ROW = 34;
const TOP = 10;

export default function Strip() {
  const { packageId, meta } = useApp();
  const [data, setData] = useState<StripData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [win, setWin] = useState<{ from: number; to: number } | null>(null);
  const [fromIn, setFromIn] = useState('');
  const [toIn, setToIn] = useState('');
  const [picked, setPicked] = useState<{ layerId: number; from: number; to: number; status: StripStatus } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!packageId) return;
    setPicked(null);
    api<StripData>(`/packages/${packageId}/strip`)
      .then((d) => {
        setData(d);
        setWin({ from: d.package.start, to: d.package.end });
        setFromIn(ch(d.package.start));
        setToIn(ch(d.package.end));
      })
      .catch(setError);
  }, [packageId]);

  const rows = useMemo(() => (data ? [...data.layers].sort((a, b) => b.seq - a.seq) : []), [data]); // top layer first
  if (error) return <ErrorBox error={error} />;
  if (!data || !win) return <div className="muted">Loading…</div>;

  const span = win.to - win.from;
  const x = (m: number) => LEFT + ((Math.min(Math.max(m, win.from), win.to) - win.from) / span) * (W - LEFT - 10);
  const H = TOP + rows.length * ROW + 34;
  const tickStep = span > 10000 ? 1000 : span > 4000 ? 500 : span > 1500 ? 200 : 100;
  const ticks: number[] = [];
  for (let t = Math.ceil(win.from / tickStep) * tickStep; t <= win.to; t += tickStep) ticks.push(t);

  const applyWindow = () => {
    const f = parseCh(fromIn);
    const t = parseCh(toIn);
    if (f !== null && t !== null && t > f) setWin({ from: Math.max(f, data.package.start), to: Math.min(t, data.package.end) });
  };
  const zoom = (from: number, to: number) => {
    setWin({ from, to });
    setFromIn(ch(from));
    setToIn(ch(to));
  };

  const pickedRfis = picked
    ? data.rfis.filter((r) => r.layerId === picked.layerId && r.from < picked.to && picked.from < r.to)
    : [];

  return (
    <>
      <PageHead title="Strip view" sub="Chainage across, layers down. Colours come only from RFIs. Click a stretch to see its RFIs.">
        <PackagePicker />
      </PageHead>
      <div className="card filters">
        <label className="inline">
          From <input className="mono short" value={fromIn} onChange={(e) => setFromIn(e.target.value)} />
        </label>
        <label className="inline">
          To <input className="mono short" value={toIn} onChange={(e) => setToIn(e.target.value)} />
        </label>
        <button onClick={applyWindow}>Zoom</button>
        <button onClick={() => zoom(data.package.start, data.package.end)}>Whole package</button>
        {[0, 5000, 10000, 15000].map((s) => (
          <button key={s} className="ghost" onClick={() => zoom(s, s + 5000)}>
            {ch(s)}–{ch(s + 5000)}
          </button>
        ))}
        <span className="spacer" />
        <button onClick={() => exportPng(svgRef.current, `${data.package.code}-strip.png`)}>Export PNG</button>
      </div>

      <div className="card strip-card">
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="strip" role="img" aria-label={`Strip view of ${data.package.code}`}>
          <rect x="0" y="0" width={W} height={H} fill="#ffffff" />
          {rows.map((l, i) => (
            <g key={l.id}>
              <text x={8} y={TOP + i * ROW + ROW / 2 + 4} className="strip-label">
                {l.code}
              </text>
              {l.segments.map((s) => {
                if (s.to <= win.from || s.from >= win.to) return null;
                const isPicked = picked && picked.layerId === l.id && picked.from === s.from && picked.to === s.to;
                return (
                  <rect
                    key={`${s.from}-${s.to}`}
                    x={x(s.from)}
                    y={TOP + i * ROW + 3}
                    width={Math.max(1, x(s.to) - x(s.from))}
                    height={ROW - 6}
                    fill={STRIP_COLORS[s.status]}
                    stroke={isPicked ? '#111' : '#fff'}
                    strokeWidth={isPicked ? 2 : 0.5}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setPicked({ layerId: l.id, ...s })}
                  >
                    <title>
                      {l.code} {chRange(s.from, s.to)}: {LABEL[s.status]}
                    </title>
                  </rect>
                );
              })}
            </g>
          ))}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={TOP} y2={TOP + rows.length * ROW + 4} stroke="#00000018" />
              <text x={x(t)} y={TOP + rows.length * ROW + 20} textAnchor="middle" className="strip-tick">
                {ch(t)}
              </text>
            </g>
          ))}
        </svg>
        <div className="legend">
          {(Object.keys(STRIP_COLORS) as StripStatus[])
            .filter((s) => s !== 'at_risk' || meta.variants.includes('B'))
            .map((s) => (
              <span key={s}>
                <i style={{ background: STRIP_COLORS[s] }} /> {LABEL[s]}
              </span>
            ))}
        </div>
      </div>

      {picked && (
        <div className="card">
          <h2>
            {data.layers.find((l) => l.id === picked.layerId)?.code} · <span className="mono">{chRange(picked.from, picked.to)}</span> ·{' '}
            {LABEL[picked.status]}
          </h2>
          {pickedRfis.length === 0 ? (
            <p className="muted">No RFIs have been raised on this stretch for this layer.</p>
          ) : (
            <table className="table">
              <tbody>
                {pickedRfis.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/rfis/${r.id}`}>{r.number}</Link>
                    </td>
                    <td className="mono">{chRange(r.from, r.to)}</td>
                    <td>
                      <StatusBadge status={r.status} atRisk={r.atRisk} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}

function exportPng(svg: SVGSVGElement | null, name: string) {
  if (!svg) return;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = '.strip-label{font:600 13px system-ui,sans-serif;fill:#333}.strip-tick{font:11px system-ui,sans-serif;fill:#555}';
  clone.prepend(style);
  const vb = svg.viewBox.baseVal;
  const scale = 2;
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = vb.width * scale;
    canvas.height = vb.height * scale;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
}
