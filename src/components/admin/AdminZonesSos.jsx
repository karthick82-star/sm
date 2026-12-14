import { useState } from "react";
import { apiDelete, apiPost } from "../../utils/api";
import { fmtDate } from "./adminUtils";

export function ZonesTab({ zones, setErr }) {
  const [form, setForm] = useState({
    name: "",
    lat: "10.8128",
    lng: "78.6865",
    radiusKm: "15",
    baseFare: "150",
    perKmRate: "15",
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const addZone = async (e) => {
    e.preventDefault();
    setErr(""); setMsg(""); setBusy(true);
    try {
      await apiPost("/api/admin/zones", {
        name: form.name,
        lat: Number(form.lat),
        lng: Number(form.lng),
        radiusKm: Number(form.radiusKm),
        baseFare: Number(form.baseFare),
        perKmRate: Number(form.perKmRate),
        active: true,
      });
      setMsg("Service zone saved ✓");
      setForm((f) => ({ ...f, name: "" }));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  const toggleZone = async (z) => {
    setErr("");
    try {
      await apiPost("/api/admin/zones", { ...z, active: z.active === false });
    } catch (x) { setErr(x.message); }
  };

  const removeZone = async (id) => {
    setErr("");
    try {
      await apiDelete(`/api/admin/zones/${id}`);
    } catch (x) { setErr(x.message); }
  };

  return (
    <div className="stack">
      <div className="card">
        <h3>Add / Update Service Zone</h3>
        <form onSubmit={addZone} className="grid2">
          <div>
            <input placeholder="Zone Name (e.g. Trichy Central)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            <div className="actions">
              <input type="number" step="any" placeholder="Latitude" value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} style={{ flex: 1 }} required />
              <input type="number" step="any" placeholder="Longitude" value={form.lng} onChange={(e) => setForm({ ...form, lng: e.target.value })} style={{ flex: 1 }} required />
            </div>
          </div>
          <div>
            <div className="actions">
              <input type="number" min="1" max="150" placeholder="Radius (km)" value={form.radiusKm} onChange={(e) => setForm({ ...form, radiusKm: e.target.value })} style={{ flex: 1 }} required />
              <input type="number" min="0" placeholder="Base Fare (₹)" value={form.baseFare} onChange={(e) => setForm({ ...form, baseFare: e.target.value })} style={{ flex: 1 }} required />
              <input type="number" min="0" placeholder="₹/km" value={form.perKmRate} onChange={(e) => setForm({ ...form, perKmRate: e.target.value })} style={{ flex: 1 }} required />
            </div>
            <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Save Service Zone"}</button>
            {msg && <span className="badge ok" style={{ marginLeft: 10 }}>{msg}</span>}
          </div>
        </form>
      </div>

      <div className="card table-wrap">
        <h3>Configured Service Zones ({zones.length})</h3>
        {zones.length === 0 ? <p className="muted">No service zones configured yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Zone Name</th><th>Coordinates</th><th>Radius</th><th>Base / Per Km</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id}>
                  <td><b>{z.name}</b><div className="muted"><code>{z.id}</code></div></td>
                  <td>{Number(z.lat).toFixed(4)}, {Number(z.lng).toFixed(4)}</td>
                  <td>{z.radiusKm} km</td>
                  <td>₹{z.baseFare ?? 150} + ₹{z.perKmRate ?? 15}/km</td>
                  <td><span className={`badge ${z.active !== false ? "ok" : "warn"}`}>{z.active !== false ? "Active" : "Paused"}</span></td>
                  <td>
                    <div className="actions">
                      <button className="btn ghost" onClick={() => toggleZone(z)}>{z.active !== false ? "Pause" : "Activate"}</button>
                      <button className="btn ghost" onClick={() => removeZone(z.id)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function SosTab({ sosAlerts, setErr }) {
  const [noteMap, setNoteMap] = useState({});
  const [busyId, setBusyId] = useState(null);

  const resolve = async (id) => {
    setErr(""); setBusyId(id);
    try {
      await apiPost(`/api/sos/${id}/resolve`, { note: noteMap[id] || "Resolved by Admin" });
    } catch (x) { setErr(x.message); }
    setBusyId(null);
  };

  return (
    <div className="stack">
      <div className="sos-banner">
        <b>Emergency SOS Monitoring:</b> Alerts below are raised by customers during active bookings.
        This system logs emergencies for Admin response only and does not automatically call public emergency services.
      </div>
      <div className="card">
        <h3>SOS Alerts ({sosAlerts.length})</h3>
        {sosAlerts.length === 0 ? <p className="muted">No SOS alerts recorded.</p> : (
          sosAlerts.map((s) => (
            <div key={s.id} className="booking">
              <div className="row">
                <span>
                  <b>{s.customerName}</b> ({s.customerPhone || "No phone"}) · Mechanic: <b>{s.mechanicName}</b>
                </span>
                <span className={`badge ${s.status === "active" ? "bad" : s.status === "cancelled" ? "warn" : "ok"}`}>
                  {s.status.toUpperCase()}
                </span>
              </div>
              <p className="muted">
                Booking: <code>{s.bookingId}</code> · {s.note} · {fmtDate(s.createdAt)}
                {s.location?.lat ? ` · Pin: ${Number(s.location.lat).toFixed(5)}, ${Number(s.location.lng).toFixed(5)}` : ""}
              </p>
              {s.status === "active" && (
                <div className="actions">
                  {s.location?.lat && (
                    <a
                      className="btn ghost"
                      target="_blank"
                      rel="noreferrer"
                      href={`https://www.openstreetmap.org/?mlat=${s.location.lat}&mlon=${s.location.lng}#map=16/${s.location.lat}/${s.location.lng}`}
                    >
                      Open Map Pin
                    </a>
                  )}
                  <input
                    placeholder="Resolution note…"
                    value={noteMap[s.id] || ""}
                    onChange={(e) => setNoteMap({ ...noteMap, [s.id]: e.target.value })}
                    style={{ maxWidth: 260, margin: 0 }}
                  />
                  <button className="btn" disabled={busyId === s.id} onClick={() => resolve(s.id)}>
                    {busyId === s.id ? "Resolving…" : "Resolve SOS"}
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
