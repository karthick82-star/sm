"""Server-side booking lifecycle, live GPS tracking, fare estimation, service zones, photos, and SOS."""

from __future__ import annotations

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

DEFAULT_ZONES = [
    {
        "id": "trichy-jk-palakarai",
        "name": "JK Palakarai, Tiruchirappalli, TN",
        "lat": 10.8128,
        "lng": 78.6865,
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
    if not mech.get("approved") or not mech.get("available"):
        raise CommerceError(400, "Selected mechanic is currently unavailable.")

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
        "estimatedFare": estimate["estimatedFare"],
        "fareBreakdown": estimate,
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

    if current == "completed":
        raise CommerceError(409, "Completed bookings cannot change status.")
    if new_status == "completed":
        raise CommerceError(400, "Bookings must be completed via 6-digit OTP verification.")

    if role == "customer":
        if booking.get("customerId") != uid:
            raise CommerceError(403, "Not your booking.")
        if not (current == "pending" and new_status == "cancelled"):
            raise CommerceError(403, "Customers can only cancel pending requests.")
    elif role == "mechanic":
        if booking.get("mechanicId") != uid:
            raise CommerceError(403, "Not your assigned job.")
        if (current, new_status) not in STATUS_TRANSITIONS:
            raise CommerceError(400, f"Invalid status transition from {current} to {new_status}.")
    elif role == "admin":
        if new_status not in ("cancelled", "rejected", "pending", "accepted", "on_the_way", "arrived", "repairing"):
            raise CommerceError(400, "Invalid booking status.")

    updates: dict[str, Any] = {"status": new_status, "updatedAt": fb_firestore.SERVER_TIMESTAMP}
    if new_status == "accepted" and role in ("mechanic", "admin"):
        mech_user = db.collection("users").document(booking.get("mechanicId", "")).get()
        mech_phone = (mech_user.to_dict() or {}).get("phone", "") if mech_user.exists else ""
        updates["mechanicPhone"] = mech_phone
    if new_status == "rejected" and reason.strip():
        updates["rejectionReason"] = reason.strip()[:200]

    booking_ref.update(updates)

    if new_status in ("cancelled", "rejected"):
        db.collection("liveLocations").document(booking_id).delete()

    if new_status == "accepted" and not booking.get("isDemo") and not booking.get("otpStatus"):
        try:
            issue_booking_otp(db, booking.get("mechanicId", uid), booking_id)
        except CommerceError:
            pass

    if new_status in STATUS_TITLES:
        title, verb = STATUS_TITLES[new_status]
        target = booking.get("mechanicId") if new_status == "cancelled" else booking.get("customerId")
        actor = booking.get("customerName") if new_status == "cancelled" else booking.get("mechanicName", "Mechanic")
        notify_user(db, target or "", title, f"{actor} {verb}", kind=f"booking_{new_status}", booking_id=booking_id)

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
    db.collection("mechanics").document(uid).set({"location": {"lat": lat, "lng": lng}}, merge=True)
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
