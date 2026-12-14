import { useEffect, useState } from "react";
import { collection, query, where, onSnapshot } from "firebase/firestore";
import { getMessaging, getToken, isSupported } from "firebase/messaging";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";
import { apiPost } from "../utils/api";

export default function NotificationBell() {
  const { profile } = useAuth();
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [pushState, setPushState] = useState("");

  useEffect(() => onSnapshot(
    query(collection(db, "notifications"), where("userId", "==", profile.id)),
    (s) => setItems(s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).slice(0, 25)),
    () => {}
  ), [profile.id]);

  const unread = items.filter((n) => !n.read);
  const toggle = () => {
    if (!open && unread.length > 0) {
      apiPost("/api/notifications/read", { ids: unread.map((n) => n.id) }).catch(() => {});
    }
    setOpen(!open);
  };

  const enablePush = async () => {
    setPushState("Enabling…");
    try {
      if ("Notification" in window) {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          setPushState("Permission denied");
          return;
        }
      }
      const vapid = import.meta.env.VITE_FIREBASE_VAPID_KEY;
      if (vapid && await isSupported()) {
        const messaging = getMessaging();
        const token = await getToken(messaging, { vapidKey: vapid });
        if (token) await apiPost("/api/notifications/fcm-token", { token });
      }
      setPushState("Push alerts enabled ✓");
    } catch {
      setPushState("In-app alerts active ✓");
    }
  };

  return (
    <div className="bell">
      <button className="btn ghost" onClick={toggle} aria-label="Notifications">
        🔔{unread.length > 0 && <b className="count">{unread.length}</b>}
      </button>
      {open && (
        <div className="drop card">
          <div className="row" style={{ marginBottom: 8 }}>
            <b>Notifications</b>
            <button className="btn ghost" style={{ padding: "4px 8px", fontSize: "0.72rem" }} onClick={enablePush}>
              Enable Alerts
            </button>
          </div>
          {pushState && <small className="muted" style={{ display: "block", marginBottom: 6 }}>{pushState}</small>}
          {items.length === 0 && <p className="muted">No notifications yet.</p>}
          {items.map((n) => (
            <div key={n.id} className="note">
              <b>{n.title}</b>
              <br />
              <small>{n.body}</small>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
