import { useMemo, useState } from "react";
import { doc, setDoc, updateDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { apiPost } from "../../utils/api";
import StatusTracker from "../StatusTracker";
import { DEFAULT_SERVICES } from "../../utils/services";
import { PAGE_SIZE, dkey, downloadCsv, fmtDate, inRange } from "./adminUtils";

export function BookingsTab({ bookings, mechs, search, range, setErr }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [mechFilter, setMechFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const changeStatus = async (id, status, reason = "Cancelled by Admin") => {
    setBusyId(id);
    try {
      await apiPost(`/api/bookings/${id}/status`, { status, reason });
    } catch (e) { setErr?.(e.message); }
    setBusyId(null);
  };

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bookings.filter((b) => {
      if (!inRange(b.createdAt, range)) return false;
      if (statusFilter !== "all" && b.status !== statusFilter) return false;
      if (mechFilter !== "all" && b.mechanicId !== mechFilter) return false;
      if (q && !`${b.id} ${b.customerName} ${b.mechanicName} ${b.service} ${b.vehicle}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [bookings, search, range, statusFilter, mechFilter]);

  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const slice = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="stack">
      <div className="card admin-bar">
        <div className="actions" style={{ marginTop: 0 }}>
          <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="all">All Statuses</option>
            {["pending", "accepted", "on_the_way", "arrived", "repairing", "completed", "rejected"].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select value={mechFilter} onChange={(e) => { setMechFilter(e.target.value); setPage(1); }}>
            <option value="all">All Mechanics</option>
            {mechs.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>
        <button className="btn ghost" onClick={() => downloadCsv(list.map((b) => ({
          id: b.id, customer: b.customerName, mechanic: b.mechanicName, service: b.service,
          vehicle: b.vehicle, status: b.status, quote: b.quote ?? "", payment: b.paymentStatus, date: dkey(b.createdAt),
        })), "bookings.csv")}>Export CSV</button>
      </div>

      <div className="card table-wrap">
        {slice.length === 0 ? <p className="muted">No bookings found.</p> : (
          <table className="adm-table">
            <thead>
              <tr><th>ID</th><th>Customer → Mechanic</th><th>Service / Vehicle</th><th>Status / OTP</th><th>Quote / Payment</th><th></th></tr>
            </thead>
            <tbody>
              {slice.map((b) => (
                <tr key={b.id}>
                  <td><code>{b.id.slice(0, 8)}</code></td>
                  <td><b>{b.customerName}</b> → {b.mechanicName}</td>
                  <td>{b.service} ({b.vehicle})</td>
                  <td><span className="badge">{b.status}</span> <span className={`badge ${b.otpStatus === "verified" ? "ok" : ""}`}>OTP: {b.otpStatus || "pending"}</span></td>
                  <td>{b.quote ? `₹${b.quote}` : "—"} · <span className={`badge ${b.paymentStatus === "paid" ? "ok" : ""}`}>{b.paymentStatus || "unpaid"}</span></td>
                  <td><button className="btn ghost" onClick={() => setSelected(selected?.id === b.id ? null : b)}>Timeline</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pages > 1 && (
          <div className="actions" style={{ justifyContent: "flex-end" }}>
            <button className="btn ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
            <span className="muted">Page {page} / {pages}</span>
            <button className="btn ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        )}
      </div>

      {selected && (
        <div className="card">
          <div className="row">
            <h3>Booking {selected.id}</h3>
            <div className="actions" style={{ marginTop: 0 }}>
              {selected.status !== "completed" && selected.status !== "cancelled" && (
                <button className="btn ghost" disabled={busyId === selected.id} onClick={() => changeStatus(selected.id, "cancelled")}>
                  Cancel Booking
                </button>
              )}
              <button className="btn ghost" onClick={() => setSelected(null)}>Close</button>
            </div>
          </div>
          <p className="muted">
            Created: {fmtDate(selected.createdAt)} · Customer: {selected.customerName} · Mechanic: {selected.mechanicName}
            {selected.customerAddress ? ` · Address: ${selected.customerAddress}` : ""}
          </p>
          {selected.cancellationReason && (
            <p className="error">Cancelled ({selected.cancelledBy || "user"}): {selected.cancellationReason}</p>
          )}
          <StatusTracker status={selected.status} />
          {(selected.damagePhotos?.length > 0 || selected.beforePhotos?.length > 0 || selected.afterPhotos?.length > 0) && (
            <div className="photo-grid">
              {(selected.damagePhotos || []).map((u, i) => <img key={`d-${i}`} className="photo-thumb" src={u} alt="Damage" title="Damage photo" />)}
              {(selected.beforePhotos || []).map((u, i) => <img key={`b-${i}`} className="photo-thumb" src={u} alt="Before repair" title="Before repair" />)}
              {(selected.afterPhotos || []).map((u, i) => <img key={`a-${i}`} className="photo-thumb" src={u} alt="After repair" title="After repair" />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function FinanceTab({ payments, bookings, search, range }) {
  const [page, setPage] = useState(1);
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payments.filter((p) => {
      if (!inRange(p.createdAt, range)) return false;
      if (q && !`${p.id} ${p.receipt || ""} ${p.orderId || ""} ${p.bookingId || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [payments, search, range]);

  const paid = scoped.filter((p) => p.status === "paid");
  const failed = scoped.filter((p) => p.status === "failed");
  const pendingAmt = bookings
    .filter((b) => b.status === "completed" && b.paymentStatus !== "paid" && b.quote > 0)
    .reduce((s, b) => s + Number(b.quote), 0);
  const totalRev = paid.reduce((s, p) => s + (p.amount || 0), 0);

  const pages = Math.max(1, Math.ceil(scoped.length / PAGE_SIZE));
  const slice = scoped.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="stack">
      <div className="stats">
        <div className="card stat"><small>Total Revenue</small><h2>₹{totalRev.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>Paid Count</small><h2>{paid.length}</h2></div>
        <div className="card stat"><small>Pending Quotes</small><h2>₹{pendingAmt.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>Failed</small><h2>{failed.length}</h2></div>
      </div>

      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <h3>Razorpay Transactions</h3>
          <button className="btn ghost" onClick={() => downloadCsv(scoped.map((p) => ({
            paymentId: p.id, orderId: p.orderId || "", bookingId: p.bookingId,
            amount: p.amount, status: p.status, receipt: p.receipt || "", date: dkey(p.createdAt),
          })), "payments.csv")}>Export CSV</button>
        </div>
        <div className="table-wrap">
          {slice.length === 0 ? <p className="muted">No payment records yet.</p> : (
            <table className="adm-table">
              <thead><tr><th>Payment ID</th><th>Receipt / Order</th><th>Booking</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
              <tbody>
                {slice.map((p) => (
                  <tr key={p.id}>
                    <td><code>{p.id}</code></td>
                    <td>{p.receipt || "—"}<div className="muted">{p.orderId || ""}</div></td>
                    <td><code>{p.bookingId?.slice(0, 8)}</code></td>
                    <td>₹{p.amount}</td>
                    <td><span className={`badge ${p.status === "paid" ? "ok" : "bad"}`}>{p.status}</span></td>
                    <td>{fmtDate(p.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {pages > 1 && (
          <div className="actions" style={{ justifyContent: "flex-end" }}>
            <button className="btn ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</button>
            <span className="muted">Page {page} / {pages}</span>
            <button className="btn ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ComplaintsTab({ complaints, upd }) {
  const [filter, setFilter] = useState("all");
  const [notes, setNotes] = useState({});

  const list = complaints.filter((c) => filter === "all" || c.status === filter);

  return (
    <div className="stack">
      <div className="card admin-bar">
        <div className="tabs">
          {[["all", "All"], ["open", "Open"], ["pending", "Pending"], ["resolved", "Resolved"]].map(([k, lbl]) => (
            <button key={k} className={`tab ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{lbl}</button>
          ))}
        </div>
      </div>
      <div className="card">
        {list.length === 0 ? <p className="muted">No complaints in this view.</p> : list.map((c) => (
          <div key={c.id} className="booking">
            <div className="row">
              <b>{c.reason || c.message || "Complaint"}</b>
              <div className="actions" style={{ marginTop: 0 }}>
                <span className={`badge ${c.priority === "high" ? "bad" : "warn"}`}>{c.priority || "normal"}</span>
                <span className={`badge ${c.status === "resolved" ? "ok" : "warn"}`}>{c.status}</span>
              </div>
            </div>
            <p className="muted">Booking: {c.bookingId || "—"} · Customer: {c.customerName || c.customerId}</p>
            <div className="actions">
              <input
                placeholder="Admin resolution note…"
                value={notes[c.id] ?? c.resolutionNote ?? ""}
                onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })}
                style={{ maxWidth: 320 }}
              />
              <select
                value={c.priority || "normal"}
                onChange={(e) => upd("complaints", c.id, { priority: e.target.value })}
                style={{ width: "auto" }}
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
              {c.status !== "resolved" && (
                <button className="btn" onClick={() => upd("complaints", c.id, { status: "resolved", resolutionNote: notes[c.id] ?? c.resolutionNote ?? "" })}>
                  Resolve
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ServicesTab({ svcs, setErr }) {
  const [newSvc, setNewSvc] = useState("");
  const seedDefaults = () => DEFAULT_SERVICES.forEach((s) =>
    setDoc(doc(db, "services", s.id), { name: s.name, active: true }).catch((x) => setErr(x.message))
  );
  const addSvc = () => {
    const name = newSvc.trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!id) return;
    setDoc(doc(db, "services", id), { name, active: true }).then(() => setNewSvc("")).catch((x) => setErr(x.message));
  };

  return (
    <div className="card">
      <div className="row" style={{ marginBottom: 10 }}>
        <h3>Managed Services</h3>
        {svcs.length === 0 && <button className="btn" onClick={seedDefaults}>Load defaults</button>}
      </div>
      <div className="actions" style={{ marginBottom: 12 }}>
        <input placeholder="New service name" value={newSvc} onChange={(e) => setNewSvc(e.target.value)} style={{ maxWidth: 260 }} />
        <button className="btn" onClick={addSvc}>Add</button>
      </div>
      {svcs.map((s) => (
        <div key={s.id} className="row booking">
          <span><b>{s.name}</b> <small className="muted">({s.id})</small></span>
          <span className="actions">
            <span className={`badge ${s.active ? "ok" : "warn"}`}>{s.active ? "Active" : "Hidden"}</span>
            <button className="btn ghost" onClick={() => updateDoc(doc(db, "services", s.id), { active: !s.active }).catch((x) => setErr(x.message))}>
              {s.active ? "Hide" : "Show"}
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

export function LogsTab({ notifications, faceLogs, upd }) {
  return (
    <div className="grid2">
      <div className="card">
        <h3>Admin Notifications ({notifications.filter((n) => !n.read).length} unread)</h3>
        {notifications.length === 0 ? <p className="muted">No notifications.</p> : notifications.slice(0, 15).map((n) => (
          <div key={n.id} className="row note">
            <div>
              <b style={{ opacity: n.read ? 0.65 : 1 }}>{n.title || n.text || "Alert"}</b>
              <div className="muted">{n.body || fmtDate(n.createdAt)}</div>
            </div>
            {!n.read && <button className="btn ghost" onClick={() => upd("notifications", n.id, { read: true })}>Mark read</button>}
          </div>
        ))}
      </div>
      <div className="card">
        <h3>Face Verification Audit Logs</h3>
        {faceLogs.length === 0 ? <p className="muted">No face verification logs yet.</p> : faceLogs.slice(0, 15).map((l) => (
          <div key={l.id} className="row note">
            <div>
              <b>{l.action}</b> · <code>{l.uid?.slice(0, 8)}</code>
              <div className="muted">{l.reason} {l.confidence != null ? `(${Math.round(l.confidence * 100)}%)` : ""}</div>
            </div>
            <span className={`badge ${l.success ? "ok" : "bad"}`}>{l.success ? "OK" : "Fail"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsTab({ profile, patchProfile, setErr }) {
  const [name, setName] = useState(profile?.name || "");
  const [phone, setPhone] = useState(profile?.phone || "");
  const [saved, setSaved] = useState("");

  const save = async (e) => {
    e.preventDefault();
    setSaved("");
    try {
      await updateDoc(doc(db, "users", profile.id), { name, phone });
      patchProfile({ name, phone });
      setSaved("Admin profile updated.");
    } catch (x) { setErr(x.message); }
  };

  return (
    <div className="card" style={{ maxWidth: 480 }}>
      <h3>Admin Profile Settings</h3>
      <form onSubmit={save}>
        <input placeholder="Admin Name" value={name} onChange={(e) => setName(e.target.value)} required />
        <input placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button className="btn" type="submit">Save Changes</button>
        {saved && <p className="badge ok" style={{ marginLeft: 10 }}>{saved}</p>}
      </form>
    </div>
  );
}
