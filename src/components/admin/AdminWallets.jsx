import { useState } from "react";
import { auth } from "../../firebase";
import { API_URL } from "../../utils/api";
import { fmtDate } from "./adminUtils";

export function WalletsTab({ wallets, withdrawals, mechs, bookings = [], payments = [] }) {
  const [busyId, setBusyId] = useState(null);
  const [rejectReasonMap, setRejectReasonMap] = useState({});
  const [err, setErr] = useState("");
  const mechName = (id) => mechs.find((m) => m.id === id)?.name || id?.slice(0, 8);

  const totalCustomerPayments = payments
    .filter((p) => p.status === "paid" && p.type !== "registration")
    .reduce((s, p) => s + Number(p.amount || 0), 0);
  const totalComm = wallets.reduce((s, w) => s + Number(w.totalCommission || 0), 0);
  const totalEarned = wallets.reduce((s, w) => s + Number(w.totalEarned || 0), 0);
  const totalBal = wallets.reduce((s, w) => s + Number(w.balance || 0), 0);
  const totalInitialDemo = wallets.reduce((s, w) => s + Number(w.initialDemoCredit || 0), 0);
  const approvedW = withdrawals.filter((w) => w.status === "approved" || w.status === "paid").length;
  const rejectedW = withdrawals.filter((w) => w.status === "rejected").length;
  const settledOrders = bookings.filter((b) => b.settled || b.paymentStatus === "paid");

  const review = async (id, approve) => {
    setErr(""); setBusyId(id);
    try {
      const token = await auth.currentUser?.getIdToken();
      const path = approve ? `/api/wallet/withdrawals/${id}/approve` : `/api/wallet/withdrawals/${id}/reject`;
      const reason = (rejectReasonMap[id] || "").trim() || "Rejected by admin";
      const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(approve ? {} : { reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Action failed");
    } catch (e) { setErr(e.message); }
    setBusyId(null);
  };

  return (
    <div className="stack">
      <div className="demo-banner">
        <b>DEMO MONEY MODE:</b> All wallets, ₹1,000 initial mechanic credits, 15%/85% splits, and Tuesday withdrawal reviews are simulated ledger records. No real bank payouts occur.
      </div>
      <div className="stats">
        <div className="card stat"><small>Demo Customer Payments</small><h2>₹{totalCustomerPayments.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>15% Admin Commission</small><h2>₹{totalComm.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>85% Mechanic Earnings</small><h2>₹{totalEarned.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>Virtual Wallet Balances</small><h2>₹{totalBal.toLocaleString("en-IN")}</h2></div>
        <div className="card stat"><small>Initial ₹1,000 Credits</small><h2>{wallets.length} (₹{totalInitialDemo.toLocaleString("en-IN")})</h2></div>
        <div className="card stat"><small>Demo Withdrawals (P / A / R)</small><h2>{withdrawals.filter((w) => w.status === "pending").length} / {approvedW} / {rejectedW}</h2></div>
      </div>

      {err && <p className="error">{err}</p>}

      <div className="card table-wrap">
        <h3>Demo Withdrawal Requests (Tuesday Policy)</h3>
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
                        <input
                          placeholder="Reject reason…"
                          value={rejectReasonMap[w.id] || ""}
                          onChange={(e) => setRejectReasonMap({ ...rejectReasonMap, [w.id]: e.target.value })}
                          style={{ maxWidth: 140, margin: 0 }}
                        />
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
            <thead><tr><th>Mechanic</th><th>Demo Credit</th><th>Virtual Balance</th><th>Earned (85%)</th><th>Commission (15%)</th></tr></thead>
            <tbody>
              {wallets.map((w) => (
                <tr key={w.id}>
                  <td><b>{mechName(w.id)}</b></td>
                  <td><span className="badge ok">₹{Number(w.initialDemoCredit ?? 1000).toFixed(0)}</span></td>
                  <td>₹{Number(w.balance || 0).toFixed(0)}</td>
                  <td>₹{Number(w.totalEarned || 0).toFixed(0)}</td>
                  <td>₹{Number(w.totalCommission || 0).toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card table-wrap">
        <h3>Order Commission Breakdown ({settledOrders.length})</h3>
        {settledOrders.length === 0 ? <p className="muted">No settled orders yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Order ID</th><th>Customer</th><th>Mechanic</th><th>Total</th><th>Admin (15%)</th><th>Mechanic (85%)</th><th>Status</th></tr></thead>
            <tbody>
              {settledOrders.slice(0, 30).map((b) => (
                <tr key={b.id}>
                  <td><code>{b.id.slice(0, 8)}</code></td>
                  <td>{b.customerName}</td>
                  <td>{b.mechanicName}</td>
                  <td>₹{Number(b.quote || 0).toFixed(0)}</td>
                  <td>₹{Number(b.commission ?? Number(b.quote || 0) * 0.15).toFixed(0)}</td>
                  <td>₹{Number(b.mechanicEarning ?? Number(b.quote || 0) * 0.85).toFixed(0)}</td>
                  <td><span className="badge ok">{b.paymentStatus}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
