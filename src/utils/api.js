import { auth } from "../firebase";

export const API_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_FACE_API_URL ||
  "http://localhost:8001"
).replace(/\/$/, "");

async function request(path, options = {}) {
  const token = await auth?.currentUser?.getIdToken();
  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, { ...options, headers });
  } catch {
    throw new Error(`Network error: unable to reach backend at ${API_URL}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

export const apiGet = (path) => request(path, { method: "GET" });
export const apiPost = (path, body = {}) => request(path, { method: "POST", body: JSON.stringify(body) });
export const apiDelete = (path) => request(path, { method: "DELETE" });
