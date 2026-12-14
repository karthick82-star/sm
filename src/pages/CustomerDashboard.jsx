import { useEffect, useMemo, useState } from "react";
import { collection, query, where, onSnapshot, updateDoc, doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";
import { apiPost } from "../utils/api";
import MapView from "../components/MapView";
import StatusTracker from "../components/StatusTracker";
import Payment from "../components/Payment";
import BookingExtras from "../components/BookingExtras";
import BookingChat from "../components/BookingChat";
import CustomerGarage from "../components/customer/CustomerGarage";
import { useServices } from "../utils/services";
import { DEFAULT_ZONES, distanceKm, estimateFare, findActiveZone, getRoute } from "../utils/geo";
import { prepareBookingPhoto } from "../utils/photos";
import { fmtDate } from "../components/admin/adminUtils";

const VEHICLES = ["bike", "car", "auto", "truck"];
const TABS = ["Overview", "Book & Track", "My Garage", "Bookings", "Payments", "Profile"];

export default function CustomerDashboard() {
  const { profile, patchProfile } = useAuth();
  const [tab, setTab] = useState("Overview");
  const [me, setMe] = useState(null);
  const [fixedLoc, setFixedLoc] = useState(null);
  const [addrQuery, setAddrQuery] = useState(profile.savedAddress || "");
  const [geoErr, setGeoErr] = useState("");
  const [mechs, setMechs] = useState([]);
  const [zones, setZones] = useState(DEFAULT_ZONES);
  const [bookings, setBookings] = useState([]);
  const [payments, setPayments] = useState([]);
  const [sosAlerts, setSosAlerts] = useState([]);
  const [otps, setOtps] = useState({});
  const [liveMechLoc, setLiveMechLoc] = useState(null);
  const [sel, setSel] = useState(null);
  const [route, setRoute] = useState(null);
  const [mechSearch, setMechSearch] = useState("");
  const [bkFilter, setBkFilter] = useState("all");
  const [form, setForm] = useState({ vehicle: "bike", service: "puncture", note: "", priority: "normal", scheduledAt: "" });
  const [damagePhotos, setDamagePhotos] = useState([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [bookBusy, setBookBusy] = useState(false);
  const [sosBusy, setSosBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [pName, setPName] = useState(profile.name || "");
  const [pPhone, setPPhone] = useState(profile.phone || "");
  const [pAddr, setPAddr] = useState(profile.savedAddress || "");
  const services = useServices();

  useEffect(() => {
    if (!services.some((s) => s.id === form.service)) setForm((f) => ({ ...f, service: services[0]?.id || "puncture" }));
  }, [services]);

  useEffect(() => {
    if (!navigator.geolocation) return setGeoErr("Geolocation not supported");
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
        setMe(loc);
        setFixedLoc((prev) => prev || loc);
      },
      (e) => setGeoErr(e.message),
      { enableHighAccuracy: true }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);

  useEffect(() => onSnapshot(
    query(collection(db, "mechanics"), where("approved", "==", true), where("available", "==", true)),
    (s) => setMechs(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (e) => setMsg(e.message)
  ), []);

  useEffect(() => onSnapshot(
    query(collection(db, "bookings"), where("customerId", "==", profile.id)),
    (s) => setBookings(s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)))
  ), [profile.id]);

  useEffect(() => onSnapshot(
    collection(db, "serviceZones"),
    (s) => { if (!s.empty) setZones(s.docs.map((d) => ({ id: d.id, ...d.data() }))); },
    () => {}
  ), []);

  useEffect(() => onSnapshot(
    query(collection(db, "sosAlerts"), where("customerId", "==", profile.id)),
    (s) => setSosAlerts(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {}
  ), [profile.id]);

  useEffect(() => onSnapshot(
    query(collection(db, "payments"), where("customerId", "==", profile.id)),
    (s) => setPayments(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {}
  ), [profile.id]);

  const [reviewed, setReviewed] = useState(new Set());
  useEffect(() => onSnapshot(
    query(collection(db, "reviews"), where("customerId", "==", profile.id)),
    (s) => setReviewed(new Set(s.docs.map((d) => d.data().bookingId)))
  ), [profile.id]);

  const activeZone = useMemo(() => findActiveZone(fixedLoc || me, zones), [fixedLoc, me, zones]);

  const nearby = useMemo(() => {
    const q = mechSearch.trim().toLowerCase();
    const origin = fixedLoc || me;
    return mechs
      .filter((m) => (!m.services || m.services.includes(form.service)) && (!q || (m.name || "").toLowerCase().includes(q)))
      .map((m) => ({
        ...m,
        distance: origin && m.location ? distanceKm(origin, m.location) : null,
        inZone: m.location ? Boolean(findActiveZone(m.location, zones)) : true,
      }))
      .sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9));
  }, [mechs, fixedLoc, me, zones, form.service, mechSearch]);

  const selected = nearby.find((m) => m.id === sel);
  const fareEstimate = useMemo(
    () => (selected ? estimateFare(form.service, selected.distance || 0, activeZone, form.priority) : null),
    [selected, form.service, activeZone, form.priority]
  );
  const activeAssigned = bookings.find((b) => ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status));
  const activeSos = activeAssigned ? sosAlerts.find((s) => s.bookingId === activeAssigned.id && s.status === "active") : null;

  // Issue & fetch private OTPs for active assigned bookings (before service completion)
  useEffect(() => {
    bookings
      .filter((b) => !b.isDemo && ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status) && !otps[b.id])
      .forEach(async (b) => {
        try {
          if (!b.otpStatus) {
            await apiPost("/api/orders/issue-otp", { bookingId: b.id });
          }
          const s = await getDoc(doc(db, "orderOtps", b.id));
          if (s.exists() && s.data().code) setOtps((prev) => ({ ...prev, [b.id]: s.data().code }));
        } catch {}
      });
  }, [bookings]);

  // Listen to private liveLocations/{bookingId} for the active assigned booking
  useEffect(() => {
    if (!activeAssigned) { setLiveMechLoc(null); return; }
    return onSnapshot(doc(db, "liveLocations", activeAssigned.id), (s) => {
      const d = s.data();
      setLiveMechLoc(d?.lat && d?.lng ? { lat: d.lat, lng: d.lng } : null);
    }, () => setLiveMechLoc(null));
  }, [activeAssigned?.id]);

  useEffect(() => {
    setRoute(null);
    const origin = fixedLoc || me;
    if (origin && selected?.location) getRoute(origin, selected.location).then(setRoute).catch(() => {});
  }, [sel, fixedLoc?.lat, fixedLoc?.lng, me?.lat?.toFixed(3), me?.lng?.toFixed(3), selected?.location?.lat]);

  const searchAddress = async () => {
    if (!addrQuery.trim()) return;
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(addrQuery)}`);
      const arr = await res.json();
      if (arr[0]) {
        const loc = { lat: parseFloat(arr[0].lat), lng: parseFloat(arr[0].lon) };
        setFixedLoc(loc);
        setMsg(`Pinned: ${arr[0].display_name}`);
      } else setMsg("Address not found. Click on the map to set your pin.");
    } catch { setMsg("Address search unavailable. Click on the map to set your pin."); }
  };

  const onDamagePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (damagePhotos.length >= 4) return setMsg("Maximum 4 damage photos allowed.");
    setPhotoBusy(true); setMsg("");
    try {
      const url = await prepareBookingPhoto(file, `customer_${profile.id}`);
      setDamagePhotos((prev) => [...prev, url]);
    } catch (err) { setMsg(err.message); }
    setPhotoBusy(false);
  };

  const book = async () => {
    const bookingLoc = fixedLoc || me;
    if (!selected || !bookingLoc) return setMsg("Select a mechanic and set your fixed service location on the map.");
    if (bookings.some((b) => b.mechanicId === selected.id && b.status === "pending")) {
      return setMsg("You already have a pending request with this mechanic.");
    }
    setBookBusy(true); setMsg("");
    try {
      await apiPost("/api/bookings", {
        mechanicId: selected.id,
        vehicle: form.vehicle,
        service: form.service,
        note: form.note,
        priority: form.priority,
        scheduledAt: form.scheduledAt || "",
        customerLocation: bookingLoc,
        customerAddress: addrQuery || "",
        damagePhotos,
      });
      setMsg("Booking request sent with fixed service location!");
      setSel(null);
      setDamagePhotos([]);
      setForm((f) => ({ ...f, note: "", scheduledAt: "" }));
    } catch (e) { setMsg(e.message); }
    setBookBusy(false);
  };

  const cancelBooking = (id) =>
    apiPost(`/api/bookings/${id}/status`, { status: "cancelled" })
      .then(() => setMsg("Booking cancelled."))
      .catch((e) => setMsg(e.message));

  const handleSos = async () => {
    if (!activeAssigned) return;
    setSosBusy(true); setMsg("");
    try {
      const loc = me || fixedLoc || activeAssigned.customerLocation;
      await apiPost("/api/sos", {
        bookingId: activeAssigned.id,
        lat: loc?.lat ?? null,
        lng: loc?.lng ?? null,
        note: "Customer triggered SOS during active service.",
      });
      setMsg("SOS alert sent to SpotMechanic Admin with your booking & live location.");
    } catch (e) { setMsg(e.message); }
    setSosBusy(false);
  };

  const handleCancelSos = async (sosId) => {
    setSosBusy(true); setMsg("");
    try {
      await apiPost(`/api/sos/${sosId}/cancel`);
      setMsg("SOS false alarm cancelled.");
    } catch (e) { setMsg(e.message); }
    setSosBusy(false);
  };

  const activeBookings = bookings.filter((b) => !["completed", "rejected", "cancelled"].includes(b.status));
  const completedBookings = bookings.filter((b) => b.status === "completed");
  const filteredBookings = bookings.filter((b) => {
    if (bkFilter === "active") return !["completed", "rejected", "cancelled"].includes(b.status);
    if (bkFilter === "completed") return b.status === "completed";
    if (bkFilter === "cancelled") return ["rejected", "cancelled"].includes(b.status);
    return true;
  });

  const saveProfile = async (e) => {
    e.preventDefault();
    try {
      await updateDoc(doc(db, "users", profile.id), { name: pName, phone: pPhone, savedAddress: pAddr });
      patchProfile({ name: pName, phone: pPhone, savedAddress: pAddr });
      setMsg("Profile saved.");
    } catch (x) { setMsg(x.message); }
  };

  return (
    <div className="admin-shell">
      <aside className="card admin-side">
        {TABS.map((t) => (
          <button key={t} className={`side-item ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
            <span>{t}</span>
            {t === "Bookings" && activeBookings.length > 0 && <span className="badge warn">{activeBookings.length}</span>}
          </button>
        ))}
      </aside>

      <section className="admin-main">
        <div className="card admin-bar">
          <div>
            <h2 style={{ margin: 0 }}>Welcome, {profile.name}</h2>
            <small className="muted">SpotMechanic Customer Portal</small>
          </div>
          <div className="actions" style={{ marginTop: 0 }}>
            <button className="btn ghost" onClick={() => setTab("Book & Track")}>Book Service</button>
            <button
              className="btn"
              onClick={() => { setForm((f) => ({ ...f, priority: "emergency" })); setTab("Book & Track"); }}
            >
              Emergency Help
            </button>
          </div>
        </div>

        {tab === "Overview" && (
          <div className="stack">
            <div className="demo-banner">
              <b>DEMO MODE ACTIVE:</b> All service bookings and Razorpay test payments are simulated — no real money is charged.
            </div>
            <div className="stats">
              <div className="card stat"><small>Total Bookings</small><h2>{bookings.length}</h2></div>
              <div className="card stat"><small>Active Services</small><h2>{activeBookings.length}</h2></div>
              <div className="card stat"><small>Completed</small><h2>{completedBookings.length}</h2></div>
              <div className="card stat"><small>Nearby Mechanics</small><h2>{nearby.length}</h2></div>
            </div>
            <div className="card">
              <h3>Recent Bookings</h3>
              {bookings.length === 0 ? <p className="muted">No bookings yet. Tap Book Service to get started.</p> : (
                bookings.slice(0, 5).map((b) => (
                  <div key={b.id} className="row booking">
                    <span><b>{b.service}</b> ({b.vehicle}) · {b.mechanicName}</span>
                    <span className="badge">{b.status}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === "Book & Track" && (
          <div className="grid2">
            <section className="card">
              <h3>Fixed Service Location & Live Tracking</h3>
              <div className="actions" style={{ marginBottom: 8 }}>
                <input
                  placeholder="Search service address…"
                  value={addrQuery}
                  onChange={(e) => setAddrQuery(e.target.value)}
                  style={{ flex: 1, margin: 0 }}
                />
                <button className="btn ghost" type="button" onClick={searchAddress}>Find Address</button>
              </div>
              <small className="muted">
                Tip: Click anywhere on the map to move your fixed service pin.
                {fixedLoc && ` Pinned: ${fixedLoc.lat.toFixed(5)}, ${fixedLoc.lng.toFixed(5)}`}
                {activeZone ? ` · Zone: ${activeZone.name}` : fixedLoc ? " · Outside configured zones (outstation estimate applies)" : ""}
              </small>
              {activeAssigned && (
                <div className="sos-banner" style={{ margin: "8px 0" }}>
                  <div className="row">
                    <span>
                      <b>{liveMechLoc ? `Live Tracking Active: ${activeAssigned.mechanicName} is moving on the map` : `Assigned to ${activeAssigned.mechanicName} (awaiting GPS)`}</b>
                      {activeAssigned.estimatedMins ? ` · ETA ~${activeAssigned.estimatedMins} mins` : ""}
                    </span>
                    {!activeSos ? (
                      <button className="btn" style={{ background: "#dc2626" }} disabled={sosBusy} onClick={handleSos}>
                        Emergency SOS
                      </button>
                    ) : (
                      <button className="btn ghost" disabled={sosBusy} onClick={() => handleCancelSos(activeSos.id)}>
                        Cancel False Alarm
                      </button>
                    )}
                  </div>
                  <small>Admin alert only — shares your booking & location with Admin; does not call emergency services automatically.</small>
                </div>
              )}
              {geoErr && <p className="error">GPS note: {geoErr}. You can search your address or click the map to pin your exact location.</p>}
              <MapView
                me={fixedLoc || me}
                zones={zones}
                mechanics={
                  liveMechLoc && activeAssigned
                    ? [{ id: activeAssigned.mechanicId, name: `${activeAssigned.mechanicName} (Assigned)`, location: liveMechLoc }]
                    : nearby
                }
                selectedId={sel}
                onSelect={setSel}
                onPickLocation={setFixedLoc}
                route={route}
              />
              {route && <p className="muted">Route: {route.km.toFixed(1)} km · ~{route.mins} min</p>}
            </section>

            <section className="card">
              <h3>Book a service</h3>
              <input placeholder="Search mechanic by name…" value={mechSearch} onChange={(e) => setMechSearch(e.target.value)} />
              <div className="list">
                {nearby.length === 0 && <p className="muted">No mechanics available right now.</p>}
                {nearby.map((m) => (
                  <div key={m.id} className={`row clickable ${sel === m.id ? "active" : ""}`} onClick={() => setSel(m.id)}>
                    <b>
                      {m.photoURL && <img className="thumb" src={m.photoURL} alt="" />}
                      {m.name} {m.isDemo && <span className="badge">DEMO</span>}
                      {m.ratingCount ? ` ★${m.ratingAvg.toFixed(1)}` : ""}
                      {m.serviceLabel ? ` · ${m.serviceLabel}` : ""}
                      {m.city ? ` (${m.city})` : ""}
                    </b>
                    <span>{m.distance != null ? `${m.distance.toFixed(1)} km` : "—"}</span>
                  </div>
                ))}
              </div>
              <select value={form.vehicle} onChange={(e) => setForm({ ...form, vehicle: e.target.value })}>
                {VEHICLES.map((v) => <option key={v}>{v}</option>)}
              </select>
              <select value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })}>
                {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                <option value="normal">Normal request</option>
                <option value="emergency">Emergency roadside assistance</option>
              </select>
              <input type="datetime-local" value={form.scheduledAt} onChange={(e) => setForm({ ...form, scheduledAt: e.target.value })} />
              <input placeholder="Describe vehicle problem (optional)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
              <div style={{ margin: "8px 0" }}>
                <label className="btn ghost" style={{ fontSize: "0.85rem" }}>
                  {photoBusy ? "Uploading photo…" : "Add Damage / Issue Photo (Optional)"}
                  <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={photoBusy} onChange={onDamagePhoto} />
                </label>
                {damagePhotos.length > 0 && (
                  <div className="photo-grid">
                    {damagePhotos.map((src, idx) => (
                      <div key={idx} style={{ position: "relative" }}>
                        <img className="photo-thumb" src={src} alt={`Issue ${idx + 1}`} />
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ position: "absolute", top: -6, right: -6, padding: "0 5px", fontSize: "0.7rem", background: "#fff" }}
                          onClick={() => setDamagePhotos((p) => p.filter((_, i) => i !== idx))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {fareEstimate && (
                <div className="fare-box">
                  <div className="row">
                    <b>Estimated Demo Fare</b>
                    <b>₹{fareEstimate.estimatedFare}</b>
                  </div>
                  <small className="muted">
                    Base ₹{fareEstimate.baseCharge} + Distance ({fareEstimate.distanceKm} km × ₹{fareEstimate.perKmRate}) ₹{fareEstimate.distanceCharge}
                    {fareEstimate.priorityFee > 0 ? ` + Emergency ₹${fareEstimate.priorityFee}` : ""}
                    <br />
                    {fareEstimate.disclaimer}
                  </small>
                </div>
              )}
              <button className="btn" onClick={book} disabled={!sel || bookBusy}>
                {bookBusy ? "Sending request…" : "Send booking request"}
              </button>
              {msg && <p className="muted">{msg}</p>}
            </section>
          </div>
        )}

        {tab === "My Garage" && <CustomerGarage customerId={profile.id} />}

        {tab === "Bookings" && (
          <div className="stack">
            <div className="card admin-bar">
              <div className="tabs">
                {[["all", "All"], ["active", "Active"], ["completed", "Completed"], ["cancelled", "Cancelled/Rejected"]].map(([k, lbl]) => (
                  <button key={k} className={`tab ${bkFilter === k ? "on" : ""}`} onClick={() => setBkFilter(k)}>{lbl}</button>
                ))}
              </div>
            </div>
            <div className="card">
              {filteredBookings.length === 0 && <p className="muted">No bookings in this view.</p>}
              {filteredBookings.map((b) => (
                <div key={b.id} className="booking">
                  <div className="row">
                    <b>{b.service} · {b.vehicle} {b.priority === "emergency" && <span className="badge bad">EMERGENCY</span>}</b>
                    <span className="muted">{b.mechanicName}</span>
                  </div>
                  {!["pending", "rejected", "cancelled"].includes(b.status) && b.mechanicPhone && (
                    <p className="muted">
                      Mechanic Phone: <a href={`tel:${b.mechanicPhone}`}><b>{b.mechanicPhone}</b></a>
                    </p>
                  )}
                  {!b.isDemo && !["pending", "rejected", "cancelled", "completed"].includes(b.status) && (otps[b.id] || b.serviceOtp) && (
                    <p className="badge ok" style={{ display: "inline-block", margin: "6px 0" }}>
                      Service Verification OTP: <b>{otps[b.id] || b.serviceOtp}</b>
                    </p>
                  )}
                  {(b.estimatedMins || b.repairProgress || b.estimatedFare) && (
                    <p className="muted">
                      {b.estimatedFare ? `Est. Fare: ₹${b.estimatedFare}` : ""}
                      {b.estimatedMins ? ` · ETA: ~${b.estimatedMins} mins` : ""}
                      {b.repairProgress ? ` · ${b.repairProgress}` : ""}
                    </p>
                  )}
                  {(b.damagePhotos?.length > 0 || b.beforePhotos?.length > 0 || b.afterPhotos?.length > 0) && (
                    <div className="photo-grid">
                      {(b.damagePhotos || []).map((u, i) => <img key={`d-${i}`} className="photo-thumb" src={u} alt="Damage" title="Customer issue photo" />)}
                      {(b.beforePhotos || []).map((u, i) => <img key={`b-${i}`} className="photo-thumb" src={u} alt="Before repair" title="Before repair" />)}
                      {(b.afterPhotos || []).map((u, i) => <img key={`a-${i}`} className="photo-thumb" src={u} alt="After repair" title="After repair" />)}
                    </div>
                  )}
                  <StatusTracker status={b.status} />
                  {b.status === "pending" && (
                    <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => cancelBooking(b.id)}>Cancel Request</button>
                  )}
                  {b.isDemo ? (
                    <p className="muted">Demo mechanic booking (preview only — real payments disabled).</p>
                  ) : (
                    <Payment b={b} />
                  )}
                  <BookingExtras b={b} reviewed={reviewed.has(b.id)} />
                  {!["rejected", "cancelled"].includes(b.status) && <BookingChat booking={b} />}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "Payments" && (
          <div className="card table-wrap">
            <h3>Payment History</h3>
            {payments.length === 0 ? <p className="muted">No payments yet.</p> : (
              <table className="adm-table">
                <thead><tr><th>Receipt</th><th>Booking</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td>{p.receipt || p.id}</td>
                      <td><code>{p.bookingId?.slice(0, 8)}</code></td>
                      <td>₹{p.amount}</td>
                      <td>
                        <span className={`badge ${p.status === "paid" ? "ok" : p.status === "pending" ? "warn" : "bad"}`}>
                          {p.status}
                        </span>
                      </td>
                      <td>{fmtDate(p.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {tab === "Profile" && (
          <div className="card" style={{ maxWidth: 480 }}>
            <h3>Customer Profile & Saved Address</h3>
            <form onSubmit={saveProfile}>
              <input placeholder="Name" value={pName} onChange={(e) => setPName(e.target.value)} required />
              <input placeholder="Phone" value={pPhone} onChange={(e) => setPPhone(e.target.value)} />
              <input placeholder="Saved Address" value={pAddr} onChange={(e) => setPAddr(e.target.value)} />
              <button className="btn" type="submit">Save Profile</button>
            </form>
            {msg && <p className="muted">{msg}</p>}
          </div>
        )}
      </section>
    </div>
  );
}
