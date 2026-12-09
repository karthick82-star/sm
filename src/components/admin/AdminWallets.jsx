import { useState } from "react";
import { auth } from "../../firebase";
import { fmtDate } from "./adminUtils";

const API_URL = (import.meta.env.VITE_FACE_API_URL || "http://localhost:8001").replace(/\/$/, "");

export function WalletsTab({ wallets, withdrawals, mechs }) {
  const [busyId, setBusyId] = useState(null);
  const [err, setErr] = useState("");
  const mechName = (id) => mechs.find((m) => m.id === id)?.name || id?.slice(0, 8);

  const totalComm = wallets.reduce((s, w) => s + Number(w.totalCommission || 0), 0);
  const totalBal = wallets.reduce((s, w) => s + Number(w.balance || 0), 0);
  const regCount = wallets.filter((w) => w.registrationPaid).length;

  const review = async (id, approve) => {
    setErr(""); setBusyId(id);
    try {
      const token = await auth.currentUser?.getIdToken();
      const path = approve ? `/api/wallet/withdrawals/${id}/approve` : `/api/wallet/withdrawals/${id}/reject`;
      const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(approve ? {} : { reason: "Rejected by admin" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Action failed");
    } catch (e) { setErr(e.message); }
    setBusyId(null);
  };

  return (
    <div className="stack">
      <div className="stats">
        <div className="card stat"><small>15% Admin Commission</small><h2>₹{totalComm.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>Mechanic Wallet Balances</small><h2>₹{totalBal.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>₹500 Deposits Paid</small><h2>{regCount}</h2></div>
        <div className="card stat"><small>Pending Withdrawals</small><h2>{withdrawals.filter((w) => w.status === "pending").length}</h2></div>
      </div>

      {err && <p className="error">{err}</p>}

      <div className="card table-wrap">
        <h3>Withdrawal Requests (Tuesday Policy)</h3>
        {withdrawals.length === 0 ? <p className="muted">No withdrawal requests yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Mechanic</th><th>Amount</th><th>Bank (Masked)</th><th>Status</th><th>Date</th><th>Actions</th></tr></thead>
            <tbody>
              {withdrawals.map((w) => (
                <tr key={w.id}>
                  <td><b>{mechName(w.mechanicId)}</b></td>
                  <td>₹{w.amount}</td>
                  <td>{w.bankName} · {w.maskedAccount || "****"}<div className="muted">{w.ifsc}</div></td>
                  <td><span className={`badge ${w.status === "paid" || w.status === "approved" ? "ok" : w.status === "rejected" ? "bad" : "warn"}`}>{w.status}</span></td>
                  <td>{fmtDate(w.createdAt)}</td>
                  <td>
                    {w.status === "pending" && (
                      <div className="actions">
                        <button className="btn" disabled={busyId === w.id} onClick={() => review(w.id, true)}>Approve</button>
                        <button className="btn ghost" disabled={busyId === w.id} onClick={() => review(w.id, false)}>Reject</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card table-wrap">
        <h3>Mechanic Wallets ({wallets.length})</h3>
        {wallets.length === 0 ? <p className="muted">No mechanic wallets yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Mechanic</th><th>₹500 Deposit</th><th>Withdrawable</th><th>Promo</th><th>Earned (85%)</th><th>Commission (15%)</th></tr></thead>
            <tbody>
              {wallets.map((w) => (
                <tr key={w.id}>
                  <td><b>{mechName(w.id)}</b></td>
                  <td><span className={`badge ${w.registrationPaid ? "ok" : "warn"}`}>{w.registrationPaid ? "Paid" : "Unpaid"}</span></td>
                  <td>₹{Number(w.balance || 0).toFixed(0)}</td>
                  <td>₹{Number(w.promoBalance || 0).toFixed(0)}</td>
                  <td>₹{Number(w.totalEarned || 0).toFixed(0)}</td>
                  <td>₹{Number(w.totalCommission || 0).toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
