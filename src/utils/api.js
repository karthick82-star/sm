export const API_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_FACE_API_URL ||
  "http://localhost:8001"
).replace(/\/$/, "");
