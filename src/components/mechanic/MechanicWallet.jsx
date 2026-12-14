import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../../firebase";
import { apiPost } from "../../utils/api";
import { fmtDate } from "../admin/adminUtils";

function nextTuesdayLabel() {
  const d = new Date();
  const diff = (2 - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + diff);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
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
    apiPost("/api/wallet/ensure").catch(() => {});
    const u1 = onSnapshot(doc(db, "wallets", mechanicId), (s) => setWallet(s.exists() ? s.data() : null), () => {});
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

  const isTuesday = new Date().getDay() === 2;
  const virtualBalance = Number(wallet?.balance || 0);
  const hasSavedBank = Boolean(wallet?.maskedAccount);
  const canWithdraw = isTuesday && virtualBalance > 200 && hasSavedBank;

  const saveBank = async (e) => {
    e?.preventDefault();
    setErr(""); setMsg("");
    if (form.accountNumber !== form.confirmAccount) return setErr("Bank account numbers do not match.");
    setBusy(true);
    try {
      const r = await apiPost("/api/wallet/bank-details", {
        accountHolder: form.accountHolder,
        accountNumber: form.accountNumber,
        bankName: form.bankName,
        ifsc: form.ifsc.toUpperCase(),
      });
      setMsg(`Demo bank details saved (${r.maskedAccount}).`);
      setEditingBank(false);
      setForm((f) => ({ ...f, accountHolder: "", accountNumber: "", confirmAccount: "", ifsc: "", bankName: "" }));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  const submitWithdrawal = async (e) => {
    e.preventDefault();
    setErr(""); setMsg("");
    const amt = Number(form.amount);
    if (!hasSavedBank) return setErr("Save your demo bank details before requesting a withdrawal.");
    if (virtualBalance <= 200) return setErr("Balance must be greater than ₹200 to withdraw.");
    if (amt < 200) return setErr("Minimum demo withdrawal amount is ₹200.");
    if (amt > virtualBalance) return setErr("Insufficient demo wallet balance.");
    setBusy(true);
    try {
      await apiPost("/api/wallet/withdraw", { amount: amt });
      setMsg("Demo withdrawal request submitted (Pending admin approval — no real bank transfer).");
      setForm((f) => ({ ...f, amount: "" }));
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  return (
    <div className="stack">
      <div className="demo-banner">
        <b>DEMO MONEY MODE:</b> Every new mechanic automatically receives a <b>₹1,000 virtual demo wallet balance</b> once.
        Virtual credits, earnings, and Tuesday withdrawals are simulated ledger records — no real money or bank transfers occur.
      </div>

      <div className="stats">
        <div className="card stat"><small>Demo Wallet Balance</small><h2>₹{virtualBalance.toFixed(0)}</h2><small className="muted">Virtual demo funds</small></div>
        <div className="card stat"><small>Initial Demo Credit</small><h2>₹{Number(wallet?.initialDemoCredit ?? 1000).toFixed(0)}</h2><small className="muted">Non-real credit</small></div>
        <div className="card stat"><small>Booking Earnings (85%)</small><h2>₹{Number(wallet?.totalEarned || 0).toFixed(0)}</h2></div>
        <div className="card stat"><small>Commission Deductions (15%)</small><h2>₹{Number(wallet?.totalCommission || 0).toFixed(0)}</h2></div>
      </div>

      {err && <p className="error">{err}</p>}
      {msg && <p className="badge ok">{msg}</p>}

      <div className="grid2">
        <div className="card">
          <div className="row">
            <h3>Tuesday-Only Demo Withdrawal</h3>
            <span className={`badge ${isTuesday ? "ok" : "warn"}`}>
              {isTuesday ? "Open Today (Tuesday)" : `Next: ${nextTuesdayLabel()}`}
            </span>
          </div>
          <p className="muted">
            {!isTuesday
              ? "Withdrawals are available only on Tuesdays."
              : virtualBalance <= 200
                ? "Balance must be greater than ₹200 to request a demo withdrawal."
                : !hasSavedBank
                  ? "Save your demo bank details below before requesting a withdrawal."
                  : `Available demo balance: ₹${virtualBalance.toFixed(0)} (simulated — no real bank transfer)`}
          </p>
          <form onSubmit={submitWithdrawal}>
            <input
              type="number"
              min="200"
              max={virtualBalance}
              placeholder="Demo Withdrawal Amount (₹ min 200)"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              disabled={!canWithdraw || busy}
              required
            />
            <button className="btn" type="submit" disabled={!canWithdraw || busy}>
              {!isTuesday ? "Withdrawals Open Tuesdays Only" : !hasSavedBank ? "Save Bank Details First" : "Request Demo Withdrawal"}
            </button>
          </form>

          <hr style={{ margin: "16px 0", borderColor: "var(--line)" }} />
          <div className="row">
            <h4>Demo Bank Account Details</h4>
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
              <input placeholder="Bank Account Number (Demo)" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} required />
              <input placeholder="Confirm Bank Account Number" value={form.confirmAccount} onChange={(e) => setForm({ ...form, confirmAccount: e.target.value })} required />
              <input placeholder="IFSC Code (e.g. SBIN0001234)" value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase() })} required />
              <input placeholder="Bank Name" value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} required />
              <button className="btn ghost" type="submit" disabled={busy}>Save Demo Bank Details</button>
            </form>
          )}
        </div>

        <div className="card">
          <h3>Demo Withdrawal History ({withdrawals.length})</h3>
          {withdrawals.length === 0 ? <p className="muted">No demo withdrawal requests yet.</p> : (
            withdrawals.map((w) => (
              <div key={w.id} className="row booking">
                <span>
                  <b>₹{w.amount}</b> (DEMO) · {w.bankName} ({w.maskedAccount || "****"})
                  <div className="muted">{fmtDate(w.createdAt)} {w.rejectReason ? `· ${w.rejectReason}` : ""}</div>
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
        <h3>Demo Wallet Ledger ({txns.length})</h3>
        {txns.length === 0 ? <p className="muted">No wallet transactions yet.</p> : (
          <table className="adm-table">
            <thead><tr><th>Txn ID</th><th>Entry / Type</th><th>Order</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              {txns.slice(0, 30).map((t) => (
                <tr key={t.id}>
                  <td><code>{t.id.slice(0, 10)}</code></td>
                  <td>{t.note || t.type}</td>
                  <td>{t.bookingId ? <code>{t.bookingId.slice(0, 8)}</code> : "—"}</td>
                  <td><b>{t.type === "commission" || t.type === "withdrawal_hold" ? "−" : "+"}₹{t.amount}</b></td>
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
