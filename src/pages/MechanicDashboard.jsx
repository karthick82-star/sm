import { useEffect, useMemo, useState } from "react";
import { doc, onSnapshot, updateDoc, setDoc, collection, query, where, serverTimestamp } from "firebase/firestore";
import { auth, db } from "../firebase";
import { useAuth } from "../AuthContext";
import MapView from "../components/MapView";
import StatusTracker from "../components/StatusTracker";
import QuoteInput from "../components/QuoteInput";
import MechanicProfile from "../components/MechanicProfile";
import MechanicWallet from "../components/mechanic/MechanicWallet";
import BookingChat from "../components/BookingChat";
import { BarChart } from "../components/Charts";
import { STATUS_FLOW, STATUS_LABEL, distanceKm, isInsideServiceArea, SERVICE_CENTER } from "../utils/geo";
import { API_URL } from "../utils/api";
import { dkey, downloadCsv, fmtDate, inRange } from "../components/admin/adminUtils";

const TABS = ["Overview", "Jobs", "Live Map", "Wallet", "Earnings", "Profile"];

export default function MechanicDashboard() {
  const { profile } = useAuth();
  const [tab, setTab] = useState("Overview");
  const [m, setM] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [bookings, setBookings] = useState([]);
  const [payments, setPayments] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [me, setMe] = useState(null);
  const [err, setErr] = useState("");
  const [jobFilter, setJobFilter] = useState("all");
  const [rejectId, setRejectId] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [etaMap, setEtaMap] = useState({});
  const [progMap, setProgMap] = useState({});
  const [otpMap, setOtpMap] = useState({});
  const [otpBusy, setOtpBusy] = useState(false);
  const [earnPeriod, setEarnPeriod] = useState("monthly");

  useEffect(() => onSnapshot(doc(db, "mechanics", profile.id), (s) => setM({ id: s.id, ...s.data() })), [profile.id]);
  useEffect(() => onSnapshot(doc(db, "wallets", profile.id), (s) => setWallet(s.exists() ? s.data() : { registrationPaid: false }), () => {}), [profile.id]);
  useEffect(() => onSnapshot(
    query(collection(db, "bookings"), where("mechanicId", "==", profile.id)),
    (s) => setBookings(s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
    (e) => setErr(e.message)), [profile.id]);
  useEffect(() => onSnapshot(
    query(collection(db, "payments"), where("mechanicId", "==", profile.id)),
    (s) => setPayments(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {}), [profile.id]);
  useEffect(() => onSnapshot(
    query(collection(db, "reviews"), where("mechanicId", "==", profile.id)),
    (s) => setReviews(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => {}), [profile.id]);

  // Push live GPS to Firestore only while mechanic is online/available, plus private liveLocations for active jobs
  useEffect(() => {
    if (!m?.available || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      async (p) => {
        const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
        setMe(loc);
        try {
          await updateDoc(doc(db, "mechanics", profile.id), { location: loc });
          const activeJobs = bookings.filter((b) => ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status));
          await Promise.all(activeJobs.map((b) =>
            setDoc(doc(db, "liveLocations", b.id), {
              mechanicId: profile.id,
              customerId: b.customerId,
              lat: loc.lat,
              lng: loc.lng,
              updatedAt: serverTimestamp(),
              active: true,
            }, { merge: true }).catch(() => {})
          ));
        } catch (e) { setErr(e.message); }
      },
      (e) => setErr(e.message),
      { enableHighAccuracy: true, maximumAge: 5000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [profile.id, m?.available, bookings]);

  const verifyOtp = async (bookingId) => {
    const otp = (otpMap[bookingId] || "").trim();
    if (otp.length !== 6) return setErr("Enter the 6-digit customer OTP.");
    setErr(""); setOtpBusy(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch(`${API_URL}/api/orders/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bookingId, otp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "OTP verification failed");
      setOtpMap((prev) => ({ ...prev, [bookingId]: "" }));
    } catch (e) { setErr(e.message); }
    setOtpBusy(false);
  };

  const toggle = () => updateDoc(doc(db, "mechanics", profile.id), { available: !m.available }).catch((e) => setErr(e.message));
  const setStatus = (b, status, extra = {}) =>
    updateDoc(doc(db, "bookings", b.id), { status, ...extra }).catch((e) => setErr(e.message));
  const next = (s) => STATUS_FLOW[STATUS_FLOW.indexOf(s) + 1];

  const paidPayments = useMemo(() => payments.filter((p) => p.status === "paid"), [payments]);
  const totalEarned = useMemo(() => paidPayments.reduce((s, p) => s + (p.amount || 0), 0), [paidPayments]);
  const monthEarned = useMemo(
    () => paidPayments.filter((p) => inRange(p.createdAt, "30d")).reduce((s, p) => s + (p.amount || 0), 0),
    [paidPayments]
  );

  const earnChart = useMemo(() => {
    const map = {};
    paidPayments.forEach((p) => {
      if (!p.createdAt?.seconds) return;
      const d = new Date(p.createdAt.seconds * 1000);
      const k =
        earnPeriod === "daily" ? d.toLocaleDateString("en-CA").slice(5)
        : earnPeriod === "weekly" ? `W${Math.ceil(d.getDate() / 7)} ${d.toLocaleString("en", { month: "short" })}`
        : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      map[k] = (map[k] || 0) + (p.amount || 0);
    });
    const out = Object.entries(map).slice(-8).map(([label, value]) => ({ label, value }));
    return out.length ? out : [{ label: "No data", value: 0 }];
  }, [paidPayments, earnPeriod]);

  if (!m) return <div className="center">Loading…</div>;
  const fresh = (m.faceVerifiedAt?.toMillis?.() ?? 0) > Date.now() - 12 * 3600 * 1000;
  const canGo = m.approved && m.profileComplete && (m.faceVerified || fresh);

  const today = new Date().toLocaleDateString("en-CA");
  const todayCount = bookings.filter((b) => dkey(b.createdAt) === today).length;
  const pendingCount = bookings.filter((b) => b.status === "pending").length;
  const activeCount = bookings.filter((b) => ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status)).length;
  const completedCount = bookings.filter((b) => b.status === "completed").length;

  const profilePct = [m.photoURL, m.experienceYears > 0, m.shopAddress, m.bio, m.services?.length > 0]
    .filter(Boolean).length * 20;

  const filteredJobs = bookings.filter((b) => {
    if (jobFilter === "pending") return b.status === "pending";
    if (jobFilter === "active") return ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status);
    if (jobFilter === "scheduled") return Boolean(b.scheduledAt);
    if (jobFilter === "completed") return b.status === "completed";
    if (jobFilter === "rejected") return ["rejected", "cancelled"].includes(b.status);
    return true;
  });

  return (
    <div className="admin-shell">
      <aside className="card admin-side">
        {TABS.map((t) => (
          <button key={t} className={`side-item ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
            <span>{t}</span>
            {t === "Jobs" && pendingCount > 0 && <span className="badge warn">{pendingCount}</span>}
          </button>
        ))}
      </aside>

      <section className="admin-main">
        <div className="card admin-bar">
          <div>
            <h2 style={{ margin: 0 }}>{tab}</h2>
            <small className="muted">
              {m.approved ? "Approved Mechanic" : "Awaiting Admin Approval"} · {m.ratingCount ? `★ ${m.ratingAvg.toFixed(1)} (${m.ratingCount})` : "No ratings yet"}
            </small>
          </div>
          <div className="actions" style={{ marginTop: 0 }}>
            <span className={`badge ${m.available ? "ok" : ""}`}>{m.available ? "Online" : "Offline"}</span>
            <button className="btn" disabled={!m.available && !canGo} onClick={toggle}>
              {m.available ? "Go offline" : "Go available"}
            </button>
          </div>
        </div>

        {err && <p className="error">{err}</p>}
        {me && !isInsideServiceArea(me) && (
          <p className="error">You are outside the {SERVICE_CENTER.name} service area (15 km radius).</p>
        )}
        {m.approved && !canGo && !m.available && (
          <p className="muted">Complete your profile in the Profile tab to go available.</p>
        )}

        {tab === "Overview" && (
          <div className="stack">
            <div className="stats">
              <div className="card stat"><small>Total Bookings</small><h2>{bookings.length}</h2><small className="muted">{todayCount} today</small></div>
              <div className="card stat"><small>Pending / Active</small><h2>{pendingCount} / {activeCount}</h2></div>
              <div className="card stat"><small>Completed Jobs</small><h2>{completedCount}</h2></div>
              <div className="card stat"><small>Verified Earnings</small><h2>₹{totalEarned.toLocaleString("en-IN")}</h2><small className="muted">₹{monthEarned} (30d)</small></div>
            </div>
            <div className="card">
              <h3>Monthly Earnings</h3>
              <BarChart data={earnChart} money />
            </div>
          </div>
        )}

        {tab === "Jobs" && (
          <div className="stack">
            <div className="card admin-bar">
              <div className="tabs">
                {[["all", "All"], ["pending", "Pending"], ["active", "Active"], ["scheduled", "Scheduled"], ["completed", "Completed"], ["rejected", "Rejected/Cancelled"]].map(([k, lbl]) => (
                  <button key={k} className={`tab ${jobFilter === k ? "on" : ""}`} onClick={() => setJobFilter(k)}>{lbl}</button>
                ))}
              </div>
            </div>
            <div className="card">
              {!wallet?.registrationPaid && (
                <p className="error" style={{ marginBottom: 10 }}>
                  Initial ₹500 wallet deposit required before accepting orders. Go to the Wallet tab to complete it.
                </p>
              )}
              {filteredJobs.length === 0 && <p className="muted">No jobs in this filter.</p>}
              {filteredJobs.map((b) => (
                <div key={b.id} className="booking">
                  <div className="row">
                    <span>
                      <b>{b.customerName} · {b.service} ({b.vehicle})</b>
                      {b.priority === "emergency" && <span className="badge bad" style={{ marginLeft: 8 }}>EMERGENCY</span>}
                      {b.scheduledAt && <span className="badge warn" style={{ marginLeft: 8 }}>Scheduled: {b.scheduledAt}</span>}
                    </span>
                    {me && b.customerLocation && <span>{distanceKm(me, b.customerLocation).toFixed(1)} km</span>}
                  </div>
                  {b.note && <p className="muted">{b.note}</p>}
                  {!["pending", "rejected", "cancelled"].includes(b.status) && b.customerPhone && (
                    <p className="muted">
                      Customer Phone: <a href={`tel:${b.customerPhone}`}><b>{b.customerPhone}</b></a>
                    </p>
                  )}
                  {!["pending", "rejected", "cancelled"].includes(b.status) && b.customerLocation && (
                    <p className="muted">
                      Fixed Service Address: <b>{b.customerAddress || `${b.customerLocation.lat.toFixed(5)}, ${b.customerLocation.lng.toFixed(5)}`}</b>
                    </p>
                  )}
                  {b.rejectionReason && <p className="error">Rejected: {b.rejectionReason}</p>}
                  <StatusTracker status={b.status} />
                  <QuoteInput b={b} />

                  {["accepted", "on_the_way", "arrived", "repairing"].includes(b.status) && (
                    <div className="actions">
                      <input
                        type="number"
                        placeholder="ETA (mins)"
                        value={etaMap[b.id] ?? b.estimatedMins ?? ""}
                        onChange={(e) => setEtaMap({ ...etaMap, [b.id]: e.target.value })}
                        style={{ maxWidth: 120 }}
                      />
                      <input
                        placeholder="Repair progress note…"
                        value={progMap[b.id] ?? b.repairProgress ?? ""}
                        onChange={(e) => setProgMap({ ...progMap, [b.id]: e.target.value })}
                        style={{ maxWidth: 260 }}
                      />
                      <button
                        className="btn ghost"
                        onClick={() => setStatus(b, b.status, {
                          estimatedMins: Number(etaMap[b.id] ?? b.estimatedMins ?? 0) || null,
                          repairProgress: progMap[b.id] ?? b.repairProgress ?? "",
                        })}
                      >
                        Save Progress
                      </button>
                    </div>
                  )}

                  <div className="actions">
                    {b.status === "pending" && (
                      <>
                        <button
                          className="btn"
                          disabled={!wallet?.registrationPaid}
                          onClick={() => setStatus(b, "accepted", { mechanicPhone: profile.phone || "" })}
                        >
                          Accept
                        </button>
                        <button className="btn ghost" onClick={() => setRejectId(rejectId === b.id ? null : b.id)}>Reject</button>
                      </>
                    )}
                    {b.customerLocation && !["pending", "rejected", "cancelled", "completed"].includes(b.status) && (
                      <a
                        className="btn ghost"
                        target="_blank"
                        rel="noreferrer"
                        href={`https://www.openstreetmap.org/directions?to=${b.customerLocation.lat},${b.customerLocation.lng}`}
                      >
                        Navigate
                      </a>
                    )}
                    {!["pending", "rejected", "cancelled", "completed"].includes(b.status) && next(b.status) !== "completed" && (
                      <button className="btn" onClick={() => setStatus(b, next(b.status))}>
                        Mark {STATUS_LABEL[next(b.status)]}
                      </button>
                    )}
                  </div>

                  {["arrived", "repairing"].includes(b.status) && (
                    <div className="facecard" style={{ marginTop: 8 }}>
                      <b>Complete Service via Customer OTP</b>
                      <div className="actions">
                        <input
                          placeholder="Enter 6-digit OTP"
                          maxLength={6}
                          value={otpMap[b.id] || ""}
                          onChange={(e) => setOtpMap({ ...otpMap, [b.id]: e.target.value.replace(/\D/g, "") })}
                          style={{ maxWidth: 160, margin: 0 }}
                        />
                        <button className="btn" disabled={otpBusy} onClick={() => verifyOtp(b.id)}>
                          {otpBusy ? "Verifying…" : "Verify OTP & Complete"}
                        </button>
                      </div>
                    </div>
                  )}

                  {rejectId === b.id && (
                    <div className="actions">
                      <input
                        placeholder="Rejection reason (optional)"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        style={{ maxWidth: 280 }}
                      />
                      <button
                        className="btn"
                        onClick={() => {
                          setStatus(b, "rejected", { rejectionReason: rejectReason || "Unavailable" });
                          setRejectId(null);
                          setRejectReason("");
                        }}
                      >
                        Confirm Reject
                      </button>
                    </div>
                  )}

                  {!["rejected", "cancelled"].includes(b.status) && <BookingChat booking={b} />}
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "Live Map" && (() => {
          const activeJob = bookings.find((b) => ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status) && b.customerLocation);
          return (
            <div className="card">
              <div className="row" style={{ marginBottom: 8 }}>
                <h3>Live GPS Location</h3>
                <span className="muted">
                  {m.available ? "Sharing live location with assigned customer" : "Go available to share live GPS"}
                  {activeJob ? ` · Destination: ${activeJob.customerName}` : ""}
                </span>
              </div>
              <MapView
                me={me || m.location}
                mechanics={activeJob ? [{ id: activeJob.id, name: `${activeJob.customerName} (Service Pin)`, location: activeJob.customerLocation }] : []}
                height={420}
              />
            </div>
          );
        })()}

        {tab === "Wallet" && <MechanicWallet mechanicId={profile.id} />}

        {tab === "Earnings" && (
          <div className="stack">
            <div className="card admin-bar">
              <div className="tabs">
                {["daily", "weekly", "monthly"].map((p) => (
                  <button key={p} className={`tab ${earnPeriod === p ? "on" : ""}`} onClick={() => setEarnPeriod(p)}>{p}</button>
                ))}
              </div>
              <button
                className="btn ghost"
                onClick={() =>
                  downloadCsv(
                    paidPayments.map((p) => ({
                      paymentId: p.id,
                      bookingId: p.bookingId,
                      amount: p.amount,
                      receipt: p.receipt || "",
                      date: dkey(p.createdAt),
                    })),
                    "mechanic-earnings.csv"
                  )
                }
              >
                Export CSV
              </button>
            </div>
            <div className="card">
              <h3>Verified Earnings ({earnPeriod})</h3>
              <BarChart data={earnChart} money />
            </div>
            <div className="card table-wrap">
              <h3>Payment History</h3>
              {paidPayments.length === 0 ? <p className="muted">No verified payments yet.</p> : (
                <table className="adm-table">
                  <thead><tr><th>Receipt</th><th>Booking</th><th>Amount</th><th>Date</th></tr></thead>
                  <tbody>
                    {paidPayments.map((p) => (
                      <tr key={p.id}>
                        <td>{p.receipt || p.id}</td>
                        <td><code>{p.bookingId?.slice(0, 8)}</code></td>
                        <td>₹{p.amount}</td>
                        <td>{fmtDate(p.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {tab === "Profile" && (
          <div className="stack">
            <div className="card">
              <div className="row">
                <b>Profile Completion: {profilePct}%</b>
                <span className="badge ok">{m.faceVerified ? "Verified by admin" : "Face verified ✓"}</span>
              </div>
              <div className="progress-track"><div className="progress-fill" style={{ width: `${profilePct}%` }} /></div>
              <MechanicProfile m={m} />
            </div>
            <div className="card">
              <h3>Customer Reviews ({reviews.length})</h3>
              {reviews.length === 0 ? <p className="muted">No reviews yet.</p> : reviews.map((r) => (
                <div key={r.id} className="booking">
                  <b>★ {r.rating}/5</b>
                  {r.comment && <p className="muted">{r.comment}</p>}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
