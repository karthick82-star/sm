import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { auth, db } from "../../firebase";
import { fmtDate } from "../admin/adminUtils";

const API_URL = (import.meta.env.VITE_FACE_API_URL || "http://localhost:8001").replace(/\/$/, "");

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
      rz.on("payment.failed", (r) => { setErr(r.error?.description || "Payment failed"); setBusy(false); });
      rz.open();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  const isTuesday = new Date().getDay() === 2;
  const withdrawable = Number(wallet?.balance || 0);

  const submitWithdrawal = async (e) => {
    e.preventDefault();
    setErr(""); setMsg("");
    const amt = Number(form.amount);
    if (amt < 200) return setErr("Minimum withdrawal amount is ₹200.");
    if (amt > withdrawable) return setErr("Insufficient withdrawable balance.");
    if (form.accountNumber !== form.confirmAccount) return setErr("Bank account numbers do not match.");
    setBusy(true);
    try {
      await postApi("/api/wallet/withdraw", {
        amount: amt,
        accountHolder: form.accountHolder,
        accountNumber: form.accountNumber,
        bankName: form.bankName,
        ifsc: form.ifsc.toUpperCase(),
      });
      setMsg("Withdrawal request submitted (Pending admin approval).");
      setForm({ amount: "", accountHolder: "", accountNumber: "", confirmAccount: "", ifsc: "", bankName: "" });
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  return (
    <div className="stack">
      {!wallet?.registrationPaid && (
        <div className="card">
          <div className="row">
            <div>
              <h3>Initial ₹500 Platform Wallet Deposit Required</h3>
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
          <p className="muted">Minimum withdrawal: ₹200. Available only on Tuesdays.</p>
          <form onSubmit={submitWithdrawal}>
            <input type="number" min="200" placeholder="Amount (₹ min 200)" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
            <input placeholder="Account Holder Name" value={form.accountHolder} onChange={(e) => setForm({ ...form, accountHolder: e.target.value })} required />
            <input placeholder="Bank Account Number" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} required />
            <input placeholder="Confirm Bank Account Number" value={form.confirmAccount} onChange={(e) => setForm({ ...form, confirmAccount: e.target.value })} required />
            <input placeholder="IFSC Code (e.g. SBIN0001234)" value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase() })} required />
            <input placeholder="Bank Name" value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} required />
            <button className="btn" type="submit" disabled={!isTuesday || busy || withdrawable < 200}>
              {isTuesday ? "Request Withdrawal" : "Withdrawals Open Tuesdays Only"}
            </button>
          </form>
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

      <div className="card">
        <h3>Wallet Transactions ({txns.length})</h3>
        {txns.length === 0 ? <p className="muted">No wallet transactions yet.</p> : (
          txns.slice(0, 15).map((t) => (
            <div key={t.id} className="row booking">
              <span><b>{t.note || t.type}</b> <small className="muted">· {fmtDate(t.createdAt)}</small></span>
              <b>₹{t.amount}</b>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
