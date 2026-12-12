import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { auth, db } from "../../firebase";
import { API_URL } from "../../utils/api";
import { fmtDate } from "../admin/adminUtils";

function nextTuesdayLabel() {
  const d = new Date();
  const diff = (2 - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + diff);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

function loadRazorpay() {
  return new Promise((res, rej) => {
    if (window.Razorpay) return res();
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = res;
    s.onerror = () => rej(new Error("Could not load Razorpay checkout"));
    document.body.appendChild(s);
  });
}

async function postApi(path, body = {}) {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

export default function MechanicWallet({ mechanicId }) {
  const [wallet, setWallet] = useState(null);
  const [txns, setTxns] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [form, setForm] = useState({
    amount: "",
    accountHolder: "",
    accountNumber: "",
    confirmAccount: "",
    ifsc: "",
    bankName: "",
  });
  const [editingBank, setEditingBank] = useState(false);

  useEffect(() => {
    const u1 = onSnapshot(doc(db, "wallets", mechanicId), (s) => setWallet(s.exists() ? s.data() : { registrationPaid: false }), () => {});
    const u2 = onSnapshot(
      query(collection(db, "walletTransactions"), where("mechanicId", "==", mechanicId)),
      (s) => setTxns(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      () => {}
    );
    const u3 = onSnapshot(
      query(collection(db, "withdrawals"), where("mechanicId", "==", mechanicId)),
      (s) => setWithdrawals(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))),
      () => {}
    );
    return () => { u1(); u2(); u3(); };
  }, [mechanicId]);

  const payDeposit = async () => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      await loadRazorpay();
      const o = await postApi("/api/payment/registration/create-order");
      const rz = new window.Razorpay({
        key: o.keyId,
        amount: o.amount,
        currency: "INR",
        order_id: o.orderId,
        name: "Spot Mechanic",
        description: "Initial ₹500 Mechanic Wallet Deposit (Test)",
        theme: { color: "#ff7a00" },
        handler: async (r) => {
          try {
            await postApi("/api/payment/registration/verify", r);
            setMsg("₹500 registration deposit verified!");
          } catch (e) { setErr(e.message); }
          setBusy(false);
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rz.on("payment.failed", async (r) => {
        const reason = r.error?.description || "Payment failed";
        try {
          await postApi("/api/payment/registration/failed", { orderId: o.orderId, reason });
        } catch {}
        setErr(reason);
        setBusy(false);
      });
      rz.open();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  const isTuesday = new Date().getDay() === 2;
  const withdrawable = Number(wallet?.balance || 0);
  const hasSavedBank = Boolean(wallet?.maskedAccount);
  const canWithdraw = isTuesday && withdrawable > 200 && hasSavedBank;
  const depositStatus = wallet?.registrationPaid
    ? "Successful"
    : wallet?.registrationStatus === "failed"
      ? "Failed"
      : wallet?.registrationStatus === "pending"
        ? "Pending"
        : "Not Paid";

  const saveBank = async (e) => {
    e?.preventDefault();
    setErr(""); setMsg("");
    if (form.accountNumber !== form.confirmAccount) return setErr("Bank account numbers do not match.");
    setBusy(true);
    try {
      const r = await postApi("/api/wallet/bank-details", {
        accountHolder: form.accountHolder,
        accountNumber: form.accountNumber,
        bankName: form.bankName,
        ifsc: form.ifsc.toUpperCase(),
      });
      setMsg(`Bank details saved (${r.maskedAccount}).`);
      setEditingBank(false);
      setForm((f) => ({ ...f, accountHolder: "", accountNumber: "", confirmAccount: "", ifsc: "", bankName: "" }));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  const submitWithdrawal = async (e) => {
    e.preventDefault();
    setErr(""); setMsg("");
    const amt = Number(form.amount);
    if (!hasSavedBank) return setErr("Save your bank account details before requesting a withdrawal.");
    if (withdrawable <= 200) return setErr("Balance must be greater than ₹200 to withdraw.");
    if (amt < 200) return setErr("Minimum withdrawal amount is ₹200.");
    if (amt > withdrawable) return setErr("Insufficient withdrawable balance.");
    setBusy(true);
    try {
      await postApi("/api/wallet/withdraw", { amount: amt });
      setMsg("Withdrawal request submitted (Pending admin approval).");
      setForm((f) => ({ ...f, amount: "" }));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  return (
    <div className="stack">
      {!wallet?.registrationPaid && (
        <div className="card">
          <div className="row">
            <div>
              <h3>
                Initial ₹500 Platform Wallet Deposit Required{" "}
                <span className={`badge ${depositStatus === "Failed" ? "bad" : "warn"}`}>{depositStatus}</span>
              </h3>
              <p className="muted">Complete the one-time ₹500 test payment to activate your wallet and accept orders.</p>
            </div>
            <button className="btn" onClick={payDeposit} disabled={busy}>
              {busy ? "Processing…" : "Pay ₹500 (Test Mode)"}
            </button>
          </div>
        </div>
      )}

      <div className="stats">
        <div className="card stat"><small>Withdrawable Balance</small><h2>₹{withdrawable.toFixed(0)}</h2></div>
        <div className="card stat"><small>Promo Credit (Non-Withdrawable)</small><h2>₹{Number(wallet?.promoBalance || 0).toFixed(0)}</h2></div>
        <div className="card stat"><small>Total Earnings (85%)</small><h2>₹{Number(wallet?.totalEarned || 0).toFixed(0)}</h2></div>
        <div className="card stat"><small>Platform Commission (15%)</small><h2>₹{Number(wallet?.totalCommission || 0).toFixed(0)}</h2></div>
      </div>

      {err && <p className="error">{err}</p>}
      {msg && <p className="badge ok">{msg}</p>}

      <div className="grid2">
        <div className="card">
          <div className="row">
            <h3>Tuesday-Only Withdrawal</h3>
            <span className={`badge ${isTuesday ? "ok" : "warn"}`}>
              {isTuesday ? "Open Today (Tuesday)" : `Next: ${nextTuesdayLabel()}`}
            </span>
          </div>
          <p className="muted">
            {!isTuesday
              ? "Withdrawals are available only on Tuesdays."
              : withdrawable <= 200
                ? "Balance must be greater than ₹200 to request a withdrawal."
                : !hasSavedBank
                  ? "Save your bank account details below before requesting a withdrawal."
                  : `Available to withdraw: ₹${withdrawable.toFixed(0)}`}
          </p>
          <form onSubmit={submitWithdrawal}>
            <input
              type="number"
              min="200"
              max={withdrawable}
              placeholder="Amount (₹ min 200)"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              disabled={!canWithdraw || busy}
              required
            />
            <button className="btn" type="submit" disabled={!canWithdraw || busy}>
              {!isTuesday ? "Withdrawals Open Tuesdays Only" : !hasSavedBank ? "Save Bank Details First" : "Request Withdrawal"}
            </button>
          </form>

          <hr style={{ margin: "16px 0", borderColor: "var(--border)" }} />
          <div className="row">
            <h4>Bank Account Details</h4>
            {hasSavedBank && (
              <button className="btn ghost" type="button" onClick={() => setEditingBank((v) => !v)}>
                {editingBank ? "Cancel" : "Update Bank"}
              </button>
            )}
          </div>
          {hasSavedBank && !editingBank ? (
            <p className="muted">
              <b>{wallet.accountHolder}</b> · {wallet.bankName} ({wallet.maskedAccount}) · IFSC: <code>{wallet.ifsc}</code>
            </p>
          ) : (
            <form onSubmit={saveBank}>
              <input placeholder="Account Holder Name" value={form.accountHolder} onChange={(e) => setForm({ ...form, accountHolder: e.target.value })} required />
              <input placeholder="Bank Account Number" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} required />
              <input placeholder="Confirm Bank Account Number" value={form.confirmAccount} onChange={(e) => setForm({ ...form, confirmAccount: e.target.value })} required />
              <input placeholder="IFSC Code (e.g. SBIN0001234)" value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase() })} required />
              <input placeholder="Bank Name" value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} required />
              <button className="btn ghost" type="submit" disabled={busy}>Save Bank Details</button>
            </form>
          )}
        </div>

        <div className="card">
          <h3>Withdrawal History ({withdrawals.length})</h3>
          {withdrawals.length === 0 ? <p className="muted">No withdrawal requests yet.</p> : (
            withdrawals.map((w) => (
              <div key={w.id} className="row booking">
                <span>
                  <b>₹{w.amount}</b> · {w.bankName} ({w.maskedAccount || "****"})
                  <div className="muted">{fmtDate(w.createdAt)}</div>
                </span>
                <span className={`badge ${w.status === "paid" || w.status === "approved" ? "ok" : w.status === "rejected" ? "bad" : "warn"}`}>
                  {w.status}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="card table-wrap">
        <h3>Wallet Transactions ({txns.length})</h3>
        {txns.length === 0 ? <p className="muted">No wallet transactions yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Txn ID</th><th>Type</th><th>Order</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              {txns.slice(0, 25).map((t) => (
                <tr key={t.id}>
                  <td><code>{t.id.slice(0, 10)}</code></td>
                  <td>{t.note || t.type}</td>
                  <td>{t.bookingId ? <code>{t.bookingId.slice(0, 8)}</code> : "—"}</td>
                  <td><b>₹{t.amount}</b></td>
                  <td>
                    <span className={`badge ${t.status === "failed" || t.status === "rejected" ? "bad" : t.status === "pending" ? "warn" : "ok"}`}>
                      {t.status || "completed"}
                    </span>
                  </td>
                  <td>{fmtDate(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
