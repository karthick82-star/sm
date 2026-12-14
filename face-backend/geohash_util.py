"""Minimal geohash encoder & bounding-box range builder for Firestore geospatial queries."""

from __future__ import annotations

import math

BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"
BITS = [16, 8, 4, 2, 1]


def encode_geohash(lat: float, lng: float, precision: int = 9) -> str:
    lat_range = [-90.0, 90.0]
    lng_range = [-180.0, 180.0]
    is_even = True
    bit = 0
    ch = 0
    out: list[str] = []

    while len(out) < precision:
        if is_even:
            mid = (lng_range[0] + lng_range[1]) / 2.0
            if lng >= mid:
                ch |= BITS[bit]
                lng_range[0] = mid
            else:
                lng_range[1] = mid
        else:
            mid = (lat_range[0] + lat_range[1]) / 2.0
            if lat >= mid:
                ch |= BITS[bit]
                lat_range[0] = mid
            else:
                lat_range[1] = mid
        is_even = not is_even
        if bit < 4:
            bit += 1
        else:
            out.append(BASE32[ch])
            bit = 0
            ch = 0
    return "".join(out)


def _grid_spec(radius_km: float) -> tuple[int, float, float]:
    # Returns (precision, cell_lat_km, cell_lng_km)
    if radius_km <= 6.0:
        return 5, 4.89, 4.89
    if radius_km <= 25.0:
        return 4, 19.5, 39.0
    return 3, 156.0, 156.0


def geohash_query_bounds(lat: float, lng: float, radius_km: float) -> list[tuple[str, str]]:
    """Return deduplicated [start, end] geohash prefix bounds covering the entire search circle."""
    precision, cell_lat_km, cell_lng_km = _grid_spec(radius_km)
    step_lat_deg = (cell_lat_km * 0.45) / 110.574
    cos_lat = max(0.05, abs(math.cos(math.radians(lat))))
    step_lng_deg = (cell_lng_km * 0.45) / (111.320 * cos_lat)
    lat_deg = radius_km / 110.574
    lng_deg = radius_km / (111.320 * cos_lat)

    n_lat = max(1, int(math.ceil(lat_deg / step_lat_deg)))
    n_lng = max(1, int(math.ceil(lng_deg / step_lng_deg)))

    seen: set[str] = set()
    for i in range(-n_lat, n_lat + 1):
        clat = max(-89.9, min(89.9, lat + i * step_lat_deg))
        for j in range(-n_lng, n_lng + 1):
            clng = ((lng + j * step_lng_deg + 180.0) % 360.0) - 180.0
            seen.add(encode_geohash(clat, clng, precision))
    return sorted((h, f"{h}~") for h in seen)
