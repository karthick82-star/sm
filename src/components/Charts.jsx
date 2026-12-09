import { useState } from "react";

// Interactive SVG bar chart with hover tooltip.
export function BarChart({ data, money = false, height = 150 }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const fmt = (v) => (v ? (money ? "₹" : "") + Math.round(v).toLocaleString("en-IN") : "0");
  const w = Math.max(1, data.length) * 60;

  return (
    <div style={{ position: "relative" }}>
      {hover && (
        <div className="chart-tip">
          <b>{hover.label}</b>: {fmt(hover.value)}
        </div>
      )}
      <svg viewBox={`0 0 ${w} ${height + 30}`} width="100%" role="img">
        {data.map((d, i) => {
          const h = (d.value / max) * height;
          const x = i * 60 + 10;
          return (
            <g key={d.label} onMouseEnter={() => setHover(d)} onMouseLeave={() => setHover(null)}>
              <rect className="bar" x={x} y={height - h} width="40" height={h} rx="6" fill="#ff7a00" />
              <text x={x + 20} y={height - h - 5} textAnchor="middle" fontSize="11" fill="#0b1f3a">
                {d.value ? fmt(d.value) : ""}
              </text>
              <text x={x + 20} y={height + 16} textAnchor="middle" fontSize="10" fill="#6b7a90">
                {d.label}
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
      <svg viewBox="0 0 120 120" width="120" height="120" role="img">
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
