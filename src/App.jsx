import { lazy, Suspense } from "react";
import { Routes, Route, Navigate, Link } from "react-router-dom";
import { useAuth } from "./AuthContext";
import ProtectedRoute from "./components/ProtectedRoute";
import NotificationBell from "./components/NotificationBell";
import Avatar from "./components/Avatar";
import Login from "./pages/Login";
const CustomerDashboard = lazy(() => import("./pages/CustomerDashboard"));
const MechanicDashboard = lazy(() => import("./pages/MechanicDashboard"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const MechanicFaceAuth = lazy(() => import("./pages/MechanicFaceAuth"));

function Nav() {
  const { profile, logout } = useAuth();
  return (
    <header className="nav">
      <Link to="/" className="brand">🔧 Spot<span>Mechanic</span></Link>
      {profile && (
        <div className="nav-right">
          <NotificationBell />
          <Avatar />
          <span className="role">{profile.role}</span>
          <span className="hide-sm">{profile.name}</span>
          <button className="btn ghost" onClick={logout}>Logout</button>
        </div>
      )}
    </header>
  );
}

function Home() {
  const { profile, loading, authError, logout, faceSessionVerified } = useAuth();
  if (loading) return <div className="center">Loading…</div>;
  if (authError) {
    return (
      <div className="center">
        <div className="card" style={{ maxWidth: 480, margin: "0 auto" }}>
          <h3>Connection / Firebase Error</h3>
          <p className="error">{authError}</p>
          <button className="btn ghost" onClick={logout}>Sign out & retry</button>
        </div>
      </div>
    );
  }
  if (!profile) return <Navigate to="/login" replace />;
  if (profile.role === "mechanic" && !faceSessionVerified) return <Navigate to="/mechanic-face-auth" replace />;
  return <Navigate to={`/${profile.role}`} replace />;
}

export default function App() {
  return (
    <>
      <Nav />
      <main className="container">
        <Suspense fallback={<div className="center">Loading…</div>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/mechanic-face-auth" element={<MechanicFaceAuth />} />
          <Route path="/customer" element={<ProtectedRoute role="customer"><CustomerDashboard /></ProtectedRoute>} />
          <Route path="/mechanic" element={<ProtectedRoute role="mechanic"><MechanicDashboard /></ProtectedRoute>} />
          <Route path="/admin" element={<ProtectedRoute role="admin"><AdminDashboard /></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </main>
    </>
  );
}
