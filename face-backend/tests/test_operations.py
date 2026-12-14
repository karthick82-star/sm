from datetime import datetime, timedelta, timezone
import pytest

import commerce
import operations
from geohash_util import encode_geohash
from tests.test_commerce import FakeDB


@pytest.fixture(autouse=True)
def _patch_ops_tx(monkeypatch):
    monkeypatch.setattr(operations.fb_firestore, "SERVER_TIMESTAMP", datetime.now(timezone.utc))
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", datetime.now(timezone.utc))
    monkeypatch.setattr(commerce.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))


def test_zone_matching_and_fare_estimation():
    zones = operations.DEFAULT_ZONES
    in_zone = operations.match_active_zone(zones, 10.7905, 78.7047)
    assert in_zone is not None
    assert in_zone["id"] == "trichy-jk-palakarai"

    out_zone = operations.match_active_zone(zones, 13.0827, 80.2707)
    assert out_zone is None

    est = operations.calculate_fare_estimate("puncture", 4.0, zone=in_zone, priority="normal")
    assert est["baseCharge"] == 150.0
    assert est["distanceCharge"] == 60.0
    assert est["estimatedFare"] == 210.0
    assert "final service price" in est["disclaimer"].lower()


def test_geohash_nearby_discovery_filters_offline_busy_expired_and_demo():
    now = datetime.now(timezone.utc)
    expired = now - timedelta(seconds=300)
    db = FakeDB({
        "mechanics/near_ok": {
            "name": "Near Mech", "approved": True, "isVerified": True,
            "isOnline": True, "isAvailable": True, "currentBookingId": None,
            "latitude": 10.7910, "longitude": 78.7050,
            "geohash": encode_geohash(10.7910, 78.7050, 9),
            "lastLocationUpdate": now, "serviceCategories": ["puncture", "battery"],
        },
        "mechanics/far_ok": {
            "name": "Far Mech", "approved": True, "isVerified": True,
            "isOnline": True, "isAvailable": True, "currentBookingId": None,
            "latitude": 10.8200, "longitude": 78.6900,
            "geohash": encode_geohash(10.8200, 78.6900, 9),
            "lastLocationUpdate": now, "serviceCategories": ["puncture"],
        },
        "mechanics/busy_mech": {
            "name": "Busy Mech", "approved": True, "isVerified": True,
            "isOnline": True, "isAvailable": False, "currentBookingId": "bk_99",
            "latitude": 10.7906, "longitude": 78.7048,
            "geohash": encode_geohash(10.7906, 78.7048, 9),
            "lastLocationUpdate": now, "serviceCategories": ["puncture"],
        },
        "mechanics/offline_mech": {
            "name": "Offline Mech", "approved": True, "isVerified": True,
            "isOnline": False, "isAvailable": False,
            "latitude": 10.7907, "longitude": 78.7049,
            "geohash": encode_geohash(10.7907, 78.7049, 9),
            "lastLocationUpdate": now, "serviceCategories": ["puncture"],
        },
        "mechanics/expired_mech": {
            "name": "Stale GPS Mech", "approved": True, "isVerified": True,
            "isOnline": True, "isAvailable": True,
            "latitude": 10.7908, "longitude": 78.7049,
            "geohash": encode_geohash(10.7908, 78.7049, 9),
            "lastLocationUpdate": expired, "serviceCategories": ["puncture"],
        },
        "mechanics/demo_fake": {
            "name": "Demo Mech", "approved": True, "isVerified": True, "isDemo": True,
            "isOnline": True, "isAvailable": True,
            "latitude": 10.7905, "longitude": 78.7047,
            "geohash": encode_geohash(10.7905, 78.7047, 9),
            "lastLocationUpdate": now, "serviceCategories": ["puncture"],
        },
    })

    nearby = operations.query_nearby_mechanics(db, 10.7905, 78.7047, radius_km=10.0, service="puncture", now_sec=now.timestamp())
    assert [m["id"] for m in nearby] == ["near_ok", "far_ok"]
    assert nearby[0]["distance"] < nearby[1]["distance"]

    # Empty radius / outside Trichy returns []
    empty = operations.query_nearby_mechanics(db, 13.0827, 80.2707, radius_km=5.0, now_sec=now.timestamp())
    assert empty == []


def test_booking_lifecycle_presence_live_gps_otp_and_sos():
    now = datetime.now(timezone.utc)
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust", "phone": "9000000002"},
        "users/mech1": {"role": "mechanic", "name": "Mech", "phone": "9000000001"},
        "users/admin1": {"role": "admin", "name": "Admin"},
        "mechanics/mech1": {
            "name": "Mech", "approved": True, "profileComplete": True, "faceVerified": True,
            "isVerified": True, "isOnline": False, "isAvailable": False, "available": False,
        },
        "serviceZones/z1": {"name": "Trichy", "lat": 10.7905, "lng": 78.7047, "radiusKm": 15.0, "baseFare": 150.0, "perKmRate": 15.0, "active": True},
    })

    # Mechanic cannot share GPS while offline
    with pytest.raises(commerce.CommerceError):
        operations.update_mechanic_location(db, "mech1", 10.791, 78.705)

    # Mechanic goes Online with real GPS
    pres = operations.set_mechanic_presence(db, "mech1", True, 10.791, 78.705)
    assert pres["isOnline"] is True and pres["isAvailable"] is True
    assert db.store["mechanics/mech1"]["geohash"]

    created = operations.create_booking(db, "cust1", {
        "mechanicId": "mech1",
        "vehicle": "car",
        "service": "battery",
        "customerLocation": {"lat": 10.795, "lng": 78.709},
        "customerAddress": "Thillai Nagar, Trichy",
        "damagePhotos": ["data:image/jpeg;base64,AAAA"],
    })
    bid = created["id"]
    assert db.store[f"bookings/{bid}"]["status"] == "pending"

    # Accept marks mechanic ONLINE AND BUSY (isAvailable=False, currentBookingId=bid)
    operations.update_booking_status(db, "mech1", bid, "accepted")
    assert db.store["mechanics/mech1"]["currentBookingId"] == bid
    assert db.store["mechanics/mech1"]["isAvailable"] is False
    assert db.store[f"bookings/{bid}"]["mechanicPhone"] == "9000000001"
    otp_code = db.store[f"orderOtps/{bid}"]["code"]

    # Live GPS update moves both mechanic doc and liveLocations/{bid}
    operations.update_booking_status(db, "mech1", bid, "on_the_way")
    loc_res = operations.update_mechanic_location(db, "mech1", 10.793, 78.707)
    assert loc_res["activeBookingId"] == bid
    assert db.store[f"liveLocations/{bid}"]["active"] is True

    # SOS trigger & false-alarm cancel
    sos = operations.trigger_sos(db, "cust1", bid, 10.795, 78.709, "Need help")
    assert db.store[f"sosAlerts/{sos['id']}"]["status"] == "active"
    operations.cancel_sos(db, "cust1", sos["id"])
    assert db.store[f"sosAlerts/{sos['id']}"]["status"] == "cancelled"

    # Arrive, set quote, verify OTP -> completes booking, stops GPS, restores mechanic availability
    operations.update_booking_status(db, "mech1", bid, "arrived")
    operations.set_booking_quote(db, "mech1", bid, 1000)
    commerce.verify_service_otp(db, "mech1", bid, otp_code)
    assert db.store[f"bookings/{bid}"]["status"] == "completed"
    assert f"liveLocations/{bid}" not in db.store
    assert db.store["mechanics/mech1"]["currentBookingId"] is None
    assert db.store["mechanics/mech1"]["isAvailable"] is True

    # Going offline removes availability
    off = operations.set_mechanic_presence(db, "mech1", False)
    assert off == {"isOnline": False, "isAvailable": False}


def test_customer_and_mechanic_cancel_require_reason_and_release_mechanic():
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust", "phone": "9000000002"},
        "users/mech1": {"role": "mechanic", "name": "Mech", "phone": "9000000001"},
        "mechanics/mech1": {
            "name": "Mech", "approved": True, "profileComplete": True, "faceVerified": True,
            "isVerified": True, "isOnline": True, "isAvailable": True, "available": True,
            "latitude": 10.791, "longitude": 78.705, "geohash": encode_geohash(10.791, 78.705, 9),
            "lastLocationUpdate": datetime.now(timezone.utc),
        },
        "serviceZones/z1": {"name": "Trichy", "lat": 10.7905, "lng": 78.7047, "radiusKm": 15.0, "baseFare": 150.0, "perKmRate": 15.0, "active": True},
    })

    b1 = operations.create_booking(db, "cust1", {
        "mechanicId": "mech1", "vehicle": "bike", "service": "puncture",
        "customerLocation": {"lat": 10.795, "lng": 78.709},
    })["id"]
    operations.update_booking_status(db, "mech1", b1, "accepted")
    operations.update_booking_status(db, "mech1", b1, "on_the_way")
    operations.update_booking_status(db, "mech1", b1, "arrived")
    operations.update_booking_status(db, "mech1", b1, "repairing")

    # Missing reason rejected
    with pytest.raises(commerce.CommerceError):
        operations.update_booking_status(db, "cust1", b1, "cancelled", "")

    # Customer can cancel during repairing with reason; mechanic is released
    operations.update_booking_status(db, "cust1", b1, "cancelled", "Found nearby help")
    assert db.store[f"bookings/{b1}"]["status"] == "cancelled"
    assert db.store[f"bookings/{b1}"]["cancellationReason"] == "Found nearby help"
    assert db.store[f"bookings/{b1}"]["cancelledBy"] == "customer"
    assert db.store["mechanics/mech1"]["currentBookingId"] is None
    assert db.store["mechanics/mech1"]["isAvailable"] is True

    # Mechanic can also cancel an accepted job with reason
    b2 = operations.create_booking(db, "cust1", {
        "mechanicId": "mech1", "vehicle": "car", "service": "battery",
        "customerLocation": {"lat": 10.795, "lng": 78.709},
    })["id"]
    operations.update_booking_status(db, "mech1", b2, "accepted")
    operations.update_booking_status(db, "mech1", b2, "cancelled", "Vehicle needs towing truck")
    assert db.store[f"bookings/{b2}"]["status"] == "cancelled"
    assert db.store[f"bookings/{b2}"]["cancellationReason"] == "Vehicle needs towing truck"
    assert db.store[f"bookings/{b2}"]["cancelledBy"] == "mechanic"
    assert db.store["mechanics/mech1"]["currentBookingId"] is None
    assert db.store["mechanics/mech1"]["isAvailable"] is True
