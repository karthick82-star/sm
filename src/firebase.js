import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";

const e = import.meta.env;
const REQUIRED_KEYS = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
];

export const missingFirebaseEnv = REQUIRED_KEYS.filter((k) => !e[k]);

let auth = null;
let db = null;
let storage = null;
let functions = null;

if (missingFirebaseEnv.length === 0) {
  const app = initializeApp({
    apiKey: e.VITE_FIREBASE_API_KEY,
    authDomain: e.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: e.VITE_FIREBASE_PROJECT_ID,
    storageBucket: e.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: e.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: e.VITE_FIREBASE_APP_ID,
  });

  // App Check (opt-in): proves requests come from this app. Needs a reCAPTCHA v3 site key.
  if (e.VITE_RECAPTCHA_SITE_KEY) {
    if (import.meta.env.DEV) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true; // prints a debug token in the console
    initializeAppCheck(app, { provider: new ReCaptchaV3Provider(e.VITE_RECAPTCHA_SITE_KEY), isTokenAutoRefreshEnabled: true });
  }

  auth = getAuth(app);
  db = getFirestore(app);
  storage = getStorage(app);
  functions = getFunctions(app, e.VITE_FUNCTIONS_REGION || "us-central1");
}

export { auth, db, storage, functions };
