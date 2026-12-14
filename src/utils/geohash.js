const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
const BITS = [16, 8, 4, 2, 1];

export function encodeGeohash(lat, lng, precision = 9) {
  let latMin = -90, latMax = 90;
  let lngMin = -180, lngMax = 180;
  let isEven = true;
  let bit = 0;
  let ch = 0;
  let out = "";

  while (out.length < precision) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) { ch |= BITS[bit]; lngMin = mid; } else { lngMax = mid; }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) { ch |= BITS[bit]; latMin = mid; } else { latMax = mid; }
    }
    isEven = !isEven;
    if (bit < 4) bit++;
    else {
      out += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return out;
}

export function geohashQueryBounds(center, radiusKm = 15) {
  const lat = Number(center.lat);
  const lng = Number(center.lng);
  const [precision, cellLatKm, cellLngKm] =
    radiusKm <= 6 ? [5, 4.89, 4.89]
    : radiusKm <= 25 ? [4, 19.5, 39.0]
    : [3, 156.0, 156.0];

  const cosLat = Math.max(0.05, Math.abs(Math.cos((lat * Math.PI) / 180)));
  const stepLatDeg = (cellLatKm * 0.45) / 110.574;
  const stepLngDeg = (cellLngKm * 0.45) / (111.32 * cosLat);
  const latDeg = radiusKm / 110.574;
  const lngDeg = radiusKm / (111.32 * cosLat);

  const nLat = Math.max(1, Math.ceil(latDeg / stepLatDeg));
  const nLng = Math.max(1, Math.ceil(lngDeg / stepLngDeg));

  const prefixes = new Set();
  for (let i = -nLat; i <= nLat; i++) {
    const clat = Math.max(-89.9, Math.min(89.9, lat + i * stepLatDeg));
    for (let j = -nLng; j <= nLng; j++) {
      const clng = ((lng + j * stepLngDeg + 180) % 360) - 180;
      prefixes.add(encodeGeohash(clat, clng, precision));
    }
  }
  return Array.from(prefixes).sort().map((h) => [h, `${h}~`]);
}
