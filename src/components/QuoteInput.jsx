import { useState } from "react";
import { apiPost } from "../utils/api";

export default function QuoteInput({ b }) {
  const [v, setV] = useState(b.quote || "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  if (!["arrived", "repairing", "completed"].includes(b.status) || b.paymentStatus === "paid") return null;

  const save = async () => {
    const n = Number(v);
    if (!(n > 0) || n > 100000) return setErr("Enter a valid amount (₹1–₹100,000)");
    setErr(""); setMsg(""); setBusy(true);
    try {
      await apiPost(`/api/bookings/${b.id}/quote`, { quote: n });
      setMsg("Quote saved ✓");
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div className="actions">
      <input
        type="number"
        min="1"
        placeholder="Service charge (₹)"
        value={v}
        onChange={(e) => setV(e.target.value)}
        style={{ maxWidth: 190 }}
      />
      <button className="btn ghost" disabled={busy} onClick={save}>
        {busy ? "Saving…" : b.quote ? "Update price" : "Set price"}
      </button>
      {msg && <span className="badge ok">{msg}</span>}
      {err && <span className="error">{err}</span>}
    </div>
  );
}
