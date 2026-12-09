import { useEffect, useState } from "react";
import { addDoc, collection, onSnapshot, query, serverTimestamp, where } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";

export default function BookingChat({ booking }) {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    return onSnapshot(
      query(collection(db, "conversations"), where("bookingId", "==", booking.id)),
      (s) =>
        setMsgs(
          s.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0))
        ),
      (e) => setErr(e.message)
    );
  }, [open, booking.id]);

  const send = async (e) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    setErr("");
    try {
      await addDoc(collection(db, "conversations"), {
        bookingId: booking.id,
        customerId: booking.customerId,
        mechanicId: booking.mechanicId,
        senderId: profile.id,
        senderName: profile.name,
        text: clean,
        createdAt: serverTimestamp(),
      });
      setText("");
    } catch (x) {
      setErr(x.message);
    }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <button className="btn ghost" onClick={() => setOpen((o) => !o)}>
        {open ? "Hide Chat" : "Chat"}
      </button>
      {open && (
        <div className="facecard" style={{ marginTop: 8 }}>
          <div className="list" style={{ maxHeight: 150 }}>
            {msgs.length === 0 && <p className="muted">No messages yet.</p>}
            {msgs.map((m) => (
              <div key={m.id} className="note">
                <b>{m.senderId === profile.id ? "You" : m.senderName}:</b> {m.text}
              </div>
            ))}
          </div>
          <form className="actions" onSubmit={send}>
            <input
              placeholder="Type a message…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              style={{ flex: 1, margin: 0 }}
            />
            <button className="btn" type="submit">Send</button>
          </form>
          {err && <p className="error">{err}</p>}
        </div>
      )}
    </div>
  );
}
