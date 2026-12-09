import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../AuthContext";

const friendly = (e) => ({
  "auth/invalid-credential": "Wrong email or password.",
  "auth/email-already-in-use": "This email is already registered.",
  "auth/weak-password": "Password must be at least 6 characters.",
}[e.code] || e.message);

export default function Login() {
  const { login, register } = useAuth();
  const nav = useNavigate();
  const [mode, setMode] = useState("login");
  const [f, setF] = useState({ name: "", email: "", password: "", phone: "", role: "customer" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      if (mode === "login") await login(f.email, f.password);
      else await register(f);
      nav("/");
    } catch (x) { setErr(friendly(x)); }
    setBusy(false);
  };

  return (
    <div className="auth-wrap">
      <form className="card auth" onSubmit={submit}>
        <h2>{mode === "login" ? "Welcome back" : "Create account"}</h2>
        {mode === "register" && (
          <>
            <input placeholder="Full name" value={f.name} onChange={set("name")} required />
            <input placeholder="Phone" value={f.phone} onChange={set("phone")} required />
            <select value={f.role} onChange={set("role")}>
              <option value="customer">I need a mechanic (Customer)</option>
              <option value="mechanic">I am a mechanic</option>
            </select>
          </>
        )}
        <input type="email" placeholder="Email" value={f.email} onChange={set("email")} required />
        <input type="password" placeholder="Password" value={f.password} onChange={set("password")} required />
        {err && <p className="error">{err}</p>}
        <button className="btn" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Login" : "Register"}</button>
        <p className="muted">
          {mode === "login" ? "New here? " : "Already registered? "}
          <a href="#" onClick={(e) => { e.preventDefault(); setMode(mode === "login" ? "register" : "login"); }}>
            {mode === "login" ? "Create account" : "Login"}
          </a>
        </p>
      </form>
    </div>
  );
}
