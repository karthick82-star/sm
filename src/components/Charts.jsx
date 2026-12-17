import { useState } from "react";

// Interactive SVG bar chart with hover tooltip, gridlines, and responsive sizing.
export function BarChart({ data = [], money = false, height = 160 }) {
  const [hover, setHover] = useState(null);
  const valid = Array.isArray(data) ? data : [];
  const hasValues = valid.some((d) => Number(d.value) > 0);
  if (valid.length === 0 || !hasValues) {
    return <p className="muted" style={{ padding: "12px 0" }}>No chart data yet.</p>;
  }

  const max = Math.max(1, ...valid.map((d) => Number(d.value) || 0));
  const fmt = (v) => (v ? (money ? "₹" : "") + Math.round(v).toLocaleString("en-IN") : "0");
  const slot = 72;
  const minW = 420;
  const contentW = valid.length * slot;
  const w = Math.max(minW, contentW);
  const offsetX = Math.max(0, (w - contentW) / 2);
  const topPad = 24;
  const bottomPad = 28;
  const svgH = height + topPad + bottomPad;

  return (
    <div className="chart-wrap">
      {hover && (
        <div className="chart-tip">
          <b>{hover.label}</b>: {fmt(hover.value)}
        </div>
      )}
      <svg
        viewBox={`0 0 ${w} ${svgH}`}
        style={{ width: "100%", minWidth: valid.length > 6 ? `${contentW}px` : "100%", height: "auto", maxHeight: 230, display: "block" }}
        role="img"
        aria-label="Bar chart"
      >
        {[0.25, 0.5, 0.75, 1].map((frac) => {
          const gy = topPad + height * (1 - frac);
          return (
            <line
              key={frac}
              x1="0"
              x2={w}
              y1={gy}
              y2={gy}
              stroke="#e4e8ef"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
          );
        })}
        <line x1="0" x2={w} y1={topPad + height} y2={topPad + height} stroke="#cbd5e1" strokeWidth="1.5" />

        {valid.map((d, i) => {
          const val = Number(d.value) || 0;
          const barH = val > 0 ? Math.max(4, (val / max) * height) : 0;
          const barW = 38;
          const x = offsetX + i * slot + (slot - barW) / 2;
          const y = topPad + height - barH;
          const lbl = String(d.label || "");
          const shortLbl = lbl.length > 10 ? `${lbl.slice(0, 9)}…` : lbl;
          return (
            <g key={`${lbl}-${i}`} onMouseEnter={() => setHover(d)} onMouseLeave={() => setHover(null)}>
              <rect className="bar" x={x} y={y} width={barW} height={barH} rx="6" fill="#ff7a00" />
              <text x={x + barW / 2} y={y - 6} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0b1f3a">
                {val ? fmt(val) : ""}
              </text>
              <text x={x + barW / 2} y={topPad + height + 18} textAnchor="middle" fontSize="11" fill="#6b7a90">
                {shortLbl}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// Lightweight SVG donut breakdown chart.
export function DonutChart({ segments }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (!total) return <p className="muted">No data yet.</p>;
  let acc = 0;
  const r = 42;
  const c = 2 * Math.PI * r;

  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 120 120" width="120" height="120" style={{ flexShrink: 0 }} role="img" aria-label="Donut breakdown chart">
        {segments.map((seg) => {
          const dash = (seg.value / total) * c;
          const offset = -acc;
          acc += dash;
          return (
            <circle
              key={seg.label}
              cx="60"
              cy="60"
              r={r}
              fill="none"
              stroke={seg.color}
              strokeWidth="16"
              strokeDasharray={`${dash} ${c - dash}`}
              strokeDashoffset={offset}
              transform="rotate(-90 60 60)"
            >
              <title>{seg.label}: {seg.value}</title>
            </circle>
          );
        })}
        <text x="60" y="64" textAnchor="middle" fontSize="14" fontWeight="700" fill="#0b1f3a">{total}</text>
      </svg>
      <div className="donut-legend">
        {segments.map((seg) => (
          <div key={seg.label} className="legend-row">
            <span className="legend-dot" style={{ background: seg.color }} />
            <span>{seg.label}</span>
            <b>{seg.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}
