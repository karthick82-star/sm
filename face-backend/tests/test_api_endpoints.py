from datetime import datetime, timezone
from fastapi.testclient import TestClient
import pytest

import commerce
import main
import operations
from geohash_util import encode_geohash
from tests.test_commerce import FakeDB


class _StubFirebaseSvc:
    def __init__(self, db):
        self.db = db

    def verify_token(self, authorization_header):
        if not authorization_header or not authorization_header.startswith("Bearer "):
            raise PermissionError("Missing Bearer token.")
        token = authorization_header.split(" ", 1)[1].strip()
        if token not in ("cust1", "mech1", "mech2", "admin1"):
            raise PermissionError("Invalid token.")
        return {"uid": token}


@pytest.fixture
def api_client(monkeypatch):
    now = datetime.now(timezone.utc)
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Ravi", "phone": "9000000002"},
        "users/mech1": {"role": "mechanic", "name": "JK Mech", "phone": "9000000001"},
        "users/mech2": {"role": "mechanic", "name": "Other Mech", "phone": "9000000003"},
        "users/admin1": {"role": "admin", "name": "Admin"},
        "mechanics/mech1": {
            "name": "JK Mech", "approved": True, "profileComplete": True, "faceVerified": True,
            "isVerified": True, "isOnline": True, "isAvailable": True, "available": True,
            "latitude": 10.791, "longitude": 78.705, "location": {"lat": 10.791, "lng": 78.705},
            "geohash": encode_geohash(10.791, 78.705, 9), "lastLocationUpdate": now,
            "serviceCategories": ["puncture", "battery"],
        },
        "serviceZones/z1": {"name": "Tiruchirappalli", "lat": 10.7905, "lng": 78.7047, "radiusKm": 15.0, "baseFare": 150.0, "perKmRate": 15.0, "active": True},
    })
    monkeypatch.setattr(main, "firebase_svc", _StubFirebaseSvc(db))
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", now)
    monkeypatch.setattr(commerce.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))
    monkeypatch.setattr(operations.fb_firestore, "SERVER_TIMESTAMP", now)
    monkeypatch.delenv("RAZORPAY_KEY_ID", raising=False)
    monkeypatch.delenv("RAZORPAY_KEY_SECRET", raising=False)
    monkeypatch.setenv("RAZORPAY_MODE", "test")
    return TestClient(main.app), db


def test_full_customer_mechanic_admin_api_workflow(api_client, monkeypatch):
    client, db = api_client

    # Unauthenticated calls are blocked
    assert client.post("/api/wallet/ensure").status_code == 403
    assert client.post("/api/bookings", json={"mechanicId": "mech1", "customerLocation": {"lat": 10.812, "lng": 78.686}}).status_code == 403

    # 1. Mechanic receives ₹1,000 initial demo wallet once only
    w1 = client.post("/api/wallet/ensure", headers={"Authorization": "Bearer mech1"})
    assert w1.status_code == 200
    assert w1.json()["balance"] == 1000.0
    assert w1.json()["created"] is True
    w2 = client.post("/api/wallet/ensure", headers={"Authorization": "Bearer mech1"})
    assert w2.json()["created"] is False
    assert w2.json()["balance"] == 1000.0

    # 2. Admin manages service zones; non-admin blocked
    assert client.post("/api/admin/zones", json={"name": "Test", "lat": 10.8, "lng": 78.6}, headers={"Authorization": "Bearer cust1"}).status_code == 403
    z_res = client.post("/api/admin/zones", json={"name": "Srirangam", "lat": 10.862, "lng": 78.693, "radiusKm": 10, "baseFare": 180, "perKmRate": 18}, headers={"Authorization": "Bearer admin1"})
    assert z_res.status_code == 200

    # 2b. Nearby discovery & presence endpoints
    nb = client.get("/api/mechanics/nearby?lat=10.7905&lng=78.7047&radiusKm=10&service=puncture", headers={"Authorization": "Bearer cust1"})
    assert nb.status_code == 200 and len(nb.json()["mechanics"]) == 1

    # 3. Customer creates booking with fixed pin & damage photo
    bk = client.post("/api/bookings", json={
        "mechanicId": "mech1",
        "vehicle": "car",
        "service": "puncture",
        "customerLocation": {"lat": 10.7905, "lng": 78.7047},
        "customerAddress": "Palakarai Main Rd, Trichy",
        "damagePhotos": ["data:image/jpeg;base64,AAAA"],
    }, headers={"Authorization": "Bearer cust1"})
    assert bk.status_code == 200
    bid = bk.json()["id"]

    # Other mechanic cannot accept or update
    assert client.post(f"/api/bookings/{bid}/status", json={"status": "accepted"}, headers={"Authorization": "Bearer mech2"}).status_code == 403

    # 4. Mechanic accepts -> on_the_way -> live GPS -> arrived -> quote -> OTP verify -> completed
    assert client.post(f"/api/bookings/{bid}/status", json={"status": "accepted"}, headers={"Authorization": "Bearer mech1"}).status_code == 200
    assert db.store[f"bookings/{bid}"]["mechanicPhone"] == "9000000001"
    otp = db.store[f"orderOtps/{bid}"]["code"]

    assert client.post(f"/api/bookings/{bid}/status", json={"status": "on_the_way"}, headers={"Authorization": "Bearer mech1"}).status_code == 200
    gps = client.post(f"/api/bookings/{bid}/location", json={"lat": 10.813, "lng": 78.687}, headers={"Authorization": "Bearer mech1"})
    assert gps.status_code == 200 and gps.json()["active"] is True

    # Customer triggers & cancels SOS
    sos = client.post("/api/sos", json={"bookingId": bid, "lat": 10.8128, "lng": 78.6865}, headers={"Authorization": "Bearer cust1"})
    assert sos.status_code == 200
    sos_id = sos.json()["id"]
    assert client.post(f"/api/sos/{sos_id}/cancel", headers={"Authorization": "Bearer cust1"}).status_code == 200

    assert client.post(f"/api/bookings/{bid}/status", json={"status": "arrived"}, headers={"Authorization": "Bearer mech1"}).status_code == 200
    assert client.post(f"/api/bookings/{bid}/quote", json={"quote": 1000}, headers={"Authorization": "Bearer mech1"}).status_code == 200
    assert client.post("/api/orders/verify-otp", json={"bookingId": bid, "otp": otp}, headers={"Authorization": "Bearer mech1"}).status_code == 200
    assert db.store[f"bookings/{bid}"]["status"] == "completed"
    assert f"liveLocations/{bid}" not in db.store

    # 5. Simulated payment flow: failed -> success -> duplicate blocked
    order = client.post("/api/payment/create-order", json={"bookingId": bid}, headers={"Authorization": "Bearer cust1"})
    assert order.status_code == 200 and order.json()["mode"] == "simulated"

    fail = client.post("/api/payment/simulate", json={"bookingId": bid, "outcome": "failed"}, headers={"Authorization": "Bearer cust1"})
    assert fail.status_code == 200 and fail.json()["status"] == "failed"
    assert db.store["wallets/mech1"]["balance"] == 1000.0

    paid = client.post("/api/payment/simulate", json={"bookingId": bid, "outcome": "success"}, headers={"Authorization": "Bearer cust1"})
    assert paid.status_code == 200 and paid.json()["commission"] == 150.0 and paid.json()["mechanicEarning"] == 850.0
    assert db.store["wallets/mech1"]["balance"] == 1850.0

    dup = client.post("/api/payment/simulate", json={"bookingId": bid, "outcome": "success"}, headers={"Authorization": "Bearer cust1"})
    assert dup.status_code == 409

    # 6. Bank details + Tuesday withdrawal + Admin approval
    bank_res = client.post("/api/wallet/bank-details", json={
        "accountHolder": "JK Mech",
        "accountNumber": "123456789012",
        "bankName": "State Bank of India",
        "ifsc": "SBIN0001234",
    }, headers={"Authorization": "Bearer mech1"})
    assert bank_res.status_code == 200

    monkeypatch.setattr(commerce, "is_withdrawal_day", lambda _now: False)
    assert client.post("/api/wallet/withdraw", json={"amount": 300}, headers={"Authorization": "Bearer mech1"}).status_code == 400

    monkeypatch.setattr(commerce, "is_withdrawal_day", lambda _now: True)
    wd = client.post("/api/wallet/withdraw", json={"amount": 300}, headers={"Authorization": "Bearer mech1"})
    assert wd.status_code == 200
    wd_id = wd.json()["id"]
    assert db.store["wallets/mech1"]["balance"] == 1550.0

    assert client.post(f"/api/wallet/withdrawals/{wd_id}/approve", headers={"Authorization": "Bearer mech1"}).status_code == 403
    app_wd = client.post(f"/api/wallet/withdrawals/{wd_id}/approve", headers={"Authorization": "Bearer admin1"})
    assert app_wd.status_code == 200 and app_wd.json()["status"] == "approved"
    assert db.store["wallets/mech1"]["totalWithdrawn"] == 300.0
