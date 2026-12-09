import { useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";

export default function QuoteInput({ b }) {
  const [v, setV] = useState(b.quote || "");
  const [err, setErr] = useState("");
  if (!["arrived", "repairing", "completed"].includes(b.status) || b.paymentStatus === "paid") return null;
  const save = async () => {
    const n = Number(v);
    if (!(n > 0) || n > 100000) return setErr("Enter a valid amount");
    setErr("");
    try { await updateDoc(doc(db, "bookings", b.id), { quote: n }); } catch (e) { setErr(e.message); }
  };
  return (
    <div className="actions">
      <input type="number" min="1" placeholder="Service charge (₹)" value={v}
        onChange={(e) => setV(e.target.value)} style={{ maxWidth: 190 }} />
      <button className="btn ghost" onClick={save}>{b.quote ? "Update price" : "Set price"}</button>
      {err && <span className="error">{err}</span>}
    </div>
  );
}
