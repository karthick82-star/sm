import { useState } from "react";
import { doc, setDoc, addDoc, collection, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";

export default function BookingExtras({ b, reviewed }) {
  const [open, setOpen] = useState(null); // "review" | "complaint"
  const [rating, setRating] = useState(5);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (fn, ok) => {
    setBusy(true); setMsg("");
    try { await fn(); setMsg(ok); setOpen(null); setText(""); } catch (e) { setMsg(e.message); }
    setBusy(false);
  };

  const review = () => send(() => setDoc(doc(db, "reviews", b.id), {
    bookingId: b.id, customerId: b.customerId, mechanicId: b.mechanicId,
    rating: Number(rating), comment: text.trim(), createdAt: serverTimestamp(),
  }), "Thanks for your review!");

  const complain = () => send(() => {
    if (text.trim().length < 10) throw new Error("Please describe the problem (10+ characters)");
    return addDoc(collection(db, "complaints"), {
      bookingId: b.id, customerId: b.customerId, customerName: b.customerName,
      mechanicId: b.mechanicId, mechanicName: b.mechanicName,
      text: text.trim(), status: "open", createdAt: serverTimestamp(),
    });
  }, "Complaint sent to admin.");

  return (
    <div>
      <div className="actions">
        {b.status === "completed" && !reviewed && <button className="btn ghost" onClick={() => setOpen("review")}>Rate mechanic</button>}
        {reviewed && <span className="badge ok">Reviewed</span>}
        {b.status !== "pending" && <button className="btn ghost" onClick={() => setOpen("complaint")}>Report a problem</button>}
      </div>
      {open && (
        <div className="facecard">
          {open === "review" && (
            <select value={rating} onChange={(e) => setRating(e.target.value)}>
              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{"★".repeat(n)} ({n})</option>)}
            </select>
          )}
          <input placeholder={open === "review" ? "Comment (optional)" : "What went wrong?"}
            value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />
          <div className="actions">
            <button className="btn" disabled={busy} onClick={open === "review" ? review : complain}>Submit</button>
            <button className="btn ghost" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}
