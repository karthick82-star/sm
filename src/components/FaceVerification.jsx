import { useEffect, useState } from "react";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, deleteField } from "firebase/firestore";
import { db } from "../firebase";
import FaceCapture from "./FaceCapture";

const THRESHOLD = 0.5;
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;

function euclidean(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export default function FaceVerification({ m, fresh, collectionName = "mechanics" }) {
  const isMech = collectionName === "mechanics";
  const [mode, setMode] = useState(null); // "enroll" | "verify"
  const [dismissedAuto, setDismissedAuto] = useState(false);
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [fails, setFails] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);

  // Automatically start face recognition for enrolled mechanics who aren't verified yet
  useEffect(() => {
    if (m.faceEnrolled && !m.faceVerified && !fresh && !mode && !dismissedAuto && Date.now() >= lockedUntil) {
      setMode("verify");
    }
  }, [m.faceEnrolled, m.faceVerified, fresh, mode, dismissedAuto, lockedUntil]);

  const run = async (fn) => {
    setBusy(true); setMsg("");
    try { await fn(); } catch (e) { setMsg(e.message); }
    setBusy(false);
  };

  const onEnroll = (descriptor) => {
    setMode(null);
    run(async () => {
      await setDoc(doc(db, "faceTemplates", m.id), { descriptor, updatedAt: serverTimestamp() });
      await updateDoc(doc(db, collectionName, m.id), {
        faceEnrolled: true,
        faceConsentAt: serverTimestamp(),
        faceVerifiedAt: serverTimestamp(),
      });
      setMsg(isMech ? "Face enrolled & verified ✓ – you can go available." : "Face enrolled & verified ✓");
    });
  };

  const onVerify = (descriptor) => {
    setMode(null);
    if (Date.now() < lockedUntil) {
      setMsg("Too many failed attempts. Try again in a few minutes.");
      return;
    }
    run(async () => {
      const snap = await getDoc(doc(db, "faceTemplates", m.id));
      if (!snap.exists()) {
        setMsg("No face template found. Please enroll first.");
        return;
      }
      const saved = snap.data().descriptor;
      const dist = Array.isArray(saved) && saved.length === descriptor.length ? euclidean(saved, descriptor) : 999;
      if (dist <= THRESHOLD) {
        setFails(0);
        await updateDoc(doc(db, collectionName, m.id), { faceVerifiedAt: serverTimestamp() });
        setMsg(isMech ? "Verified ✓ – you can go available." : "Verified ✓");
      } else {
        const nextFails = fails + 1;
        setFails(nextFails);
        if (nextFails >= MAX_ATTEMPTS) {
          setLockedUntil(Date.now() + LOCK_MS);
          setFails(0);
          setMsg("Face did not match. Locked for 15 minutes.");
        } else {
          setMsg(`Face did not match. ${MAX_ATTEMPTS - nextFails} attempt(s) left.`);
        }
      }
    });
  };

  const del = () => {
    if (!window.confirm(isMech
      ? "Delete your face data? You will go offline and need to re-enroll."
      : "Delete your face data? You will need to re-enroll to access the dashboard.")) return;
    run(async () => {
      await deleteDoc(doc(db, "faceTemplates", m.id));
      await updateDoc(doc(db, collectionName, m.id), {
        faceEnrolled: false,
        ...(isMech ? { available: false } : {}),
        faceVerifiedAt: deleteField(),
        faceConsentAt: deleteField(),
      });
      setMsg("Face data deleted.");
    });
  };

  const requestManual = () => run(() => updateDoc(doc(db, "mechanics", m.id), { manualReviewRequested: true }));

  const label = m.faceVerified ? ["Verified by admin", "ok"]
    : fresh ? ["Face verified", "ok"]
    : m.faceEnrolled ? ["Verification needed", "warn"] : ["Not enrolled", "warn"];

  return (
    <div className="facecard">
      <div className="row"><b>Identity verification</b><span className={`badge ${label[1]}`}>{label[0]}</span></div>

      {mode ? (
        <FaceCapture
          samples={mode === "enroll" ? 3 : 2}
          autoStart
          onCapture={mode === "enroll" ? onEnroll : onVerify}
          onCancel={() => { setMode(null); setDismissedAuto(true); }}
        />
      ) : !m.faceEnrolled ? (
        <>
          <label className="consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>I consent to Spot Mechanic scanning my face to create a numeric face template used only to verify
              my identity. No photo is stored, and I can delete the template any time.</span>
          </label>
          <button className="btn" disabled={!consent || busy} onClick={() => setMode("enroll")}>Enroll my face</button>
        </>
      ) : (
        <div className="actions">
          {!fresh && <button className="btn" disabled={busy} onClick={() => setMode("verify")}>Verify now</button>}
          <button className="btn ghost" disabled={busy} onClick={del}>Delete face data</button>
        </div>
      )}

      {isMech && !m.faceVerified && (m.manualReviewRequested
        ? <p className="muted">Manual verification requested – waiting for admin.</p>
        : <button className="btn ghost" style={{ marginTop: 8 }} disabled={busy} onClick={requestManual}>
            Camera not working? Request manual verification
          </button>)}
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}
