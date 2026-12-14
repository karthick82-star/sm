"""Open-Meteo weather surcharge, 24-hour continuous mechanic sessions, reward points, and admin demo panel."""

from __future__ import annotations

from datetime import datetime, timezone
import os
from typing import Any

import httpx
from firebase_admin import firestore as fb_firestore

from commerce import CommerceError, _money, notify_user, require_role

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
POINTS_PER_24H = 100
SECONDS_PER_24H = 24 * 3600
REDEEM_POINTS_COST = 500
REDEEM_RUPEES_VALUE = 100.0

WEATHER_SURCHARGE_MAP = {
    "Sunny": 0.0,
    "Normal": 0.0,
    "Cloudy": 0.0,
    "Rainy": 100.0,
    "Heavy Rain": 150.0,
    "Thunderstorm": 150.0,
    "Severe Weather": 150.0,
}


def classify_weather(weather_code: int | None, rain_mm: float = 0.0, wind_kmh: float = 0.0) -> tuple[str, float, str]:
    """Classify Open-Meteo weather into condition, surcharge (₹0/₹100/₹150), and explanation.

    Severe weather (₹150) always takes priority over rainy weather (₹100); never add both.
    """
    code = int(weather_code or 0)
    rain = float(rain_mm or 0.0)
    wind = float(wind_kmh or 0.0)

    if code in (95, 96, 99):
        return "Thunderstorm", 150.0, "Severe thunderstorm surcharge (₹150) applied for hazardous conditions."
    if code in (65, 67, 82) or rain >= 7.5:
        return "Heavy Rain", 150.0, "Heavy rain / severe weather surcharge (₹150) applied."
    if wind >= 45.0:
        return "Severe Weather", 150.0, "Severe wind weather surcharge (₹150) applied."
    if code in (51, 53, 55, 56, 57, 61, 63, 66, 80, 81) or rain > 0.0:
        return "Rainy", 100.0, "Rainy weather surcharge (₹100) applied for wet-road dispatch."
    if code in (2, 3, 45, 48):
        return "Cloudy", 0.0, "Normal weather — no extra weather surcharge."
    return "Sunny", 0.0, "Clear weather — no extra weather surcharge."


def surcharge_for_condition(condition: str) -> tuple[str, float, str]:
    cond = (condition or "Normal").strip()
    if cond in ("Severe Weather", "Thunderstorm", "Heavy Rain"):
        return cond, 150.0, f"{cond} surcharge (₹150) applied (Demo Mode)."
    if cond == "Rainy":
        return "Rainy", 100.0, "Rainy weather surcharge (₹100) applied (Demo Mode)."
    if cond in ("Cloudy", "Sunny", "Normal"):
        return cond, 0.0, "Normal weather — no extra weather surcharge (Demo Mode)."
    return "Normal", 0.0, "Normal weather — no extra weather surcharge."


def get_demo_settings(db) -> dict[str, Any]:
    snap = db.collection("demo_weather_settings").document("global").get()
    if not snap.exists:
        return {"enabled": False, "simulatedWeather": "Normal", "simulatedHours": 0, "simulatedSurcharge": 0.0}
    data = snap.to_dict() or {}
    return {
        "enabled": bool(data.get("enabled")),
        "simulatedWeather": data.get("simulatedWeather") or "Normal",
        "simulatedHours": int(data.get("simulatedHours") or 0),
        "simulatedSurcharge": float(data.get("simulatedSurcharge") or 0.0),
    }


def fetch_open_meteo(lat: float, lng: float) -> dict[str, Any]:
    resp = httpx.get(
        OPEN_METEO_URL,
        params={
            "latitude": lat,
            "longitude": lng,
            "current": "temperature_2m,relative_humidity_2m,rain,weather_code,wind_speed_10m",
            "timezone": "Asia/Kolkata",
        },
        timeout=8.0,
    )
    resp.raise_for_status()
    payload = resp.json()
    cur = payload.get("current") or {}
    cond, surcharge, reason = classify_weather(
        cur.get("weather_code"),
        cur.get("rain", 0.0),
        cur.get("wind_speed_10m", 0.0),
    )
    return {
        "weatherCondition": cond,
        "temperature": float(cur.get("temperature_2m") or 0.0),
        "humidity": float(cur.get("relative_humidity_2m") or 0.0),
        "rainfall": float(cur.get("rain") or 0.0),
        "windSpeed": float(cur.get("wind_speed_10m") or 0.0),
        "surcharge": surcharge,
        "reason": reason,
        "timezone": "Asia/Kolkata",
        "updatedAtIso": datetime.now(timezone.utc).isoformat(),
        "demoMode": False,
        "fallback": False,
    }


def get_weather_for_location(db, uid: str, lat: float, lng: float, save_log: bool = True) -> dict[str, Any]:
    demo = get_demo_settings(db)
    if demo.get("enabled"):
        cond, surcharge, reason = surcharge_for_condition(demo.get("simulatedWeather", "Normal"))
        result = {
            "weatherCondition": cond,
            "temperature": 26.0 if cond in ("Rainy", "Heavy Rain", "Thunderstorm") else 32.0,
            "humidity": 88.0 if surcharge > 0 else 58.0,
            "rainfall": 12.0 if surcharge == 150.0 else (3.5 if surcharge == 100.0 else 0.0),
            "windSpeed": 48.0 if cond in ("Thunderstorm", "Severe Weather") else 12.0,
            "surcharge": surcharge,
            "reason": reason,
            "timezone": "Asia/Kolkata",
            "updatedAtIso": datetime.now(timezone.utc).isoformat(),
            "demoMode": True,
            "simulatedHours": demo.get("simulatedHours", 0),
            "fallback": False,
        }
    else:
        try:
            result = fetch_open_meteo(lat, lng)
        except Exception:
            result = {
                "weatherCondition": "Sunny",
                "temperature": 31.0,
                "humidity": 60.0,
                "rainfall": 0.0,
                "windSpeed": 10.0,
                "surcharge": 0.0,
                "reason": "Weather service temporarily unavailable — standard pricing applied.",
                "timezone": "Asia/Kolkata",
                "updatedAtIso": datetime.now(timezone.utc).isoformat(),
                "demoMode": False,
                "fallback": True,
            }

    if save_log and uid:
        db.collection("weather_logs").document().set({
            "customerId": uid,
            "latitude": float(lat),
            "longitude": float(lng),
            "weatherCondition": result["weatherCondition"],
            "temperature": result["temperature"],
            "rainfall": result["rainfall"],
            "surcharge": result["surcharge"],
            "demoMode": result["demoMode"],
            "updatedAt": fb_firestore.SERVER_TIMESTAMP,
        })
    return result


def _ts_to_epoch(val: Any) -> float | None:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, datetime):
        dt = val if val.tzinfo else val.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    if hasattr(val, "timestamp"):
        return float(val.timestamp())
    return None


def start_online_session(db, uid: str, now_dt: datetime | None = None) -> dict[str, Any]:
    now = now_dt or datetime.now(timezone.utc)
    mech_ref = db.collection("mechanics").document(uid)
    mech_snap = mech_ref.get()
    mech = mech_snap.to_dict() if mech_snap.exists else {}
    existing_id = mech.get("activeSessionId")
    if existing_id:
        s_snap = db.collection("mechanic_online_sessions").document(existing_id).get()
        if s_snap.exists and (s_snap.to_dict() or {}).get("status") == "active":
            return {"sessionId": existing_id, "alreadyActive": True}

    sess_ref = db.collection("mechanic_online_sessions").document()
    sess_ref.set({
        "mechanicId": uid,
        "startTime": now,
        "endTime": None,
        "duration": 0,
        "status": "active",
        "awardedPeriods": 0,
        "rewardAwarded": False,
        "isDemo": False,
    })
    mech_ref.set({"activeSessionId": sess_ref.id, "onlineStartedAt": now}, merge=True)
    return {"sessionId": sess_ref.id, "alreadyActive": False}


def sync_online_session_rewards(db, uid: str, now_dt: datetime | None = None) -> dict[str, Any]:
    """Check continuous online duration and atomically award 100 points per completed 24h period."""
    now = now_dt or datetime.now(timezone.utc)
    mech_ref = db.collection("mechanics").document(uid)
    m_snap = mech_ref.get()
    if not m_snap.exists:
        return {"awarded": 0, "durationSeconds": 0}
    mech = m_snap.to_dict() or {}
    session_id = mech.get("activeSessionId")
    if not (mech.get("isOnline") or mech.get("available")) or not session_id:
        return {"awarded": 0, "durationSeconds": 0}

    sess_ref = db.collection("mechanic_online_sessions").document(session_id)
    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        s_snap = sess_ref.get(transaction=tx)
        w_snap = wallet_ref.get(transaction=tx)
        if not s_snap.exists:
            return {"awarded": 0, "durationSeconds": 0}
        sess = s_snap.to_dict() or {}
        if sess.get("status") != "active":
            return {"awarded": 0, "durationSeconds": int(sess.get("duration") or 0)}

        start_ts = _ts_to_epoch(sess.get("startTime")) or now.timestamp()
        elapsed = max(0, int(now.timestamp() - start_ts))
        completed_periods = elapsed // SECONDS_PER_24H
        prev_periods = int(sess.get("awardedPeriods") or 0)
        new_periods = max(0, completed_periods - prev_periods)
        new_points = new_periods * POINTS_PER_24H

        tx.update(sess_ref, {
            "duration": elapsed,
            "awardedPeriods": prev_periods + new_periods,
            "rewardAwarded": (prev_periods + new_periods) > 0,
        })

        if new_points > 0:
            w_data = w_snap.to_dict() if w_snap.exists else {}
            cur_pts = int(w_data.get("rewardPoints") or 0)
            tx.set(wallet_ref, {
                "mechanicId": uid,
                "rewardPoints": cur_pts + new_points,
                "updatedAt": fb_firestore.SERVER_TIMESTAMP,
            }, merge=True)
            for p_idx in range(prev_periods + 1, prev_periods + new_periods + 1):
                rw_ref = db.collection("mechanic_rewards").document(f"{session_id}_{p_idx}")
                tx.set(rw_ref, {
                    "mechanicId": uid,
                    "points": POINTS_PER_24H,
                    "rewardType": "continuous_24h_online",
                    "sessionId": session_id,
                    "periodIndex": p_idx,
                    "isDemo": False,
                    "createdAt": fb_firestore.SERVER_TIMESTAMP,
                })
        return {"awarded": new_points, "durationSeconds": elapsed, "completedPeriods": prev_periods + new_periods}

    res = _txn(transaction)
    if res.get("awarded", 0) > 0:
        notify_user(
            db,
            uid,
            "24-Hour Online Reward Earned!",
            f"You stayed online for 24 continuous hours and earned +{res['awarded']} reward points.",
            kind="reward",
        )
    return res


def end_online_session(db, uid: str, now_dt: datetime | None = None) -> dict[str, Any]:
    now = now_dt or datetime.now(timezone.utc)
    sync_online_session_rewards(db, uid, now_dt=now)
    mech_ref = db.collection("mechanics").document(uid)
    m_snap = mech_ref.get()
    mech = m_snap.to_dict() if m_snap.exists else {}
    session_id = mech.get("activeSessionId")
    duration = 0
    if session_id:
        sess_ref = db.collection("mechanic_online_sessions").document(session_id)
        s_snap = sess_ref.get()
        if s_snap.exists:
            s_data = s_snap.to_dict() or {}
            start_ts = _ts_to_epoch(s_data.get("startTime")) or now.timestamp()
            duration = max(0, int(now.timestamp() - start_ts))
            sess_ref.update({"status": "ended", "endTime": now, "duration": duration})
    mech_ref.set({"activeSessionId": None, "onlineStartedAt": None}, merge=True)
    return {"ended": True, "durationSeconds": duration}


def redeem_reward_points(db, uid: str) -> dict[str, Any]:
    """Redeem 500 real mechanic reward points for ₹100 virtual wallet credit."""
    require_role(db, uid, {"mechanic"})
    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = wallet_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(400, "Wallet not initialized.")
        wallet = snap.to_dict() or {}
        pts = int(wallet.get("rewardPoints") or 0)
        if pts < REDEEM_POINTS_COST:
            raise CommerceError(400, f"At least {REDEEM_POINTS_COST} reward points are required to redeem ₹{REDEEM_RUPEES_VALUE:.0f}.")

        new_pts = pts - REDEEM_POINTS_COST
        new_bal = round(_money(wallet.get("balance")) + REDEEM_RUPEES_VALUE, 2)
        now = fb_firestore.SERVER_TIMESTAMP
        tx.set(wallet_ref, {
            "rewardPoints": new_pts,
            "balance": new_bal,
            "updatedAt": now,
        }, merge=True)
        red_ref = db.collection("mechanic_redemptions").document()
        tx.set(red_ref, {
            "mechanicId": uid,
            "pointsDeducted": REDEEM_POINTS_COST,
            "cashAmount": REDEEM_RUPEES_VALUE,
            "status": "completed",
            "isDemo": False,
            "createdAt": now,
        })
        tx.set(db.collection("walletTransactions").document(), {
            "mechanicId": uid,
            "type": "reward_redemption",
            "status": "completed",
            "amount": REDEEM_RUPEES_VALUE,
            "demoMode": True,
            "note": f"Redeemed {REDEEM_POINTS_COST} reward points",
            "createdAt": now,
        })
        return {"redeemed": True, "pointsDeducted": REDEEM_POINTS_COST, "cashAmount": REDEEM_RUPEES_VALUE, "remainingPoints": new_pts}

    res = _txn(transaction)
    notify_user(db, uid, "Reward Points Redeemed", f"Redeemed 500 points for ₹{REDEEM_RUPEES_VALUE:.0f} wallet credit.", kind="redemption")
    return res


def update_demo_weather_settings(db, admin_uid: str, enabled: bool, simulated_weather: str, simulated_hours: int) -> dict[str, Any]:
    require_role(db, admin_uid, {"admin"})
    cond, surcharge, reason = surcharge_for_condition(simulated_weather)
    data = {
        "enabled": bool(enabled),
        "simulatedWeather": cond,
        "simulatedHours": max(0, int(simulated_hours or 0)),
        "simulatedSurcharge": surcharge if enabled else 0.0,
        "reason": reason,
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }
    db.collection("demo_weather_settings").document("global").set(data, merge=True)
    return data


def admin_demo_reward_action(db, admin_uid: str, mechanic_id: str, action: str) -> dict[str, Any]:
    """Admin-only demo reward simulator; strictly uses demoRewardPoints and never touches real funds."""
    require_role(db, admin_uid, {"admin"})
    if action not in ("simulate_24h", "simulate_5x24h", "test_redeem", "reset"):
        raise CommerceError(400, "Invalid demo reward action.")
    wallet_ref = db.collection("wallets").document(mechanic_id)
    now = fb_firestore.SERVER_TIMESTAMP

    if action == "reset":
        wallet_ref.set({"demoRewardPoints": 0, "demoRedeemedCash": 0.0, "updatedAt": now}, merge=True)
        db.collection("demo_weather_settings").document("global").set({
            "enabled": False, "simulatedWeather": "Normal", "simulatedHours": 0, "simulatedSurcharge": 0.0, "updatedAt": now,
        }, merge=True)
        return {"reset": True, "demoRewardPoints": 0}

    snap = wallet_ref.get()
    wallet = snap.to_dict() if snap.exists else {}
    cur_demo_pts = int(wallet.get("demoRewardPoints") or 0)

    if action in ("simulate_24h", "simulate_5x24h"):
        sessions = 1 if action == "simulate_24h" else 5
        pts = sessions * POINTS_PER_24H
        wallet_ref.set({"mechanicId": mechanic_id, "demoRewardPoints": cur_demo_pts + pts, "updatedAt": now}, merge=True)
        db.collection("mechanic_rewards").document().set({
            "mechanicId": mechanic_id,
            "points": pts,
            "rewardType": f"demo_{sessions}x24h_simulation",
            "sessionId": f"demo_sim_{sessions}",
            "isDemo": True,
            "createdAt": now,
        })
        return {"simulated": True, "addedDemoPoints": pts, "demoRewardPoints": cur_demo_pts + pts}

    # test_redeem: strictly deducts demoRewardPoints & logs isDemo=True (never credits real wallet/payouts)
    if cur_demo_pts < REDEEM_POINTS_COST:
        raise CommerceError(400, f"Need at least {REDEEM_POINTS_COST} demo points to test redemption.")
    wallet_ref.set({
        "demoRewardPoints": cur_demo_pts - REDEEM_POINTS_COST,
        "demoRedeemedCash": round(_money(wallet.get("demoRedeemedCash")) + REDEEM_RUPEES_VALUE, 2),
        "updatedAt": now,
    }, merge=True)
    db.collection("mechanic_redemptions").document().set({
        "mechanicId": mechanic_id,
        "pointsDeducted": REDEEM_POINTS_COST,
        "cashAmount": REDEEM_RUPEES_VALUE,
        "status": "demo_simulated",
        "isDemo": True,
        "createdAt": now,
    })
    return {"demoRedeemed": True, "demoRewardPoints": cur_demo_pts - REDEEM_POINTS_COST, "demoCash": REDEEM_RUPEES_VALUE}
