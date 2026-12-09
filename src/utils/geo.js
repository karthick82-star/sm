export const SERVICE_CENTER = {
  lat: 10.8128,
  lng: 78.6865,
  name: "JK Palakarai, Tiruchirappalli, TN",
};
export const SERVICE_RADIUS_KM = 15;

export function distanceKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function isInsideServiceArea(loc) {
  return Boolean(loc?.lat && loc?.lng && distanceKm(SERVICE_CENTER, loc) <= SERVICE_RADIUS_KM);
}

// Public OSRM demo server (OpenStreetMap data). Fine for testing; self-host for production.
export async function getRoute(from, to) {
  const base = import.meta.env.VITE_OSRM_URL || "https://router.project-osrm.org";
  const url = `${base}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Route service unavailable");
  const data = await res.json();
  const r = data.routes?.[0];
  if (!r) throw new Error("No route found");
  return {
    path: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
    km: r.distance / 1000,
    mins: Math.round(r.duration / 60),
  };
}

export const STATUS_FLOW = ["pending", "accepted", "on_the_way", "arrived", "repairing", "completed"];
export const STATUS_LABEL = {
  pending: "Pending", accepted: "Accepted", on_the_way: "On The Way",
  arrived: "Arrived", repairing: "Repairing", completed: "Completed", rejected: "Rejected",
};
