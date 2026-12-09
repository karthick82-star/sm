import { useMemo, useState } from "react";
import { BarChart, DonutChart } from "../Charts";
import AdminMap from "./AdminMap";
import { dkey, fmtDate, growthPct, inRange, tsMs } from "./adminUtils";

export function OverviewTab({ users, mechs, bookings, payments, complaints }) {
  const customers = users.filter((u) => u.role === "customer");
  const paid = payments.filter((p) => p.status === "paid");
  const totalRev = paid.reduce((s, p) => s + (p.amount || 0), 0);
  const monthRev = paid.filter((p) => inRange(p.createdAt, "30d")).reduce((s, p) => s + (p.amount || 0), 0);
  const revGrowth = growthPct(paid, (p) => p.amount || 0, 30);
  const bkGrowth = growthPct(bookings, () => 1, 30);

  const online = mechs.filter((m) => m.available).length;
  const pendingApp = mechs.filter((m) => !m.approved).length;
  const completed = bookings.filter((b) => b.status === "completed").length;
  const cancelled = bookings.filter((b) => b.status === "rejected").length;
  const pendingBk = bookings.filter((b) => !["completed", "rejected"].includes(b.status)).length;

  const today = new Date().toLocaleDateString("en-CA");
  const todayBk = bookings.filter((b) => dkey(b.createdAt) === today).length;

  const rated = mechs.filter((m) => m.ratingCount > 0);
  const avgRating = rated.length
    ? (rated.reduce((s, m) => s + m.ratingAvg * m.ratingCount, 0) / rated.reduce((s, m) => s + m.ratingCount, 0)).toFixed(1)
    : "—";

  const kpis = [
    ["Total Customers", customers.length, `${growthPct(customers, () => 1, 30)}% (30d)`],
    ["Mechanics", `${mechs.length}`, `${online} online · ${mechs.length - online} offline`],
    ["Total Bookings", bookings.length, `${todayBk} today · ${bkGrowth >= 0 ? "+" : ""}${bkGrowth}% (30d)`],
    ["Total Revenue", `₹${totalRev.toLocaleString("en-IN")}`, `₹${monthRev.toLocaleString("en-IN")} (30d) · ${revGrowth >= 0 ? "+" : ""}${revGrowth}%`],
    ["Pending Approvals", pendingApp, "Mechanics awaiting review"],
    ["Avg Rating", avgRating, `${rated.reduce((s, m) => s + m.ratingCount, 0)} reviews`],
  ];

  const recent = useMemo(() => {
    const items = [
      ...bookings.slice(0, 6).map((b) => ({ id: `b-${b.id}`, ts: tsMs(b.createdAt), text: `Booking: ${b.customerName} → ${b.mechanicName} (${b.service} · ${b.status})` })),
      ...paid.slice(0, 4).map((p) => ({ id: `p-${p.id}`, ts: tsMs(p.createdAt), text: `Payment: ₹${p.amount} (${p.receipt || p.id})` })),
      ...complaints.slice(0, 4).map((c) => ({ id: `c-${c.id}`, ts: tsMs(c.createdAt), text: `Complaint (${c.status}): ${c.reason || c.message || c.id}` })),
    ];
    return items.sort((a, b) => b.ts - a.ts).slice(0, 8);
  }, [bookings, paid, complaints]);

  return (
    <div className="stack">
      <div className="stats">
        {kpis.map(([k, v, sub]) => (
          <div key={k} className="card stat">
            <small>{k}</small>
            <h2>{v}</h2>
            <small className="muted">{sub}</small>
          </div>
        ))}
      </div>

      <div className="grid2">
        <div className="card">
          <h3>Booking Breakdown</h3>
          <DonutChart
            segments={[
              { label: "Completed", value: completed, color: "#16a34a" },
              { label: "Active / Pending", value: pendingBk, color: "#ff7a00" },
              { label: "Cancelled / Rejected", value: cancelled, color: "#dc2626" },
            ]}
          />
        </div>
        <div className="card">
          <h3>Recent Activity</h3>
          {recent.length === 0 && <p className="muted">No recent activity yet.</p>}
          {recent.map((r) => (
            <div key={r.id} className="note">
              <div>{r.text}</div>
              <small className="muted">{r.ts ? fmtDate({ seconds: r.ts / 1000 }) : "—"}</small>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function AnalyticsTab({ users, mechs, bookings, payments, range }) {
  const [period, setPeriod] = useState("daily");
  const scopedBookings = useMemo(() => bookings.filter((b) => inRange(b.createdAt, range)), [bookings, range]);
  const scopedPayments = useMemo(() => payments.filter((p) => inRange(p.createdAt, range)), [payments, range]);

  const revSeries = useMemo(() => {
    const map = {};
    scopedPayments.filter((p) => p.status === "paid").forEach((p) => {
      if (!p.createdAt?.seconds) return;
      const d = new Date(p.createdAt.seconds * 1000);
      let k;
      if (period === "daily") k = d.toLocaleDateString("en-CA").slice(5);
      else if (period === "weekly") k = `W${Math.ceil(d.getDate() / 7)} ${d.toLocaleString("en", { month: "short" })}`;
      else if (period === "monthly") k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      else k = String(d.getFullYear());
      map[k] = (map[k] || 0) + (p.amount || 0);
    });
    const entries = Object.entries(map).slice(-10).map(([label, value]) => ({ label, value }));
    return entries.length ? entries : [{ label: "No data", value: 0 }];
  }, [scopedPayments, period]);

  const byService = useMemo(() => {
    const map = {};
    scopedBookings.forEach((b) => {
      if (b.paymentStatus === "paid" && b.quote) map[b.service] = (map[b.service] || 0) + Number(b.quote);
    });
    const entries = Object.entries(map).map(([label, value]) => ({ label, value }));
    return entries.length ? entries : [{ label: "No data", value: 0 }];
  }, [scopedBookings]);

  const topMechs = useMemo(() => {
    const map = {};
    scopedBookings.filter((b) => b.status === "completed").forEach((b) => {
      map[b.mechanicName || b.mechanicId] = (map[b.mechanicName || b.mechanicId] || 0) + 1;
    });
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value }));
    return entries.length ? entries : [{ label: "No data", value: 0 }];
  }, [scopedBookings]);

  const paidCnt = scopedPayments.filter((p) => p.status === "paid").length;
  const failCnt = scopedPayments.filter((p) => p.status === "failed").length;
  const compRate = scopedBookings.length
    ? Math.round((scopedBookings.filter((b) => b.status === "completed").length / scopedBookings.length) * 100)
    : 0;
  const custCount = users.filter((u) => u.role === "customer" && inRange(u.createdAt, range)).length;

  return (
    <div className="stack">
      <div className="stats">
        <div className="card stat"><small>Completion Rate</small><h2>{compRate}%</h2></div>
        <div className="card stat"><small>New Customers</small><h2>{custCount}</h2></div>
        <div className="card stat"><small>Paid Transactions</small><h2>{paidCnt}</h2></div>
        <div className="card stat"><small>Failed Transactions</small><h2>{failCnt}</h2></div>
      </div>

      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <h3>Revenue ({period})</h3>
          <div className="tabs">
            {["daily", "weekly", "monthly", "yearly"].map((p) => (
              <button key={p} className={`tab ${period === p ? "on" : ""}`} onClick={() => setPeriod(p)}>
                {p}
              </button>
            ))}
          </div>
        </div>
        <BarChart data={revSeries} money />
      </div>

      <div className="grid2">
        <div className="card"><h3>Revenue by Service</h3><BarChart data={byService} money /></div>
        <div className="card"><h3>Top Mechanics (Completed Jobs)</h3><BarChart data={topMechs} /></div>
      </div>
    </div>
  );
}

export function LiveMapTab({ mechs, bookings }) {
  const [focusLoc, setFocusLoc] = useState(null);
  const withLoc = mechs.filter((m) => m.location?.lat && m.location?.lng);
  const activeBk = bookings.filter((b) => !["completed", "rejected"].includes(b.status));

  return (
    <div className="grid2">
      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <h3>Live Fleet & Requests</h3>
          <span className="badge ok">{mechs.filter((m) => m.available).length} Online</span>
        </div>
        <AdminMap mechanics={mechs} bookings={bookings} focusLoc={focusLoc} />
      </div>
      <div className="card">
        <h3>Mechanics with GPS ({withLoc.length})</h3>
        <div className="list" style={{ maxHeight: 220 }}>
          {withLoc.length === 0 && <p className="muted">No live mechanic locations reported yet.</p>}
          {withLoc.map((m) => (
            <div key={m.id} className="row clickable" onClick={() => setFocusLoc(m.location)}>
              <span><b>{m.name}</b></span>
              <span className={`badge ${m.available ? "ok" : ""}`}>{m.available ? "Online" : "Offline"}</span>
            </div>
          ))}
        </div>
        <h3 style={{ marginTop: 14 }}>Active Requests ({activeBk.length})</h3>
        <div className="list" style={{ maxHeight: 160 }}>
          {activeBk.length === 0 && <p className="muted">No active service requests.</p>}
          {activeBk.map((b) => (
            <div key={b.id} className="row clickable" onClick={() => b.customerLocation && setFocusLoc(b.customerLocation)}>
              <span>{b.customerName} → {b.mechanicName}</span>
              <span className="badge warn">{b.status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
