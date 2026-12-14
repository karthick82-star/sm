from datetime import datetime, timedelta, timezone
import pytest

import commerce
import operations
import weather_rewards
from geohash_util import encode_geohash
from tests.test_commerce import FakeDB


@pytest.fixture(autouse=True)
def _patch_wr_tx(monkeypatch):
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(weather_rewards.fb_firestore, "SERVER_TIMESTAMP", now)
    monkeypatch.setattr(weather_rewards.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))
    monkeypatch.setattr(operations.fb_firestore, "SERVER_TIMESTAMP", now)
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", now)
    monkeypatch.setattr(commerce.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))


def test_weather_classification_and_no_double_surcharge():
    # 1. Normal weather -> ₹0
    cond, charge, _ = weather_rewards.classify_weather(0, rain_mm=0.0, wind_kmh=8.0)
    assert cond == "Sunny" and charge == 0.0

    # 2. Rainy weather -> ₹100
    cond, charge, _ = weather_rewards.classify_weather(61, rain_mm=2.5, wind_kmh=15.0)
    assert cond == "Rainy" and charge == 100.0

    # 3 & 4. Severe weather -> ₹150 (never ₹100 + ₹150 = ₹250)
    cond, charge, _ = weather_rewards.classify_weather(95, rain_mm=20.0, wind_kmh=55.0)
    assert cond == "Thunderstorm" and charge == 150.0
    cond2, charge2, _ = weather_rewards.classify_weather(65, rain_mm=12.0, wind_kmh=20.0)
    assert cond2 == "Heavy Rain" and charge2 == 150.0


def test_booking_applies_weather_surcharge_once(monkeypatch):
    monkeypatch.setattr(
        weather_rewards,
        "fetch_open_meteo",
        lambda _lat, _lng: {
            "weatherCondition": "Rainy",
            "temperature": 25.0,
            "humidity": 85.0,
            "rainfall": 3.0,
            "windSpeed": 12.0,
            "surcharge": 100.0,
            "reason": "Rainy weather surcharge (₹100) applied.",
            "timezone": "Asia/Kolkata",
            "updatedAtIso": datetime.now(timezone.utc).isoformat(),
            "demoMode": False,
            "fallback": False,
        },
    )
    now = datetime.now(timezone.utc)
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust"},
        "mechanics/mech1": {
            "name": "Mech", "approved": True, "isVerified": True,
            "isOnline": True, "isAvailable": True, "available": True,
            "latitude": 10.7905, "longitude": 78.7047,
            "location": {"lat": 10.7905, "lng": 78.7047},
            "geohash": encode_geohash(10.7905, 78.7047, 9),
            "lastLocationUpdate": now,
        },
        "serviceZones/z1": {"name": "Trichy", "lat": 10.7905, "lng": 78.7047, "radiusKm": 15.0, "baseFare": 300.0, "perKmRate": 15.0, "active": True},
    })
    res = operations.create_booking(db, "cust1", {
        "mechanicId": "mech1", "vehicle": "bike", "service": "repair",
        "customerLocation": {"lat": 10.7905, "lng": 78.7047},
    })
    bk = db.store[f"bookings/{res['id']}"]
    assert bk["baseServiceEstimate"] == 300.0
    assert bk["weatherCondition"] == "Rainy"
    assert bk["weatherSurcharge"] == 100.0
    assert bk["estimatedFare"] == 400.0


def test_continuous_24h_rewards_23h_24h_48h_and_offline_reset():
    t0 = datetime(2026, 12, 10, 0, 0, tzinfo=timezone.utc)
    db = FakeDB({
        "users/mech1": {"role": "mechanic", "name": "Mech"},
        "mechanics/mech1": {"name": "Mech", "isOnline": True, "available": True},
        "wallets/mech1": {"mechanicId": "mech1", "balance": 1000.0, "rewardPoints": 0},
    })

    s1 = weather_rewards.start_online_session(db, "mech1", now_dt=t0)
    # 5. Online 23 hours -> 0 reward points
    r23 = weather_rewards.sync_online_session_rewards(db, "mech1", now_dt=t0 + timedelta(hours=23))
    assert r23["awarded"] == 0
    assert db.store["wallets/mech1"]["rewardPoints"] == 0

    # 8. Going offline before 24h ends session with 0 points
    weather_rewards.end_online_session(db, "mech1", now_dt=t0 + timedelta(hours=23, minutes=30))
    assert db.store[f"mechanic_online_sessions/{s1['sessionId']}"]["status"] == "ended"
    assert db.store["wallets/mech1"]["rewardPoints"] == 0

    # New continuous session
    t1 = t0 + timedelta(hours=24)
    weather_rewards.start_online_session(db, "mech1", now_dt=t1)
    # 6. Online 24 hours -> +100 points (and duplicate sync gives 0 extra)
    r24 = weather_rewards.sync_online_session_rewards(db, "mech1", now_dt=t1 + timedelta(hours=24))
    assert r24["awarded"] == 100
    assert db.store["wallets/mech1"]["rewardPoints"] == 100
    r24_dup = weather_rewards.sync_online_session_rewards(db, "mech1", now_dt=t1 + timedelta(hours=24, minutes=5))
    assert r24_dup["awarded"] == 0
    assert db.store["wallets/mech1"]["rewardPoints"] == 100

    # 7. Online 48 continuous hours -> another +100 (total 200 points)
    r48 = weather_rewards.sync_online_session_rewards(db, "mech1", now_dt=t1 + timedelta(hours=48))
    assert r48["awarded"] == 100
    assert db.store["wallets/mech1"]["rewardPoints"] == 200


def test_points_redemption_and_customer_and_demo_isolation():
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust"},
        "users/mech1": {"role": "mechanic", "name": "Mech"},
        "users/admin1": {"role": "admin", "name": "Admin"},
        "wallets/mech1": {"mechanicId": "mech1", "balance": 1000.0, "rewardPoints": 499, "demoRewardPoints": 0},
    })

    # 11. Customer cannot access mechanic reward redemption
    with pytest.raises(commerce.CommerceError):
        weather_rewards.redeem_reward_points(db, "cust1")

    # 10. Fewer than 500 points -> rejected
    with pytest.raises(commerce.CommerceError):
        weather_rewards.redeem_reward_points(db, "mech1")

    # 12. Demo points (500) cannot be redeemed as real wallet balance
    weather_rewards.admin_demo_reward_action(db, "admin1", "mech1", "simulate_5x24h")
    assert db.store["wallets/mech1"]["demoRewardPoints"] == 500
    with pytest.raises(commerce.CommerceError):
        weather_rewards.redeem_reward_points(db, "mech1")
    demo_red = weather_rewards.admin_demo_reward_action(db, "admin1", "mech1", "test_redeem")
    assert demo_red["demoRedeemed"] is True
    assert db.store["wallets/mech1"]["balance"] == 1000.0  # Real balance untouched!

    # 9. Mechanic with 500 real points -> redeems ₹100
    db.store["wallets/mech1"]["rewardPoints"] = 500
    real_red = weather_rewards.redeem_reward_points(db, "mech1")
    assert real_red["pointsDeducted"] == 500
    assert real_red["cashAmount"] == 100.0
    assert real_red["remainingPoints"] == 0
    assert db.store["wallets/mech1"]["balance"] == 1100.0
