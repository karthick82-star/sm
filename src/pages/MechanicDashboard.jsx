import { useEffect, useMemo, useRef, useState } from "react";
import { doc, onSnapshot, updateDoc, collection, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";
import MapView from "../components/MapView";
import StatusTracker from "../components/StatusTracker";
import QuoteInput from "../components/QuoteInput";
import MechanicProfile from "../components/MechanicProfile";
import MechanicWallet from "../components/mechanic/MechanicWallet";
import MechanicRewards from "../components/mechanic/MechanicRewards";
import WeatherCard from "../components/WeatherCard";
import BookingChat from "../components/BookingChat";
import { BarChart } from "../components/Charts";
import { DEFAULT_ZONES, STATUS_FLOW, STATUS_LABEL, TRICHY_CENTER, distanceKm, getRoute, isInsideServiceArea } from "../utils/geo";
import { apiGet, apiPost } from "../utils/api";
import { prepareBookingPhoto } from "../utils/photos";
import { dkey, downloadCsv, fmtDate, inRange } from "../components/admin/adminUtils";

const TABS = ["Overview", "Jobs", "Live Map", "Wallet", "Rewards", "Earnings", "Profile"];

export default function MechanicDashboard() {
  const { profile } = useAuth();
  const [tab, setTab] = useState("Overview");
  const [m, setM] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [zones, setZones] = useState(DEFAULT_ZONES);
  const [weather, setWeather] = useState(null);
  const [demoWeatherTrigger, setDemoWeatherTrigger] = useState(0);
  const [bookings, setBookings] = useState([]);
  const [payments, setPayments] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [me, setMe] = useState(null);
  const [mechRoute, setMechRoute] = useState(null);
  const [presenceBusy, setPresenceBusy] = useState(false);
  const [gpsErr, setGpsErr] = useState("");
  const [err, setErr] = useState("");
  const [jobFilter, setJobFilter] = useState("all");
  const [rejectId, setRejectId] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [cancelId, setCancelId] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [etaMap, setEtaMap] = useState({});
  const [progMap, setProgMap] = useState({});
  const [otpMap, setOtpMap] = useState({});
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpErrMap, setOtpErrMap] = useState({});
  const [photoBusyId, setPhotoBusyId] = useState(null);
  const [earnPeriod, setEarnPeriod] = useState("monthly");
  const lastGpsPushRef = useRef(0);

  useEffect(() => {
    apiPost("/api/wallet/ensure").catch(() => { });
  }, [profile.id]);

  useEffect(() => onSnapshot(doc(db, "mechanics", profile.id), (s) => setM({ id: s.id, ...s.data() })), [profile.id]);
  useEffect(() => onSnapshot(doc(db, "wallets", profile.id), (s) => setWallet(s.exists() ? s.data() : null), () => { }), [profile.id]);
  useEffect(() => onSnapshot(collection(db, "serviceZones"), (s) => {
    if (!s.empty) setZones(s.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, () => { }), []);
  useEffect(() => onSnapshot(doc(db, "demo_weather_settings", "global"), () => setDemoWeatherTrigger((n) => n + 1), () => {}), []);

  useEffect(() => {
    const loc = me || m?.location || TRICHY_CENTER;
    const load = () => apiGet(`/api/weather?lat=${loc.lat}&lng=${loc.lng}&saveLog=false`).then(setWeather).catch(() => {});
    load();
    const id = setInterval(load, 12 * 60 * 1000);
    return () => clearInterval(id);
  }, [me?.lat?.toFixed(2), me?.lng?.toFixed(2), m?.location?.lat?.toFixed(2), demoWeatherTrigger]);
  useEffect(() => onSnapshot(
    query(collection(db, "bookings"), where("mechanicId", "==", profile.id)),
    (s) => setBookings(s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
    (e) => setErr(e.message)), [profile.id]);
  useEffect(() => onSnapshot(
    query(collection(db, "payments"), where("mechanicId", "==", profile.id)),
    (s) => setPayments(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => { }), [profile.id]);
  useEffect(() => onSnapshot(
    query(collection(db, "reviews"), where("mechanicId", "==", profile.id)),
    (s) => setReviews(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => { }), [profile.id]);

  // Push real-time GPS every ~7s only while mechanic is explicitly Online
  const isOnline = Boolean(m?.isOnline ?? m?.available);
  useEffect(() => {
    if (!isOnline) return;
    if (!navigator.geolocation) {
      setGpsErr("Geolocation is not supported by this browser.");
      return;
    }
    setGpsErr("");
    let latest = null;
    const pushLoc = async (loc) => {
      if (!loc) return;
      const now = Date.now();
      if (now - lastGpsPushRef.current < 5500) return;
      lastGpsPushRef.current = now;
      try {
        await apiPost("/api/mechanic/location", loc);
      } catch (e) { setGpsErr(e.message); }
    };
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
        latest = loc;
        setMe(loc);
        setGpsErr("");
        pushLoc(loc);
      },
      (e) => {
        setGpsErr(
          e.code === 1
            ? "GPS permission denied. Enable location access in browser settings to stay online."
            : e.message || "Location service unavailable."
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
    const timer = setInterval(() => {
      if (latest) pushLoc(latest);
    }, 7000);
    return () => {
      navigator.geolocation.clearWatch(id);
      clearInterval(timer);
    };
  }, [profile.id, isOnline]);

  // Draw OSRM route to active customer on Live Map tab
  const activeJobForMap = bookings.find((b) => ["accepted", "on_the_way", "arrived", "repairing"].includes(b.status) && b.customerLocation);
  useEffect(() => {
    setMechRoute(null);
    const origin = me || m?.location;
    if (origin && activeJobForMap?.customerLocation) {
      getRoute(origin, activeJobForMap.customerLocation).then(setMechRoute).catch(() => {});
    }
  }, [activeJobForMap?.id, me?.lat?.toFixed(3), me?.lng?.toFixed(3)]);

  const verifyOtp = async (bookingId) => {
    const otp = (otpMap[bookingId] || "").trim();
    if (otp.length !== 6) {
      setOtpErrMap((p) => ({ ...p, [bookingId]: "Enter the 6-digit customer OTP." }));
      return setErr("Enter the 6-digit customer OTP.");
    }
    setErr("");
    setOtpErrMap((p) => ({ ...p, [bookingId]: "" }));
    setOtpBusy(true);
    try {
      await apiPost("/api/orders/verify-otp", { bookingId, otp });
      setOtpMap((prev) => ({ ...prev, [bookingId]: "" }));
    } catch (e) {
      setErr(e.message);
      setOtpErrMap((p) => ({ ...p, [bookingId]: e.message }));
    }
    setOtpBusy(false);
  };

  const toggle = () => {
    setErr(""); setGpsErr("");
    if (isOnline) {
      setPresenceBusy(true);
      apiPost("/api/mechanic/presence", { online: false })
        .catch((e) => setErr(e.message))
        .finally(() => setPresenceBusy(false));
      return;
    }
    if (!navigator.geolocation) {
      setGpsErr("Geolocation is required to go online.");
      return;
    }
    setPresenceBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (p) => {
        const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
        setMe(loc);
        try {
          await apiPost("/api/mechanic/presence", { online: true, lat: loc.lat, lng: loc.lng });
        } catch (e) { setErr(e.message); }
        setPresenceBusy(false);
      },
      (e) => {
        setGpsErr(
          e.code === 1
            ? "GPS permission denied. Allow location access to enable Online Mode."
            : e.message || "Unable to fetch GPS location."
        );
        setPresenceBusy(false);
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };
  const setStatus = (b, status, reason = "") =>
    apiPost(`/api/bookings/${b.id}/status`, { status, reason }).catch((e) => setErr(e.message));
  const saveProgress = (b) =>
    apiPost(`/api/bookings/${b.id}/progress`, {
      estimatedMins: Number(etaMap[b.id] ?? b.estimatedMins ?? 0) || null,
      repairProgress: progMap[b.id] ?? b.repairProgress ?? "",
    }).catch((e) => setErr(e.message));
  const uploadRepairPhoto = async (b, kind, e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoBusyId(b.id); setErr("");
    try {
      const url = await prepareBookingPhoto(file, b.id);
      await apiPost(`/api/bookings/${b.id}/photos`, { kind, photos: [url] });
    } catch (x) { setErr(x.message); }
    setPhotoBusyId(null);
  };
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
            <span className={`badge ${!isOnline ? "" : (m.currentBookingId || activeCount > 0) ? "warn" : "ok"}`}>
              {!isOnline ? "OFFLINE" : (m.currentBookingId || activeCount > 0) ? "ONLINE AND BUSY" : "ONLINE AND AVAILABLE"}
            </span>
            <button className="btn" disabled={presenceBusy || (!isOnline && !canGo)} onClick={toggle}>
              {presenceBusy ? "Updating…" : isOnline ? "Go Offline" : "Go Online"}
            </button>
          </div>
        </div>

        {err && <p className="error">{err}</p>}
        {gpsErr && <p className="error">{gpsErr}</p>}
        {me && !isInsideServiceArea(me, zones) && (
          <p className="error">You are outside all configured active service zones.</p>
        )}
        {m.approved && !canGo && !m.available && (
          <p className="muted">Complete your profile in the Profile tab to go available.</p>
        )}

        {tab === "Overview" && (
          <div className="stack">
            <div className="demo-banner">
              <b>DEMO MONEY MODE:</b> Virtual Wallet Balance <b>₹{Number(wallet?.balance ?? 1000).toFixed(0)}</b> · Reward Points: <b>{Number(wallet?.rewardPoints || 0)} pts</b> (100 pts / 24h online · 500 pts = ₹100).
            </div>
            <WeatherCard weather={weather} />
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
                  {b.status === "cancelled" && b.cancellationReason && (
                    <p className="error">Cancelled ({b.cancelledBy || "user"}): {b.cancellationReason}</p>
                  )}
                  {(b.damagePhotos?.length > 0 || b.beforePhotos?.length > 0 || b.afterPhotos?.length > 0) && (
                    <div className="photo-grid">
                      {(b.damagePhotos || []).map((u, i) => <img key={`d-${i}`} className="photo-thumb" src={u} alt="Customer issue" title="Customer issue photo" />)}
                      {(b.beforePhotos || []).map((u, i) => <img key={`b-${i}`} className="photo-thumb" src={u} alt="Before repair" title="Before repair" />)}
                      {(b.afterPhotos || []).map((u, i) => <img key={`a-${i}`} className="photo-thumb" src={u} alt="After repair" title="After repair" />)}
                    </div>
                  )}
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
                      <button className="btn ghost" onClick={() => saveProgress(b)}>
                        Save Progress
                      </button>
                      <label className="btn ghost" style={{ fontSize: "0.82rem" }}>
                        {photoBusyId === b.id ? "Uploading…" : "Before Photo"}
                        <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={photoBusyId === b.id} onChange={(e) => uploadRepairPhoto(b, "before", e)} />
                      </label>
                      <label className="btn ghost" style={{ fontSize: "0.82rem" }}>
                        {photoBusyId === b.id ? "Uploading…" : "After Photo"}
                        <input type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={photoBusyId === b.id} onChange={(e) => uploadRepairPhoto(b, "after", e)} />
                      </label>
                    </div>
                  )}

                  <div className="actions">
                    {b.status === "pending" && (
                      <>
                        <button className="btn" onClick={() => setStatus(b, "accepted")}>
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
                    {["accepted", "on_the_way", "arrived", "repairing"].includes(b.status) && (
                      <button className="btn ghost" onClick={() => { setCancelId(cancelId === b.id ? null : b.id); setCancelReason(""); }}>
                        Cancel Order
                      </button>
                    )}
                  </div>

                  {cancelId === b.id && (
                    <div className="facecard" style={{ marginTop: 8 }}>
                      <b>Cancel Order — Reason Required</b>
                      <div className="actions" style={{ marginTop: 6 }}>
                        {["Vehicle issue beyond tools", "Customer unreachable", "Emergency / unavailable"].map((r) => (
                          <button key={r} type="button" className="chip" onClick={() => setCancelReason(r)}>{r}</button>
                        ))}
                      </div>
                      <input
                        placeholder="Enter reason for cancelling…"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        maxLength={250}
                      />
                      <div className="actions">
                        <button
                          className="btn"
                          onClick={() => {
                            if (cancelReason.trim().length < 3) return setErr("Please enter a cancellation reason (at least 3 characters).");
                            setStatus(b, "cancelled", cancelReason.trim());
                            setCancelId(null);
                            setCancelReason("");
                          }}
                        >
                          Confirm Cancel
                        </button>
                        <button className="btn ghost" type="button" onClick={() => { setCancelId(null); setCancelReason(""); }}>
                          Keep Job
                        </button>
                      </div>
                    </div>
                  )}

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
                      {otpErrMap[b.id] && <p className="error" style={{ marginTop: 6 }}>{otpErrMap[b.id]}</p>}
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
                          setStatus(b, "rejected", rejectReason || "Unavailable");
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
          const activeJob = activeJobForMap;
          return (
            <div className="card">
              <div className="row" style={{ marginBottom: 8 }}>
                <h3>Live GPS Location</h3>
                <span className="muted">
                  {isOnline ? "Sharing live GPS location every ~7s" : "Go Online to share live GPS"}
                  {activeJob ? ` · Destination: ${activeJob.customerName}` : ""}
                  {mechRoute ? ` (${mechRoute.km.toFixed(1)} km · ~${mechRoute.mins} mins)` : ""}
                </span>
              </div>
              <MapView
                me={me || m.location}
                meIconType="mechanic"
                zones={zones}
                mechanics={activeJob ? [{ id: activeJob.id, name: `${activeJob.customerName} (Service Pin)`, location: activeJob.customerLocation, isCustomer: true }] : []}
                route={mechRoute}
                height={420}
              />
            </div>
          );
        })()}

        {tab === "Wallet" && <MechanicWallet mechanicId={profile.id} />}
        {tab === "Rewards" && <MechanicRewards mechanicId={profile.id} mechanic={m} />}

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
