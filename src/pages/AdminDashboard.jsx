import { useEffect, useState } from "react";
import { collection, onSnapshot, doc, updateDoc, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";
import { OverviewTab, AnalyticsTab, LiveMapTab } from "../components/admin/AdminOverview";
import { MechanicsTab, CustomersTab } from "../components/admin/AdminPeople";
import {
  BookingsTab,
  FinanceTab,
  ComplaintsTab,
  ServicesTab,
  LogsTab,
  SettingsTab,
} from "../components/admin/AdminOperations";
import { WalletsTab } from "../components/admin/AdminWallets";
import { ZonesTab, SosTab } from "../components/admin/AdminZonesSos";
import { WeatherDemoTab } from "../components/admin/AdminWeatherDemo";

const NAV = [
  "Overview",
  "Analytics",
  "Mechanics",
  "Customers",
  "Bookings",
  "Finance",
  "Wallets",
  "Weather & Demo",
  "Service Zones",
  "SOS Alerts",
  "Live Map",
  "Complaints",
  "Services",
  "Notifications",
  "Settings",
];

export default function AdminDashboard() {
  const { profile, patchProfile } = useAuth();
  const [tab, setTab] = useState("Overview");
  const [search, setSearch] = useState("");
  const [range, setRange] = useState("30d");
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [users, setUsers] = useState([]);
  const [mechs, setMechs] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [payments, setPayments] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [svcs, setSvcs] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [faceLogs, setFaceLogs] = useState([]);
  const [wallets, setWallets] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [zones, setZones] = useState([]);
  const [sosAlerts, setSosAlerts] = useState([]);
  const [demoSettings, setDemoSettings] = useState(null);
  const [onlineSessions, setOnlineSessions] = useState([]);
  const [mechRewards, setMechRewards] = useState([]);
  const [mechRedemptions, setMechRedemptions] = useState([]);

  useEffect(() => {
    setLoading(true);
    const h = (set, done) => (s) => {
      set(s.docs.map((d) => ({ id: d.id, ...d.data() })));
      if (done) setLoading(false);
    };
    const e = (x) => {
      setErr(x.message);
      setLoading(false);
    };
    const unsubs = [
      onSnapshot(collection(db, "users"), h(setUsers, true), e),
      onSnapshot(collection(db, "mechanics"), h(setMechs), e),
      onSnapshot(collection(db, "bookings"), h(setBookings), e),
      onSnapshot(collection(db, "payments"), h(setPayments), e),
      onSnapshot(collection(db, "complaints"), h(setComplaints), e),
      onSnapshot(collection(db, "services"), h(setSvcs), e),
      onSnapshot(query(collection(db, "notifications"), where("userId", "==", profile.id)), h(setNotifications), () => {}),
      onSnapshot(collection(db, "faceVerificationLogs"), h(setFaceLogs), () => {}),
      onSnapshot(collection(db, "wallets"), h(setWallets), () => {}),
      onSnapshot(collection(db, "withdrawals"), h(setWithdrawals), () => {}),
      onSnapshot(collection(db, "serviceZones"), h(setZones), () => {}),
      onSnapshot(collection(db, "sosAlerts"), (s) => setSosAlerts(
        s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
      ), () => {}),
      onSnapshot(doc(db, "demo_weather_settings", "global"), (s) => setDemoSettings(s.exists() ? s.data() : null), () => {}),
      onSnapshot(collection(db, "mechanic_online_sessions"), h(setOnlineSessions), () => {}),
      onSnapshot(collection(db, "mechanic_rewards"), h(setMechRewards), () => {}),
      onSnapshot(collection(db, "mechanic_redemptions"), h(setMechRedemptions), () => {}),
    ];
    return () => unsubs.forEach((u) => u());
  }, [profile.id, reloadKey]);

  const upd = (col, id, data) => updateDoc(doc(db, col, id), data).catch((x) => setErr(x.message));

  const pendingMechs = mechs.filter((m) => !m.approved).length;
  const openComplaints = complaints.filter((c) => c.status !== "resolved").length;
  const unreadNotes = notifications.filter((n) => !n.read).length;
  const activeSosCount = sosAlerts.filter((s) => s.status === "active").length;

  const badgeFor = (name) => {
    if (name === "Mechanics" && pendingMechs) return pendingMechs;
    if (name === "SOS Alerts" && activeSosCount) return activeSosCount;
    if (name === "Complaints" && openComplaints) return openComplaints;
    if (name === "Notifications" && unreadNotes) return unreadNotes;
    return null;
  };

  return (
    <div className="admin-shell">
      <aside className="card admin-side">
        {NAV.map((item) => {
          const badge = badgeFor(item);
          return (
            <button
              key={item}
              className={`side-item ${tab === item ? "on" : ""}`}
              onClick={() => setTab(item)}
            >
              <span>{item}</span>
              {badge != null && <span className="badge warn">{badge}</span>}
            </button>
          );
        })}
      </aside>

      <section className="admin-main">
        <div className="card admin-bar">
          <div>
            <h2 style={{ margin: 0 }}>{tab}</h2>
            <small className="muted">SpotMechanic Enterprise Operations</small>
          </div>
          <div className="actions" style={{ marginTop: 0 }}>
            <input
              placeholder="Global search (name, ID, email)…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select value={range} onChange={(e) => setRange(e.target.value)}>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
              <option value="all">All time</option>
            </select>
            <button className="btn ghost" onClick={() => setReloadKey((k) => k + 1)}>Refresh</button>
          </div>
        </div>

        {err && <p className="error">{err}</p>}
        <div className="demo-banner">
          <b>DEMO MONEY MODE:</b> Admin dashboard operates on simulated Razorpay test transactions, virtual ₹1,000 mechanic credits, and demo Tuesday withdrawals.
        </div>

        {loading ? (
          <div className="stats">
            {[1, 2, 3, 4].map((i) => <div key={i} className="skel" />)}
          </div>
        ) : (
          <>
            {tab === "Overview" && (
              <OverviewTab users={users} mechs={mechs} bookings={bookings} payments={payments} complaints={complaints} />
            )}
            {tab === "Analytics" && (
              <AnalyticsTab users={users} mechs={mechs} bookings={bookings} payments={payments} range={range} />
            )}
            {tab === "Mechanics" && (
              <MechanicsTab mechs={mechs} users={users} bookings={bookings} payments={payments} search={search} upd={upd} />
            )}
            {tab === "Customers" && (
              <CustomersTab users={users} bookings={bookings} payments={payments} complaints={complaints} search={search} upd={upd} />
            )}
            {tab === "Bookings" && (
              <BookingsTab bookings={bookings} mechs={mechs} search={search} range={range} setErr={setErr} />
            )}
            {tab === "Finance" && (
              <FinanceTab payments={payments} bookings={bookings} search={search} range={range} />
            )}
            {tab === "Wallets" && <WalletsTab wallets={wallets} withdrawals={withdrawals} mechs={mechs} bookings={bookings} payments={payments} />}
            {tab === "Weather & Demo" && (
              <WeatherDemoTab
                demoSettings={demoSettings}
                mechs={mechs}
                rewards={mechRewards}
                redemptions={mechRedemptions}
                sessions={onlineSessions}
                setErr={setErr}
              />
            )}
            {tab === "Service Zones" && <ZonesTab zones={zones} setErr={setErr} />}
            {tab === "SOS Alerts" && <SosTab sosAlerts={sosAlerts} setErr={setErr} />}
            {tab === "Live Map" && <LiveMapTab mechs={mechs} bookings={bookings} />}
            {tab === "Complaints" && <ComplaintsTab complaints={complaints} upd={upd} />}
            {tab === "Services" && <ServicesTab svcs={svcs} setErr={setErr} />}
            {tab === "Notifications" && <LogsTab notifications={notifications} faceLogs={faceLogs} upd={upd} />}
            {tab === "Settings" && <SettingsTab profile={profile} patchProfile={patchProfile} setErr={setErr} />}
          </>
        )}
      </section>
    </div>
  );
}
