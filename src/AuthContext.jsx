import { createContext, useContext, useEffect, useState } from "react";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  onAuthStateChanged, signOut,
} from "firebase/auth";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { auth, db } from "./firebase";
import { apiPost } from "./utils/api";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

const faceKey = (uid) => `sm_face_ok_${uid}`;

function clearFaceSession() {
  Object.keys(sessionStorage).forEach((k) => {
    if (k.startsWith("sm_face_ok_")) sessionStorage.removeItem(k);
  });
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);     // firebase user
  const [profile, setProfile] = useState(null); // users/{uid}
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(null);
  const [faceSessionVerified, setFaceSessionVerified] = useState(false);

  useEffect(() => onAuthStateChanged(
    auth,
    async (u) => {
      setUser(u);
      setAuthError(null);
      try {
        if (u) {
          setFaceSessionVerified(sessionStorage.getItem(faceKey(u.uid)) === "1");
          const snap = await getDoc(doc(db, "users", u.uid));
          const prof = snap.exists() ? { id: u.uid, ...snap.data() } : null;
          setProfile(prof);
          if (prof?.role === "mechanic") {
            apiPost("/api/wallet/ensure").catch(() => {});
          }
        } else {
          setProfile(null);
          setFaceSessionVerified(false);
        }
      } catch (err) {
        console.error("Failed to load user profile:", err);
        setProfile(null);
        setAuthError(err.message || "Failed to load user profile.");
      } finally {
        setLoading(false);
      }
    },
    (err) => {
      console.error("Auth state error:", err);
      setAuthError(err.message || "Authentication error.");
      setLoading(false);
    }
  ), []);

  const login = async (email, pw) => {
    clearFaceSession();
    setFaceSessionVerified(false);
    return signInWithEmailAndPassword(auth, email, pw);
  };
  const logout = async () => {
    clearFaceSession();
    setFaceSessionVerified(false);
    return signOut(auth);
  };
  const markFaceVerified = () => {
    if (user?.uid) sessionStorage.setItem(faceKey(user.uid), "1");
    setFaceSessionVerified(true);
  };
  const getIdToken = () => auth.currentUser?.getIdToken();
  const patchProfile = (p) => setProfile((x) => x && { ...x, ...p });

  const register = async ({ name, email, password, phone, role }) => {
    clearFaceSession();
    setFaceSessionVerified(false);
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;
    await setDoc(doc(db, "users", uid), { name, email, phone, role, createdAt: serverTimestamp() });
    if (role === "mechanic") {
      await setDoc(doc(db, "mechanics", uid), {
        mechanicId: uid,
        name,
        approved: false,
        profileComplete: false,
        available: false,
        isOnline: false,
        isAvailable: false,
        isVerified: false,
        faceVerified: false,
        faceEnrolled: false,
        currentBookingId: null,
        serviceArea: "Tiruchirappalli, TN",
        services: ["puncture", "battery", "engine", "repair", "towing"],
        serviceCategories: ["puncture", "battery", "engine", "repair", "towing"],
        location: null,
        createdAt: serverTimestamp(),
      });
      apiPost("/api/wallet/ensure").catch(() => {});
    }
    setProfile({ id: uid, name, email, phone, role });
  };

  return (
    <Ctx.Provider value={{
      user, profile, loading, authError,
      faceSessionVerified, markFaceVerified, getIdToken,
      login, logout, register, patchProfile,
    }}>
      {children}
    </Ctx.Provider>
  );
}
