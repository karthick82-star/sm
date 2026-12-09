import { useEffect, useState } from "react";
import { collection, query, where, onSnapshot, doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";

export default function NotificationBell() {
  const { profile } = useAuth();
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);

  useEffect(() => onSnapshot(
    query(collection(db, "notifications"), where("userId", "==", profile.id)),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).slice(0, 20)),
    () => {}), [profile.id]);

  const unread = items.filter((n) => !n.read);
  const toggle = () => {
    if (!open) unread.forEach((n) => updateDoc(doc(db, "notifications", n.id), { read: true }).catch(() => {}));
    setOpen(!open);
  };

  return (
    <div className="bell">
      <button className="btn ghost" onClick={toggle} aria-label="Notifications">🔔{unread.length > 0 && <b className="count">{unread.length}</b>}</button>
      {open && (
        <div className="drop card">
          {items.length === 0 && <p className="muted">No notifications yet.</p>}
          {items.map((n) => (
            <div key={n.id} className="note"><b>{n.title}</b><br /><small>{n.body}</small></div>
          ))}
        </div>
      )}
    </div>
  );
}
