"""Server-side booking lifecycle, live GPS tracking, fare estimation, service zones, photos, and SOS."""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Any

from firebase_admin import firestore as fb_firestore

from commerce import (
    ACTIVE_STATUSES,
    CommerceError,
    _money,
    issue_booking_otp,
    notify_admins,
    notify_user,
    require_role,
)
from geohash_util import encode_geohash, geohash_query_bounds
from weather_rewards import (
    end_online_session,
    get_weather_for_location,
    start_online_session,
    sync_online_session_rewards,
)

LOCATION_TTL_SECONDS = 120

DEFAULT_ZONES = [
    {
        "id": "trichy-jk-palakarai",
        "name": "Tiruchirappalli (Trichy), TN",
        "lat": 10.7905,
        "lng": 78.7047,
        "radiusKm": 15.0,
        "baseFare": 150.0,
        "perKmRate": 15.0,
        "active": True,
    }
]

SERVICE_BASE_RATES = {
    "puncture": 150.0,
    "battery": 250.0,
    "engine": 400.0,
    "repair": 300.0,
    "towing": 500.0,
}

STATUS_TRANSITIONS = {
    ("pending", "accepted"),
    ("pending", "rejected"),
    ("accepted", "on_the_way"),
    ("on_the_way", "arrived"),
    ("arrived", "repairing"),
}

STATUS_TITLES = {
    "accepted": ("Booking Accepted", "accepted your request. Share your OTP on arrival."),
    "on_the_way": ("Mechanic On The Way", "started travelling to your fixed service pin."),
    "arrived": ("Mechanic Arrived", "has arrived at your location. Share your 6-digit OTP."),
    "repairing": ("Repair In Progress", "started repairing your vehicle."),
    "rejected": ("Booking Rejected", "could not take this request."),
    "cancelled": ("Booking Cancelled", "cancelled the booking request."),
}


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, max(0.0, h))))


def _validate_coords(loc: dict | None) -> tuple[float, float]:
    if not isinstance(loc, dict):
        raise CommerceError(400, "Valid latitude and longitude are required.")
    try:
        lat = float(loc.get("lat"))
        lng = float(loc.get("lng"))
    except (TypeError, ValueError) as exc:
        raise CommerceError(400, "Invalid GPS coordinates.") from exc
    if not (-90 <= lat <= 90 and -180 <= lng <= 180) or (lat == 0 and lng == 0):
        raise CommerceError(400, "Coordinates out of valid range.")
    return lat, lng


def _validate_photos(photos: list[str] | None) -> list[str]:
    if not photos:
        return []
    if len(photos) > 4:
        raise CommerceError(400, "Maximum 4 photos allowed.")
    clean: list[str] = []
    for item in photos:
        s = (item or "").strip()
        if not s:
            continue
        if len(s) > 450_000:
            raise CommerceError(400, "Uploaded photo exceeds size limit.")
        if not (
            s.startswith("https://")
            or s.startswith("data:image/jpeg;base64,")
            or s.startswith("data:image/png;base64,")
            or s.startswith("data:image/webp;base64,")
        ):
            raise CommerceError(400, "Only JPG, PNG, or WEBP images are allowed.")
        clean.append(s)
    return clean


def list_service_zones(db) -> list[dict[str, Any]]:
    snaps = list(db.collection("serviceZones").stream())
    if not snaps:
        for z in DEFAULT_ZONES:
            db.collection("serviceZones").document(z["id"]).set({
                **z,
                "createdAt": fb_firestore.SERVER_TIMESTAMP,
            })
        return list(DEFAULT_ZONES)
    return [{"id": s.id, **(s.to_dict() or {})} for s in snaps]


def match_active_zone(zones: list[dict], lat: float, lng: float) -> dict | None:
    best = None
    best_dist = 1e9
    for z in zones:
        if z.get("active", True) is False:
            continue
        zlat, zlng = z.get("lat"), z.get("lng")
        rad = float(z.get("radiusKm") or 15.0)
        if zlat is None or zlng is None:
            continue
        d = haversine_km(lat, lng, float(zlat), float(zlng))
        if d <= rad and d < best_dist:
            best = z
            best_dist = d
    return best


def calculate_fare_estimate(service: str, distance_km: float, zone: dict | None = None, priority: str = "normal") -> dict:
    svc_base = SERVICE_BASE_RATES.get((service or "").lower(), 250.0)
    zone_base = float((zone or {}).get("baseFare") or svc_base)
    base_charge = round(max(svc_base, zone_base), 2)
    per_km = float((zone or {}).get("perKmRate") or 15.0)
    dist = max(0.0, float(distance_km or 0.0))
    distance_charge = round(dist * per_km, 2)
    priority_fee = 100.0 if priority == "emergency" else 0.0
    total = round(base_charge + distance_charge + priority_fee, 2)
    return {
        "baseCharge": base_charge,
        "distanceKm": round(dist, 2),
        "perKmRate": per_km,
        "distanceCharge": distance_charge,
        "priorityFee": priority_fee,
        "estimatedFare": total,
        "disclaimer": "Estimated price only — final service price may depend on the actual repair.",
    }


def upsert_service_zone(db, admin_uid: str, payload: dict) -> dict:
    require_role(db, admin_uid, {"admin"})
    name = (payload.get("name") or "").strip()
    if len(name) < 2:
        raise CommerceError(400, "Zone name is required.")
    lat, lng = _validate_coords(payload)
    radius = float(payload.get("radiusKm") or 15.0)
    if not (1 <= radius <= 150):
        raise CommerceError(400, "Radius must be between 1 and 150 km.")
    base_fare = float(payload.get("baseFare") or 150.0)
    per_km = float(payload.get("perKmRate") or 15.0)
    if base_fare < 0 or per_km < 0:
        raise CommerceError(400, "Rates cannot be negative.")
    zone_id = (payload.get("id") or "").strip()
    if not zone_id:
        slug = "".join(ch if ch.isalnum() else "-" for ch in name.lower()).strip("-")
        zone_id = slug[:40] or "zone"
    doc_data = {
        "name": name[:120],
        "lat": lat,
        "lng": lng,
        "radiusKm": round(radius, 2),
        "baseFare": round(base_fare, 2),
        "perKmRate": round(per_km, 2),
        "active": bool(payload.get("active", True)),
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }
    db.collection("serviceZones").document(zone_id).set(doc_data, merge=True)
    return {"id": zone_id, **doc_data}


def delete_service_zone(db, admin_uid: str, zone_id: str) -> dict:
    require_role(db, admin_uid, {"admin"})
    db.collection("serviceZones").document(zone_id).delete()
    return {"deleted": True, "id": zone_id}


def create_booking(db, uid: str, payload: dict) -> dict:
    customer = require_role(db, uid, {"customer"})
    lat, lng = _validate_coords(payload.get("customerLocation"))
    mechanic_id = (payload.get("mechanicId") or "").strip()
    if not mechanic_id:
        raise CommerceError(400, "Select a mechanic first.")

    mech_snap = db.collection("mechanics").document(mechanic_id).get()
    if not mech_snap.exists:
        raise CommerceError(404, "Selected mechanic not found.")
    mech = mech_snap.to_dict() or {}
    if mech.get("isDemo"):
        raise CommerceError(400, "Sample demo profiles cannot be booked; select a registered mechanic.")
    is_verified = bool(mech.get("isVerified") or (mech.get("approved") and (mech.get("faceVerified") or mech.get("faceEnrolled"))))
    is_online = bool(mech.get("isOnline") if "isOnline" in mech else mech.get("available"))
    is_busy = bool(mech.get("currentBookingId"))
    if not mech.get("approved") or not is_verified or not is_online or not bool(mech.get("isAvailable", mech.get("available"))) or is_busy:
        raise CommerceError(400, "Selected mechanic is currently offline, unverified, or busy.")
    if not _is_location_fresh(mech):
        raise CommerceError(400, "Selected mechanic's GPS location has expired. Pick another available mechanic.")

    # Prevent duplicate pending booking for the same mechanic
    pending_existing = list(
        db.collection("bookings")
        .where("customerId", "==", uid)
        .where("mechanicId", "==", mechanic_id)
        .where("status", "==", "pending")
        .limit(1)
        .stream()
    )
    if pending_existing:
        raise CommerceError(409, "You already have a pending request with this mechanic.")

    zones = list_service_zones(db)
    zone = match_active_zone(zones, lat, lng)
    dist_km = 0.0
    if isinstance(mech.get("location"), dict) and mech["location"].get("lat") is not None:
        dist_km = haversine_km(lat, lng, float(mech["location"]["lat"]), float(mech["location"]["lng"]))

    service = (payload.get("service") or "repair").strip()[:50]
    priority = "emergency" if payload.get("priority") == "emergency" else "normal"
    estimate = calculate_fare_estimate(service, dist_km, zone=zone, priority=priority)
    weather = get_weather_for_location(db, uid, lat, lng, save_log=True)
    weather_surcharge = float(weather.get("surcharge") or 0.0)
    total_estimate = round(estimate["estimatedFare"] + weather_surcharge, 2)
    damage_photos = _validate_photos(payload.get("damagePhotos"))

    booking_ref = db.collection("bookings").document()
    booking_data = {
        "customerId": uid,
        "customerName": customer.get("name") or "Customer",
        "customerPhone": customer.get("phone") or "",
        "mechanicId": mechanic_id,
        "mechanicName": mech.get("name") or "Mechanic",
        "vehicle": (payload.get("vehicle") or "bike").strip()[:30],
        "service": service,
        "note": (payload.get("note") or "").strip()[:400],
        "priority": priority,
        "customerLocation": {"lat": lat, "lng": lng},
        "customerAddress": (payload.get("customerAddress") or "").strip()[:300],
        "zoneId": zone["id"] if zone else None,
        "zoneName": zone["name"] if zone else None,
        "baseServiceEstimate": estimate["estimatedFare"],
        "weatherCondition": weather["weatherCondition"],
        "weatherSurcharge": weather_surcharge,
        "weatherReason": weather["reason"],
        "weatherDemoMode": bool(weather.get("demoMode")),
        "estimatedFare": total_estimate,
        "fareBreakdown": {**estimate, "weatherSurcharge": weather_surcharge, "weatherCondition": weather["weatherCondition"], "estimatedFare": total_estimate},
        "damagePhotos": damage_photos,
        "isDemo": bool(mech.get("isDemo")),
        "demoMode": True,
        "status": "pending",
        "paymentStatus": "unpaid",
        "createdAt": fb_firestore.SERVER_TIMESTAMP,
    }
    scheduled_at = (payload.get("scheduledAt") or "").strip()
    if scheduled_at:
        booking_data["scheduledAt"] = scheduled_at[:40]

    booking_ref.set(booking_data)
    notify_user(
        db,
        mechanic_id,
        "New Booking Request",
        f"{booking_data['customerName']} requested {service} ({booking_data['vehicle']}).",
        kind="booking_created",
        booking_id=booking_ref.id,
    )
    return {"id": booking_ref.id, "estimatedFare": estimate["estimatedFare"], "zoneName": booking_data["zoneName"]}


def update_booking_status(db, uid: str, booking_id: str, new_status: str, reason: str = "") -> dict:
    user = require_role(db, uid, {"customer", "mechanic", "admin"})
    role = user.get("role")
    booking_ref = db.collection("bookings").document(booking_id)
    snap = booking_ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    booking = snap.to_dict() or {}
    current = booking.get("status")

    if current in ("completed", "cancelled", "rejected"):
        raise CommerceError(409, f"Booking is already {current} and cannot change status.")
    if new_status == "completed":
        raise CommerceError(400, "Bookings must be completed via 6-digit OTP verification.")

    cancellable = ("pending", "accepted", "on_the_way", "arrived", "repairing")
    if role == "customer":
        if booking.get("customerId") != uid:
            raise CommerceError(403, "Not your booking.")
        if not (current in cancellable and new_status == "cancelled"):
            raise CommerceError(403, "Customers can only cancel active or pending bookings.")
    elif role == "mechanic":
        if booking.get("mechanicId") != uid:
            raise CommerceError(403, "Not your assigned job.")
        if new_status == "cancelled":
            if current not in ACTIVE_STATUSES:
                raise CommerceError(400, "Only accepted/active jobs can be cancelled (use Reject for pending requests).")
        elif (current, new_status) not in STATUS_TRANSITIONS:
            raise CommerceError(400, f"Invalid status transition from {current} to {new_status}.")
    elif role == "admin":
        if new_status not in ("cancelled", "rejected", "pending", "accepted", "on_the_way", "arrived", "repairing"):
            raise CommerceError(400, "Invalid booking status.")

    clean_reason = (reason or "").strip()[:250]
    if new_status == "cancelled" and len(clean_reason) < 3:
        raise CommerceError(400, "Please provide a cancellation reason (at least 3 characters).")

    updates: dict[str, Any] = {"status": new_status, "updatedAt": fb_firestore.SERVER_TIMESTAMP}
    if new_status == "accepted" and role in ("mechanic", "admin"):
        mech_user = db.collection("users").document(booking.get("mechanicId", "")).get()
        mech_phone = (mech_user.to_dict() or {}).get("phone", "") if mech_user.exists else ""
        updates["mechanicPhone"] = mech_phone
    if new_status == "rejected" and clean_reason:
        updates["rejectionReason"] = clean_reason[:200]
    if new_status == "cancelled":
        updates["cancellationReason"] = clean_reason
        updates["cancelledBy"] = role
        updates["cancelledAt"] = fb_firestore.SERVER_TIMESTAMP

    booking_ref.update(updates)

    mech_id = booking.get("mechanicId", "")
    if mech_id:
        mech_ref = db.collection("mechanics").document(mech_id)
        mech_snap = mech_ref.get()
        mdata = mech_snap.to_dict() if mech_snap.exists else {}
        if new_status == "accepted":
            mech_ref.set({
                "currentBookingId": booking_id,
                "isAvailable": False,
                "available": False,
            }, merge=True)
        elif new_status in ("cancelled", "rejected") and mdata.get("currentBookingId") in (booking_id, None, ""):
            still_online = bool(mdata.get("isOnline"))
            mech_ref.set({
                "currentBookingId": None,
                "isAvailable": still_online,
                "available": still_online,
            }, merge=True)

    if new_status in ("cancelled", "rejected"):
        db.collection("liveLocations").document(booking_id).delete()

    if new_status == "accepted" and not booking.get("isDemo") and not booking.get("otpStatus"):
        try:
            issue_booking_otp(db, booking.get("mechanicId", uid), booking_id)
        except CommerceError:
            pass

    if new_status in STATUS_TITLES:
        title, verb = STATUS_TITLES[new_status]
        if new_status == "cancelled":
            target = booking.get("mechanicId") if role == "customer" else booking.get("customerId")
            actor = booking.get("customerName") if role == "customer" else booking.get("mechanicName", "Mechanic")
            body = f"{actor} {verb} Reason: {clean_reason}"
        else:
            target = booking.get("customerId")
            actor = booking.get("mechanicName", "Mechanic")
            body = f"{actor} {verb}"
        notify_user(db, target or "", title, body, kind=f"booking_{new_status}", booking_id=booking_id)

    return {"id": booking_id, "status": new_status}


def set_booking_quote(db, uid: str, booking_id: str, quote: float) -> dict:
    require_role(db, uid, {"mechanic"})
    amt = _money(quote)
    if amt <= 0 or amt > 100_000:
        raise CommerceError(400, "Enter a valid amount between ₹1 and ₹100,000.")
    ref = db.collection("bookings").document(booking_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    b = snap.to_dict() or {}
    if b.get("mechanicId") != uid:
        raise CommerceError(403, "Not your booking.")
    if b.get("paymentStatus") == "paid":
        raise CommerceError(409, "Cannot change quote after payment.")
    if b.get("status") not in ("arrived", "repairing", "completed"):
        raise CommerceError(400, "Quote can be set after arriving at customer location.")
    ref.update({"quote": amt, "updatedAt": fb_firestore.SERVER_TIMESTAMP})
    notify_user(
        db,
        b.get("customerId", ""),
        "Service Quote Updated",
        f"{b.get('mechanicName', 'Mechanic')} set the service charge to ₹{amt:.0f}.",
        kind="quote",
        booking_id=booking_id,
    )
    return {"id": booking_id, "quote": amt}


def update_booking_progress(db, uid: str, booking_id: str, estimated_mins: int | None, repair_progress: str) -> dict:
    require_role(db, uid, {"mechanic"})
    ref = db.collection("bookings").document(booking_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    b = snap.to_dict() or {}
    if b.get("mechanicId") != uid:
        raise CommerceError(403, "Not your booking.")
    if b.get("status") not in ACTIVE_STATUSES:
        raise CommerceError(400, "Progress can only be updated on active jobs.")
    updates: dict[str, Any] = {
        "repairProgress": (repair_progress or "").strip()[:300],
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }
    if estimated_mins is not None and estimated_mins > 0:
        updates["estimatedMins"] = min(600, int(estimated_mins))
    ref.update(updates)
    return {"updated": True}


def add_booking_photos(db, uid: str, booking_id: str, kind: str, photos: list[str]) -> dict:
    user = require_role(db, uid, {"customer", "mechanic"})
    if kind not in ("damage", "before", "after"):
        raise CommerceError(400, "Photo type must be damage, before, or after.")
    clean = _validate_photos(photos)
    if not clean:
        raise CommerceError(400, "Select at least one valid image.")

    ref = db.collection("bookings").document(booking_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    b = snap.to_dict() or {}

    if kind == "damage":
        if user.get("role") != "customer" or b.get("customerId") != uid:
            raise CommerceError(403, "Only the booking customer can upload vehicle damage photos.")
        field = "damagePhotos"
    else:
        if user.get("role") != "mechanic" or b.get("mechanicId") != uid:
            raise CommerceError(403, "Only the assigned mechanic can upload repair photos.")
        field = "beforePhotos" if kind == "before" else "afterPhotos"

    existing = b.get(field) or []
    merged = (existing + clean)[-4:]
    ref.update({field: merged, "updatedAt": fb_firestore.SERVER_TIMESTAMP})
    return {"saved": True, "field": field, "count": len(merged)}


def update_live_location(db, uid: str, booking_id: str, lat: float, lng: float) -> dict:
    require_role(db, uid, {"mechanic"})
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise CommerceError(400, "Invalid GPS coordinates.")
    ref = db.collection("bookings").document(booking_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    b = snap.to_dict() or {}
    if b.get("mechanicId") != uid:
        raise CommerceError(403, "Not your booking.")
    if b.get("status") not in ACTIVE_STATUSES:
        db.collection("liveLocations").document(booking_id).delete()
        return {"active": False}

    eta_mins = b.get("estimatedMins")
    cloc = b.get("customerLocation")
    if isinstance(cloc, dict) and cloc.get("lat") is not None:
        km = haversine_km(lat, lng, float(cloc["lat"]), float(cloc["lng"]))
        eta_mins = max(1, round((km / 30.0) * 60))

    now = fb_firestore.SERVER_TIMESTAMP
    geohash = encode_geohash(lat, lng, 9)
    db.collection("mechanics").document(uid).set({
        "location": {"lat": lat, "lng": lng},
        "latitude": lat,
        "longitude": lng,
        "geohash": geohash,
        "lastLocationUpdate": now,
    }, merge=True)
    db.collection("liveLocations").document(booking_id).set({
        "mechanicId": uid,
        "customerId": b.get("customerId"),
        "lat": lat,
        "lng": lng,
        "estimatedMins": eta_mins,
        "active": True,
        "updatedAt": now,
    }, merge=True)
    if eta_mins:
        ref.update({"estimatedMins": eta_mins})
    return {"active": True, "estimatedMins": eta_mins}


def _ts_seconds(val: Any) -> float | None:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, datetime):
        dt = val if val.tzinfo else val.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    if hasattr(val, "timestamp"):
        return float(val.timestamp())
    if isinstance(val, dict) and "seconds" in val:
        return float(val["seconds"])
    return None


def _is_location_fresh(mech: dict, now_sec: float | None = None, ttl: int = LOCATION_TTL_SECONDS) -> bool:
    ts = _ts_seconds(mech.get("lastLocationUpdate"))
    if ts is None:
        return False
    cur = now_sec if now_sec is not None else datetime.now(timezone.utc).timestamp()
    return (cur - ts) <= ttl


def set_mechanic_presence(db, uid: str, online: bool, lat: float | None = None, lng: float | None = None) -> dict:
    require_role(db, uid, {"mechanic"})
    mech_ref = db.collection("mechanics").document(uid)
    snap = mech_ref.get()
    if not snap.exists:
        raise CommerceError(404, "Mechanic profile not found.")
    mech = snap.to_dict() or {}
    now = fb_firestore.SERVER_TIMESTAMP

    if not online:
        end_online_session(db, uid)
        mech_ref.set({
            "mechanicId": uid,
            "isOnline": False,
            "isAvailable": False,
            "available": False,
            "lastOnlineUpdate": now,
        }, merge=True)
        return {"isOnline": False, "isAvailable": False}

    if not mech.get("approved") or not mech.get("profileComplete"):
        raise CommerceError(403, "Complete your profile and wait for Admin approval before going online.")
    fresh_face = (_ts_seconds(mech.get("faceVerifiedAt")) or 0) > (datetime.now(timezone.utc).timestamp() - 12 * 3600)
    if not (mech.get("faceVerified") or (mech.get("faceEnrolled") and fresh_face)):
        raise CommerceError(403, "Face verification is required before going online.")

    if lat is None or lng is None:
        raise CommerceError(400, "Live GPS coordinates are required to go online.")
    vlat, vlng = _validate_coords({"lat": lat, "lng": lng})
    busy = bool(mech.get("currentBookingId"))
    geohash = encode_geohash(vlat, vlng, 9)
    zones = list_service_zones(db)
    zone = match_active_zone(zones, vlat, vlng)

    mech_ref.set({
        "mechanicId": uid,
        "name": mech.get("name") or "",
        "shopName": mech.get("shopName") or mech.get("shopAddress") or "",
        "profileImage": mech.get("photoURL") or mech.get("profileImage") or "",
        "serviceCategories": mech.get("services") or mech.get("serviceCategories") or [],
        "serviceArea": zone["name"] if zone else (mech.get("serviceArea") or "Tiruchirappalli, TN"),
        "latitude": vlat,
        "longitude": vlng,
        "location": {"lat": vlat, "lng": vlng},
        "geohash": geohash,
        "isOnline": True,
        "isAvailable": not busy,
        "available": not busy,
        "isVerified": True,
        "lastLocationUpdate": now,
        "lastOnlineUpdate": now,
    }, merge=True)
    sess = start_online_session(db, uid)
    return {"isOnline": True, "isAvailable": not busy, "geohash": geohash, "sessionId": sess["sessionId"]}


def update_mechanic_location(db, uid: str, lat: float, lng: float) -> dict:
    require_role(db, uid, {"mechanic"})
    vlat, vlng = _validate_coords({"lat": lat, "lng": lng})
    mech_ref = db.collection("mechanics").document(uid)
    snap = mech_ref.get()
    if not snap.exists:
        raise CommerceError(404, "Mechanic profile not found.")
    mech = snap.to_dict() or {}
    if not mech.get("isOnline") and not mech.get("available"):
        raise CommerceError(409, "Go Online before sharing GPS location.")

    now = fb_firestore.SERVER_TIMESTAMP
    geohash = encode_geohash(vlat, vlng, 9)
    mech_ref.set({
        "latitude": vlat,
        "longitude": vlng,
        "location": {"lat": vlat, "lng": vlng},
        "geohash": geohash,
        "lastLocationUpdate": now,
    }, merge=True)

    active_id = mech.get("currentBookingId")
    if active_id:
        update_live_location(db, uid, active_id, vlat, vlng)
    reward_sync = sync_online_session_rewards(db, uid)
    return {"updated": True, "geohash": geohash, "activeBookingId": active_id, "rewardSync": reward_sync}


def query_nearby_mechanics(db, lat: float, lng: float, radius_km: float = 15.0, service: str = "", now_sec: float | None = None) -> list[dict[str, Any]]:
    vlat, vlng = _validate_coords({"lat": lat, "lng": lng})
    rad = max(1.0, min(50.0, float(radius_km or 15.0)))
    bounds = geohash_query_bounds(vlat, vlng, rad)
    col = db.collection("mechanics")

    by_id: dict[str, dict[str, Any]] = {}
    for start, end in bounds:
        for snap in col.order_by("geohash").start_at([start]).end_at([end]).stream():
            by_id[snap.id] = {"id": snap.id, **(snap.to_dict() or {})}

    cur_sec = now_sec if now_sec is not None else datetime.now(timezone.utc).timestamp()
    results: list[dict[str, Any]] = []
    for mid, m in by_id.items():
        if m.get("isDemo"):
            continue
        if not m.get("approved"):
            continue
        is_verified = bool(m.get("isVerified") or m.get("faceVerified") or m.get("faceEnrolled"))
        if not is_verified:
            continue
        if not (m.get("isOnline") and m.get("isAvailable")) or m.get("currentBookingId"):
            continue
        if not _is_location_fresh(m, now_sec=cur_sec):
            continue
        mlat = m.get("latitude") if m.get("latitude") is not None else (m.get("location") or {}).get("lat")
        mlng = m.get("longitude") if m.get("longitude") is not None else (m.get("location") or {}).get("lng")
        if mlat is None or mlng is None:
            continue
        dist = haversine_km(vlat, vlng, float(mlat), float(mlng))
        if dist > rad:
            continue
        cats = m.get("serviceCategories") or m.get("services") or []
        if service and cats and service not in cats:
            continue
        eta = max(2, round((dist / 30.0) * 60))
        results.append({
            "id": mid,
            "mechanicId": mid,
            "name": m.get("name") or "Mechanic",
            "shopName": m.get("shopName") or m.get("shopAddress") or "Trichy Service Shop",
            "profileImage": m.get("profileImage") or m.get("photoURL") or "",
            "photoURL": m.get("photoURL") or m.get("profileImage") or "",
            "latitude": float(mlat),
            "longitude": float(mlng),
            "location": {"lat": float(mlat), "lng": float(mlng)},
            "geohash": m.get("geohash") or "",
            "serviceCategories": cats,
            "services": cats,
            "isOnline": True,
            "isAvailable": True,
            "isVerified": True,
            "ratingAvg": float(m.get("ratingAvg") or 0),
            "ratingCount": int(m.get("ratingCount") or 0),
            "distance": round(dist, 2),
            "etaMins": eta,
        })

    results.sort(key=lambda item: item["distance"])
    return results


def trigger_sos(db, uid: str, booking_id: str, lat: float | None, lng: float | None, note: str = "") -> dict:
    customer = require_role(db, uid, {"customer"})
    b_snap = db.collection("bookings").document(booking_id).get()
    if not b_snap.exists:
        raise CommerceError(404, "Booking not found.")
    b = b_snap.to_dict() or {}
    if b.get("customerId") != uid:
        raise CommerceError(403, "Not your booking.")
    if b.get("status") not in ACTIVE_STATUSES:
        raise CommerceError(400, "SOS is available only during an active booking.")

    loc = b.get("customerLocation") or {}
    sos_lat = float(lat) if lat is not None else float(loc.get("lat") or 0)
    sos_lng = float(lng) if lng is not None else float(loc.get("lng") or 0)
    sos_ref = db.collection("sosAlerts").document()
    sos_ref.set({
        "bookingId": booking_id,
        "customerId": uid,
        "customerName": customer.get("name") or b.get("customerName") or "Customer",
        "customerPhone": customer.get("phone") or b.get("customerPhone") or "",
        "mechanicId": b.get("mechanicId"),
        "mechanicName": b.get("mechanicName"),
        "location": {"lat": sos_lat, "lng": sos_lng},
        "address": b.get("customerAddress") or "",
        "note": (note or "Emergency SOS triggered during active service.").strip()[:300],
        "status": "active",
        "demoNotice": "Admin alert only — does not contact emergency services automatically.",
        "createdAt": fb_firestore.SERVER_TIMESTAMP,
    })
    notify_admins(
        db,
        "EMERGENCY SOS ALERT",
        f"{customer.get('name', 'Customer')} triggered SOS on booking {booking_id[:8]} ({b.get('mechanicName', '')}).",
        kind="sos",
        booking_id=booking_id,
    )
    return {"id": sos_ref.id, "status": "active"}


def cancel_sos(db, uid: str, sos_id: str) -> dict:
    require_role(db, uid, {"customer"})
    ref = db.collection("sosAlerts").document(sos_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "SOS alert not found.")
    data = snap.to_dict() or {}
    if data.get("customerId") != uid:
        raise CommerceError(403, "Not your SOS alert.")
    if data.get("status") != "active":
        raise CommerceError(409, "SOS alert is no longer active.")
    ref.update({"status": "cancelled", "cancelledAt": fb_firestore.SERVER_TIMESTAMP})
    notify_admins(db, "SOS Cancelled (False Alarm)", f"Customer cancelled SOS {sos_id[:8]}.", kind="sos_cancelled", booking_id=data.get("bookingId", ""))
    return {"id": sos_id, "status": "cancelled"}


def resolve_sos(db, admin_uid: str, sos_id: str, note: str = "") -> dict:
    require_role(db, admin_uid, {"admin"})
    ref = db.collection("sosAlerts").document(sos_id)
    snap = ref.get()
    if not snap.exists:
        raise CommerceError(404, "SOS alert not found.")
    ref.update({
        "status": "resolved",
        "resolvedBy": admin_uid,
        "resolutionNote": (note or "Reviewed by admin").strip()[:300],
        "resolvedAt": fb_firestore.SERVER_TIMESTAMP,
    })
    return {"id": sos_id, "status": "resolved"}


def mark_notifications_read(db, uid: str, notification_ids: list[str] | None = None) -> dict:
    col = db.collection("notifications")
    if notification_ids:
        for nid in notification_ids[:50]:
            ref = col.document(nid)
            snap = ref.get()
            if snap.exists and (snap.to_dict() or {}).get("userId") == uid:
                ref.update({"read": True})
    else:
        for snap in col.where("userId", "==", uid).where("read", "==", False).stream():
            snap.reference.update({"read": True})
    return {"ok": True}


def save_fcm_token(db, uid: str, token: str) -> dict:
    clean = (token or "").strip()
    if len(clean) < 10:
        raise CommerceError(400, "Invalid FCM token.")
    db.collection("fcmTokens").document(uid).set({
        "token": clean,
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return {"saved": True}
