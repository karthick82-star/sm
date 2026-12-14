import pytest

import commerce
import operations
from tests.test_commerce import FakeDB


@pytest.fixture(autouse=True)
def _patch_ops_tx(monkeypatch):
    monkeypatch.setattr(operations.fb_firestore, "SERVER_TIMESTAMP", "TS")
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", "TS")
    monkeypatch.setattr(commerce.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))


def test_zone_matching_and_fare_estimation():
    zones = operations.DEFAULT_ZONES
    in_zone = operations.match_active_zone(zones, 10.8128, 78.6865)
    assert in_zone is not None
    assert in_zone["id"] == "trichy-jk-palakarai"

    out_zone = operations.match_active_zone(zones, 13.0827, 80.2707)
    assert out_zone is None

    est = operations.calculate_fare_estimate("puncture", 4.0, zone=in_zone, priority="normal")
    assert est["baseCharge"] == 150.0
    assert est["distanceCharge"] == 60.0
    assert est["estimatedFare"] == 210.0
    assert "final service price" in est["disclaimer"].lower()


def test_booking_lifecycle_live_gps_otp_and_sos():
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust", "phone": "9000000002"},
        "users/mech1": {"role": "mechanic", "name": "Mech", "phone": "9000000001"},
        "users/admin1": {"role": "admin", "name": "Admin"},
        "mechanics/mech1": {"name": "Mech", "approved": True, "available": True, "location": {"lat": 10.81, "lng": 78.68}},
        "serviceZones/z1": {"name": "Trichy", "lat": 10.8128, "lng": 78.6865, "radiusKm": 15.0, "baseFare": 150.0, "perKmRate": 15.0, "active": True},
    })

    created = operations.create_booking(db, "cust1", {
        "mechanicId": "mech1",
        "vehicle": "car",
        "service": "battery",
        "customerLocation": {"lat": 10.815, "lng": 78.69},
        "customerAddress": "Main Rd, Trichy",
        "damagePhotos": ["data:image/jpeg;base64,AAAA"],
    })
    bid = created["id"]
    assert db.store[f"bookings/{bid}"]["status"] == "pending"
    assert db.store[f"bookings/{bid}"]["estimatedFare"] > 0

    # Accept attaches mechanic phone & issues unique OTP
    operations.update_booking_status(db, "mech1", bid, "accepted")
    assert db.store[f"bookings/{bid}"]["mechanicPhone"] == "9000000001"
    otp_code = db.store[f"orderOtps/{bid}"]["code"]
    assert len(otp_code) == 6

    # On the way & live GPS update
    operations.update_booking_status(db, "mech1", bid, "on_the_way")
    gps = operations.update_live_location(db, "mech1", bid, 10.814, 78.689)
    assert gps["active"] is True
    assert db.store[f"liveLocations/{bid}"]["active"] is True

    # Customer triggers SOS and cancels false alarm
    sos = operations.trigger_sos(db, "cust1", bid, 10.815, 78.69, "Need help")
    assert db.store[f"sosAlerts/{sos['id']}"]["status"] == "active"
    operations.cancel_sos(db, "cust1", sos["id"])
    assert db.store[f"sosAlerts/{sos['id']}"]["status"] == "cancelled"

    # Arrive, set quote, verify OTP -> completes booking & stops GPS
    operations.update_booking_status(db, "mech1", bid, "arrived")
    operations.set_booking_quote(db, "mech1", bid, 1000)
    commerce.verify_service_otp(db, "mech1", bid, otp_code)
    assert db.store[f"bookings/{bid}"]["status"] == "completed"
    assert f"liveLocations/{bid}" not in db.store

    # OTP reuse is rejected
    with pytest.raises(commerce.CommerceError):
        commerce.verify_service_otp(db, "mech1", bid, otp_code)
