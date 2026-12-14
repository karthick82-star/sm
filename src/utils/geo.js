export const TRICHY_CENTER = {
  lat: 10.7905,
  lng: 78.7047,
  name: "Tiruchirappalli (Trichy), TN",
};
export const SERVICE_CENTER = TRICHY_CENTER;
export const SERVICE_RADIUS_KM = 15;
export const SEARCH_RADII_KM = [5, 10, 15, 20];
export const LOCATION_TTL_MS = 120_000;

export const DEFAULT_ZONES = [
  {
    id: "trichy-jk-palakarai",
    name: SERVICE_CENTER.name,
    lat: SERVICE_CENTER.lat,
    lng: SERVICE_CENTER.lng,
    radiusKm: SERVICE_RADIUS_KM,
    baseFare: 150,
    perKmRate: 15,
    active: true,
  },
];

export const SERVICE_BASE_RATES = {
  puncture: 150,
  battery: 250,
  engine: 400,
  repair: 300,
  towing: 500,
};

export function distanceKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function findActiveZone(loc, zones = DEFAULT_ZONES) {
  if (!loc?.lat || !loc?.lng) return null;
  const list = zones && zones.length ? zones : DEFAULT_ZONES;
  let best = null;
  let bestDist = Infinity;
  for (const z of list) {
    if (z.active === false) continue;
    const rad = Number(z.radiusKm || SERVICE_RADIUS_KM);
    const d = distanceKm({ lat: Number(z.lat), lng: Number(z.lng) }, loc);
    if (d <= rad && d < bestDist) {
      best = z;
      bestDist = d;
    }
  }
  return best;
}

export function isInsideServiceArea(loc, zones = DEFAULT_ZONES) {
  return Boolean(findActiveZone(loc, zones));
}

export function estimateFare(service, km = 0, zone = null, priority = "normal") {
  const svcBase = SERVICE_BASE_RATES[(service || "").toLowerCase()] ?? 250;
  const zoneBase = Number(zone?.baseFare || svcBase);
  const baseCharge = Math.round(Math.max(svcBase, zoneBase));
  const perKmRate = Number(zone?.perKmRate ?? 15);
  const dist = Math.max(0, Number(km || 0));
  const distanceCharge = Math.round(dist * perKmRate);
  const priorityFee = priority === "emergency" ? 100 : 0;
  return {
    baseCharge,
    distanceKm: Number(dist.toFixed(1)),
    perKmRate,
    distanceCharge,
    priorityFee,
    estimatedFare: baseCharge + distanceCharge + priorityFee,
    disclaimer: "Estimated price only — final service price may depend on the actual repair.",
  };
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
  arrived: "Arrived", repairing: "Repairing", completed: "Completed", rejected: "Rejected", cancelled: "Cancelled",
};
