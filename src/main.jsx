import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "leaflet/dist/leaflet.css";
import "./styles.css";
import App from "./App.jsx";
import { AuthProvider } from "./AuthContext.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import { missingFirebaseEnv } from "./firebase.js";

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

function ConfigMissing() {
  return (
    <main className="container auth-wrap">
      <div className="card" style={{ maxWidth: 520 }}>
        <h2>Firebase configuration missing</h2>
        <p className="muted">
          Add your Firebase web-app keys to <code>.env</code> in the <code>spot-mechanic</code> folder and restart the dev server.
        </p>
        <p className="error">Missing: {missingFirebaseEnv.join(", ")}</p>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")).render(
  missingFirebaseEnv.length > 0 ? (
    <ConfigMissing />
  ) : (
    <BrowserRouter>
      <ErrorBoundary>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ErrorBoundary>
    </BrowserRouter>
  )
);
