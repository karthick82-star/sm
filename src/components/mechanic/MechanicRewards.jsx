import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../../firebase";
import { apiPost } from "../../utils/api";
import { fmtDate } from "../admin/adminUtils";

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export default function MechanicRewards({ mechanicId, mechanic }) {
  const [wallet, setWallet] = useState(null);
  const [rewards, setRewards] = useState([]);
  const [redemptions, setRedemptions] = useState([]);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const u1 = onSnapshot(doc(db, "wallets", mechanicId), (s) => setWallet(s.exists() ? s.data() : null), () => {});
    const u2 = onSnapshot(
      query(collection(db, "mechanic_rewards"), where("mechanicId", "==", mechanicId)),
      (s) => setRewards(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      () => {}
    );
    const u3 = onSnapshot(
      query(collection(db, "mechanic_redemptions"), where("mechanicId", "==", mechanicId)),
      (s) => setRedemptions(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      () => {}
    );
    return () => { u1(); u2(); u3(); };
  }, [mechanicId]);

  const isOnline = Boolean(mechanic?.isOnline ?? mechanic?.available);
  const startSec = mechanic?.onlineStartedAt?.seconds || null;
  const liveDuration = isOnline && startSec ? Math.max(0, nowSec - startSec) : 0;
  const pct24h = Math.min(100, Math.round(((liveDuration % 86400) / 86400) * 100));

  const realPoints = Number(wallet?.rewardPoints || 0);
  const demoPoints = Number(wallet?.demoRewardPoints || 0);
  const redeemableCash = Math.floor(realPoints / 500) * 100;

  const syncRewards = async () => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      const res = await apiPost("/api/mechanic/rewards/sync");
      setMsg(res.awarded > 0 ? `Earned +${res.awarded} points!` : "Online session synced.");
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const redeem = async () => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      const res = await apiPost("/api/mechanic/rewards/redeem");
      setMsg(`Redeemed ${res.pointsDeducted} points for ₹${res.cashAmount} wallet credit!`);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div className="stack">
      <div className="stats">
        <div className="card stat">
          <small>Continuous Online Timer</small>
          <h2>{isOnline ? formatDuration(liveDuration) : "00:00:00"}</h2>
          <small className="muted">{isOnline ? `${pct24h}% towards next 24h (+100 pts)` : "Go Online to start 24h timer"}</small>
        </div>
        <div className="card stat">
          <small>Reward Points</small>
          <h2>{realPoints} pts</h2>
          <small className="muted">100 pts per continuous 24h online</small>
        </div>
        <div className="card stat">
          <small>Redeemable Value</small>
          <h2>₹{redeemableCash}</h2>
          <small className="muted">500 points = ₹100</small>
        </div>
        {demoPoints > 0 && (
          <div className="card stat">
            <small>Demo Test Points</small>
            <h2>{demoPoints} pts</h2>
            <small className="muted">DEMO ONLY (not real money)</small>
          </div>
        )}
      </div>

      <div className="card">
        <div className="row">
          <div>
            <h3>Redeem Rewards (500 pts = ₹100)</h3>
            <p className="muted">
              {realPoints >= 500
                ? `You have ${realPoints} points. Redeem 500 points for ₹100 virtual wallet credit.`
                : `Earn ${500 - realPoints} more points to unlock ₹100 redemption (minimum 500 points).`}
            </p>
          </div>
          <div className="actions" style={{ marginTop: 0 }}>
            <button className="btn ghost" disabled={busy || !isOnline} onClick={syncRewards}>Sync 24h Progress</button>
            <button className="btn" disabled={busy || realPoints < 500} onClick={redeem}>
              Redeem 500 pts → ₹100
            </button>
          </div>
        </div>
        <div className="progress-track" style={{ marginTop: 10 }}>
          <div className="progress-fill" style={{ width: `${Math.min(100, Math.round((realPoints / 500) * 100))}%` }} />
        </div>
        {msg && <p className="badge ok" style={{ marginTop: 8 }}>{msg}</p>}
        {err && <p className="error" style={{ marginTop: 8 }}>{err}</p>}
      </div>

      <div className="grid2">
        <div className="card table-wrap">
          <h3>Reward History ({rewards.length})</h3>
          {rewards.length === 0 ? <p className="muted">No reward points earned yet.</p> : (
            <table className="adm-table">
              <thead><tr><th>Type</th><th>Points</th><th>Mode</th><th>Date</th></tr></thead>
              <tbody>
                {rewards.slice(0, 20).map((r) => (
                  <tr key={r.id}>
                    <td>{r.rewardType}</td>
                    <td><b>+{r.points}</b></td>
                    <td><span className={`badge ${r.isDemo ? "warn" : "ok"}`}>{r.isDemo ? "DEMO" : "Real"}</span></td>
                    <td>{fmtDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card table-wrap">
          <h3>Redemption History ({redemptions.length})</h3>
          {redemptions.length === 0 ? <p className="muted">No redemptions yet.</p> : (
            <table className="adm-table">
              <thead><tr><th>Points</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
              <tbody>
                {redemptions.slice(0, 20).map((d) => (
                  <tr key={d.id}>
                    <td>−{d.pointsDeducted}</td>
                    <td><b>₹{d.cashAmount}</b></td>
                    <td><span className={`badge ${d.isDemo ? "warn" : "ok"}`}>{d.isDemo ? "DEMO" : d.status}</span></td>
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
