import { useMemo, useState } from "react";
import { auth } from "../../firebase";
import { fmtDate } from "./adminUtils";

const API_URL = (import.meta.env.VITE_FACE_API_URL || "http://localhost:8001").replace(/\/$/, "");

export function MechanicsTab({ mechs, users, bookings, payments, search, upd }) {
  const [filter, setFilter] = useState("all");
  const [sortBy, setSortBy] = useState("name");
  const [selected, setSelected] = useState(null);
  const [faceMsg, setFaceMsg] = useState("");

  const resetFace = async (id) => {
    if (!window.confirm("Reset this mechanic's enrolled face template?")) return;
    setFaceMsg("");
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch(`${API_URL}/api/admin/face/${id}/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Reset failed");
      setFaceMsg("Face enrollment reset.");
    } catch (e) { setFaceMsg(e.message); }
  };

  const userOf = (id) => users.find((u) => u.id === id);

  const enriched = useMemo(() => {
    return mechs.map((m) => {
      const u = userOf(m.id);
      const mBookings = bookings.filter((b) => b.mechanicId === m.id);
      const completed = mBookings.filter((b) => b.status === "completed").length;
      const earnings = payments
        .filter((p) => p.mechanicId === m.id && p.status === "paid")
        .reduce((s, p) => s + (p.amount || 0), 0);
      return { ...m, phone: u?.phone || m.phone || "", email: u?.email || "", blocked: Boolean(u?.blocked), completed, earnings, bookings: mBookings };
    });
  }, [mechs, users, bookings, payments]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched
      .filter((m) => {
        if (q && !`${m.name} ${m.phone} ${m.email} ${m.shopAddress || ""}`.toLowerCase().includes(q)) return false;
        if (filter === "pending") return !m.approved && !m.isDemo;
        if (filter === "approved") return m.approved && !m.isDemo;
        if (filter === "online") return m.available;
        if (filter === "manual") return m.manualReviewRequested && !m.faceVerified && !m.isDemo;
        if (filter === "suspended") return m.blocked;
        if (filter === "demo") return Boolean(m.isDemo);
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "rating") return (b.ratingAvg || 0) - (a.ratingAvg || 0);
        if (sortBy === "jobs") return b.completed - a.completed;
        if (sortBy === "earnings") return b.earnings - a.earnings;
        return (a.name || "").localeCompare(b.name || "");
      });
  }, [enriched, search, filter, sortBy]);

  return (
    <div className="stack">
      <div className="card admin-bar">
        <div className="tabs">
          {[
            ["all", "All"], ["pending", "Pending"], ["approved", "Approved"],
            ["online", "Online"], ["manual", "Manual Face Review"], ["suspended", "Suspended"], ["demo", "Demo"],
          ].map(([k, lbl]) => (
            <button key={k} className={`tab ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{lbl}</button>
          ))}
        </div>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
          <option value="name">Sort: Name</option>
          <option value="rating">Sort: Rating</option>
          <option value="jobs">Sort: Completed Jobs</option>
          <option value="earnings">Sort: Earnings</option>
        </select>
      </div>

      <div className="card table-wrap">
        {faceMsg && <p className="muted">{faceMsg}</p>}
        {list.length === 0 ? <p className="muted">No mechanics match this filter.</p> : (
          <table className="adm-table">
            <thead>
              <tr>
                <th>Mechanic</th><th>Face & Approval</th><th>Jobs / Rating</th><th>Earnings</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td>
                    <b>{m.name}</b> {m.isDemo && <span className="badge">DEMO</span>} {m.available && <span className="badge ok">Online</span>} {m.blocked && <span className="badge bad">Suspended</span>}
                    <div className="muted">{m.phone} {m.shopAddress ? `· ${m.shopAddress}` : ""}</div>
                  </td>
                  <td>
                    <div className="actions">
                      <span className={`badge ${m.faceVerified ? "ok" : m.faceEnrolled ? "" : "warn"}`}>
                        {m.faceVerified ? "Admin-verified" : m.faceEnrolled ? "Face enrolled" : "No face"}
                      </span>
                      <span className={`badge ${m.approved ? "ok" : "warn"}`}>{m.approved ? "Approved" : "Pending"}</span>
                      {m.manualReviewRequested && !m.faceVerified && <span className="badge warn">Manual review</span>}
                    </div>
                  </td>
                  <td>{m.completed} jobs {m.ratingCount ? `· ★${m.ratingAvg.toFixed(1)} (${m.ratingCount})` : ""}</td>
                  <td>₹{m.earnings.toLocaleString("en-IN")}</td>
                  <td>
                    <div className="actions">
                      <button className="btn ghost" onClick={() => setSelected(selected?.id === m.id ? null : m)}>Details</button>
                      <button className="btn ghost" onClick={() => upd("mechanics", m.id, { approved: !m.approved })}>
                        {m.approved ? "Revoke" : "Approve"}
                      </button>
                      <button className="btn ghost" onClick={() => upd("mechanics", m.id, { faceVerified: !m.faceVerified, manualReviewRequested: false })}>
                        {m.faceVerified ? "Unverify" : "Verify Face"}
                      </button>
                      {m.faceEnrolled && !m.isDemo && (
                        <button className="btn ghost" onClick={() => resetFace(m.id)}>Reset Face</button>
                      )}
                      <button className="btn ghost" onClick={() => upd("users", m.id, { blocked: !m.blocked })}>
                        {m.blocked ? "Reactivate" : "Suspend"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="card">
          <div className="row">
            <h3>{selected.name} – Profile & Booking History</h3>
            <button className="btn ghost" onClick={() => setSelected(null)}>Close</button>
          </div>
          <p className="muted">
            Experience: {selected.experienceYears || 0} yrs · Services: {(selected.services || []).join(", ") || "—"}
          </p>
          {selected.bio && <p>{selected.bio}</p>}
          {selected.bookings.length === 0 ? <p className="muted">No bookings yet.</p> : (
            selected.bookings.slice(0, 8).map((b) => (
              <div key={b.id} className="row booking">
                <span>{b.customerName} · {b.service} ({b.vehicle})</span>
                <span className="badge">{b.status} {b.quote ? `· ₹${b.quote}` : ""}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function CustomersTab({ users, bookings, payments, complaints, search, upd }) {
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState(null);

  const customers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users
      .filter((u) => u.role === "customer")
      .map((u) => {
        const uBookings = bookings.filter((b) => b.customerId === u.id);
        const uPayments = payments.filter((p) => p.customerId === u.id && p.status === "paid");
        const uComplaints = complaints.filter((c) => c.customerId === u.id);
        const spent = uPayments.reduce((s, p) => s + (p.amount || 0), 0);
        return { ...u, bookings: uBookings, payments: uPayments, complaints: uComplaints, spent };
      })
      .filter((u) => {
        if (q && !`${u.name} ${u.email} ${u.phone}`.toLowerCase().includes(q)) return false;
        if (filter === "active") return !u.blocked;
        if (filter === "blocked") return Boolean(u.blocked);
        return true;
      });
  }, [users, bookings, payments, complaints, search, filter]);

  return (
    <div className="stack">
      <div className="card admin-bar">
        <div className="tabs">
          {[["all", "All"], ["active", "Active"], ["blocked", "Blocked"]].map(([k, lbl]) => (
            <button key={k} className={`tab ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{lbl}</button>
          ))}
        </div>
      </div>

      <div className="card table-wrap">
        {customers.length === 0 ? <p className="muted">No customers found.</p> : (
          <table className="adm-table">
            <thead>
              <tr><th>Customer</th><th>Bookings</th><th>Total Spent</th><th>Complaints</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {customers.map((u) => (
                <tr key={u.id}>
                  <td>
                    <b>{u.name}</b> {u.blocked && <span className="badge bad">Blocked</span>}
                    <div className="muted">{u.email} · {u.phone}</div>
                  </td>
                  <td>{u.bookings.length}</td>
                  <td>₹{u.spent.toLocaleString("en-IN")}</td>
                  <td>{u.complaints.length}</td>
                  <td>
                    <div className="actions">
                      <button className="btn ghost" onClick={() => setSelected(selected?.id === u.id ? null : u)}>History</button>
                      <button className="btn ghost" onClick={() => upd("users", u.id, { blocked: !u.blocked })}>
                        {u.blocked ? "Unblock" : "Block"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="card">
          <div className="row">
            <h3>{selected.name} – Activity & Complaints</h3>
            <button className="btn ghost" onClick={() => setSelected(null)}>Close</button>
          </div>
          <p className="muted">Joined: {fmtDate(selected.createdAt)}</p>
          <h4>Bookings ({selected.bookings.length})</h4>
          {selected.bookings.slice(0, 6).map((b) => (
            <div key={b.id} className="row booking">
              <span>{b.service} → {b.mechanicName}</span>
              <span className="badge">{b.status} {b.quote ? `· ₹${b.quote}` : ""}</span>
            </div>
          ))}
          <h4 style={{ marginTop: 12 }}>Complaints ({selected.complaints.length})</h4>
          {selected.complaints.length === 0 ? <p className="muted">No complaints.</p> : (
            selected.complaints.map((c) => (
              <div key={c.id} className="row booking">
                <span>{c.reason || c.message}</span>
                <span className={`badge ${c.status === "resolved" ? "ok" : "warn"}`}>{c.status}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
