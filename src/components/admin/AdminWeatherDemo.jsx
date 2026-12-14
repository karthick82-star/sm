import { useState } from "react";
import { apiPost } from "../../utils/api";
import { fmtDate } from "./adminUtils";

const WEATHER_OPTIONS = ["Normal", "Cloudy", "Rainy", "Heavy Rain", "Severe Weather", "Thunderstorm"];
const TIME_OPTIONS = [
  { label: "Current real-time weather", hours: 0 },
  { label: "Simulate 1 hour", hours: 1 },
  { label: "Simulate 6 hours", hours: 6 },
  { label: "Simulate 12 hours", hours: 12 },
  { label: "Simulate 23 hours", hours: 23 },
  { label: "Simulate 24 hours", hours: 24 },
  { label: "Simulate 48 hours", hours: 48 },
];

export function WeatherDemoTab({ demoSettings, mechs, rewards, redemptions, sessions, setErr }) {
  const [simWeather, setSimWeather] = useState(demoSettings?.simulatedWeather || "Rainy");
  const [simHours, setSimHours] = useState(demoSettings?.simulatedHours || 0);
  const [mechId, setMechId] = useState(mechs[0]?.id || "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const applyWeather = async (enabled, weatherOverride = simWeather, hoursOverride = simHours) => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      const res = await apiPost("/api/admin/demo-weather", {
        enabled,
        simulatedWeather: weatherOverride,
        simulatedHours: Number(hoursOverride),
      });
      setMsg(enabled
        ? `DEMO MODE ON: ${res.simulatedWeather} (+₹${res.simulatedSurcharge}) · ${res.simulatedHours}h simulated.`
        : "Demo Weather Mode disabled (back to live Open-Meteo).");
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const runRewardAction = async (action) => {
    const target = mechId || mechs[0]?.id;
    if (!target) return setErr("No mechanic account found to simulate rewards.");
    setErr(""); setMsg(""); setBusy(true);
    try {
      const res = await apiPost("/api/admin/demo-reward", { mechanicId: target, action });
      setMsg(`Demo reward action (${action}): ${JSON.stringify(res)}`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div className="stack">
      <div className="demo-banner">
        <b>ADMIN DEMO / TESTING PANEL:</b> Simulated weather and demo reward points are strictly isolated from real payments and real money.
        Current status: <b>{demoSettings?.enabled ? `DEMO ACTIVE (${demoSettings.simulatedWeather} · +₹${demoSettings.simulatedSurcharge})` : "LIVE OPEN-METEO WEATHER"}</b>
      </div>

      {msg && <p className="badge ok">{msg}</p>}

      <div className="grid2">
        <div className="card">
          <h3>Weather & Time Simulation</h3>
          <label className="muted">Weather Condition</label>
          <select value={simWeather} onChange={(e) => setSimWeather(e.target.value)}>
            {WEATHER_OPTIONS.map((w) => (
              <option key={w} value={w}>
                {w} ({w === "Rainy" ? "+₹100" : ["Heavy Rain", "Severe Weather", "Thunderstorm"].includes(w) ? "+₹150" : "₹0"})
              </option>
            ))}
          </select>
          <label className="muted">Time Simulation</label>
          <select value={simHours} onChange={(e) => setSimHours(Number(e.target.value))}>
            {TIME_OPTIONS.map((t) => <option key={t.hours} value={t.hours}>{t.label}</option>)}
          </select>
          <div className="actions">
            <button className="btn" disabled={busy} onClick={() => applyWeather(true)}>Enable Demo Mode & Apply Weather</button>
            <button className="btn ghost" disabled={busy} onClick={() => applyWeather(true, simWeather, simHours)}>Simulate Time</button>
            <button className="btn ghost" disabled={busy} onClick={() => applyWeather(false, "Normal", 0)}>Disable Demo Mode</button>
          </div>
        </div>

        <div className="card">
          <h3>Mechanic 24h Reward Simulator</h3>
          <label className="muted">Target Mechanic</label>
          <select value={mechId} onChange={(e) => setMechId(e.target.value)}>
            {mechs.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.id.slice(0, 8)})</option>)}
          </select>
          <div className="actions">
            <button className="btn" disabled={busy} onClick={() => runRewardAction("simulate_24h")}>Test Reward (24h → +100 Demo Pts)</button>
            <button className="btn ghost" disabled={busy} onClick={() => runRewardAction("simulate_5x24h")}>Simulate 5 × 24h (+500 Demo Pts)</button>
            <button className="btn ghost" disabled={busy} onClick={() => runRewardAction("test_redeem")}>Test 500-Pt → ₹100 Demo Redeem</button>
            <button className="btn ghost" disabled={busy} onClick={() => runRewardAction("reset")}>Reset Demo Data</button>
          </div>
        </div>
      </div>

      <div className="grid2">
        <div className="card table-wrap">
          <h3>Online Sessions ({sessions.length})</h3>
          {sessions.length === 0 ? <p className="muted">No online sessions yet.</p> : (
            <table className="adm-table">
              <thead><tr><th>Mechanic</th><th>Status</th><th>Duration</th><th>Rewarded</th></tr></thead>
              <tbody>
                {sessions.slice(0, 15).map((s) => (
                  <tr key={s.id}>
                    <td><code>{s.mechanicId?.slice(0, 8)}</code></td>
                    <td><span className={`badge ${s.status === "active" ? "ok" : ""}`}>{s.status}</span></td>
                    <td>{Math.round((s.duration || 0) / 60)} min</td>
                    <td>{s.rewardAwarded ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card table-wrap">
          <h3>Rewards ({rewards.length}) & Redemptions ({redemptions.length})</h3>
          {rewards.length === 0 && redemptions.length === 0 ? <p className="muted">No reward or redemption records yet.</p> : (
            <table className="adm-table">
              <thead><tr><th>Kind</th><th>Mechanic</th><th>Points / ₹</th><th>Mode</th><th>Date</th></tr></thead>
              <tbody>
                {rewards.slice(0, 10).map((r) => (
                  <tr key={`rw-${r.id}`}>
                    <td>Reward</td>
                    <td><code>{r.mechanicId?.slice(0, 8)}</code></td>
                    <td>+{r.points} pts</td>
                    <td><span className={`badge ${r.isDemo ? "warn" : "ok"}`}>{r.isDemo ? "DEMO" : "Real"}</span></td>
                    <td>{fmtDate(r.createdAt)}</td>
                  </tr>
                ))}
                {redemptions.slice(0, 10).map((d) => (
                  <tr key={`rd-${d.id}`}>
                    <td>Redeem</td>
                    <td><code>{d.mechanicId?.slice(0, 8)}</code></td>
                    <td>−{d.pointsDeducted} pts → ₹{d.cashAmount}</td>
                    <td><span className={`badge ${d.isDemo ? "warn" : "ok"}`}>{d.isDemo ? "DEMO" : "Real"}</span></td>
                    <td>{fmtDate(d.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
