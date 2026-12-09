import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../AuthContext";

export default function ProtectedRoute({ role, children }) {
  const { profile, loading, faceSessionVerified } = useAuth();
  const [mech, setMech] = useState(undefined);

  useEffect(() => {
    if (profile?.role !== "mechanic") {
      setMech(null);
      return;
    }
    return onSnapshot(
      doc(db, "mechanics", profile.id),
      (s) => setMech(s.exists() ? s.data() : null),
      () => setMech(null)
    );
  }, [profile?.id, profile?.role]);

  if (loading) return <div className="center">Loading…</div>;
  if (!profile) return <Navigate to="/login" replace />;
  if (profile.blocked) return <div className="center">Your account has been blocked. Please contact support.</div>;
  if (role && profile.role !== role) return <Navigate to={`/${profile.role}`} replace />;

  if (profile.role === "mechanic") {
    if (mech === undefined) return <div className="center">Verifying mechanic access…</div>;
    const fresh = (mech?.faceVerifiedAt?.toMillis?.() ?? 0) > Date.now() - 12 * 3600 * 1000;
    const verified = Boolean(mech?.faceVerified || (mech?.faceEnrolled && fresh));
    if (!faceSessionVerified || !mech?.approved || !verified) {
      return <Navigate to="/mechanic-face-auth" replace />;
    }
  }
  return children;
}
