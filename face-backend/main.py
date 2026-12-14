from __future__ import annotations

import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from commerce import (
    CommerceError,
    create_registration_order,
    ensure_mechanic_wallet,
    issue_booking_otp,
    prepare_service_order,
    record_failed_payment,
    record_failed_registration,
    request_withdrawal,
    require_role,
    review_withdrawal,
    save_bank_details,
    simulate_booking_payment,
    verify_booking_payment,
    verify_registration_payment,
    verify_service_otp,
)
from operations import (
    add_booking_photos,
    cancel_sos,
    create_booking,
    delete_service_zone,
    list_service_zones,
    mark_notifications_read,
    query_nearby_mechanics,
    resolve_sos,
    save_fcm_token,
    set_booking_quote,
    set_mechanic_presence,
    trigger_sos,
    update_booking_progress,
    update_booking_status,
    update_live_location,
    update_mechanic_location,
    upsert_service_zone,
)
from weather_rewards import (
    admin_demo_reward_action,
    get_weather_for_location,
    redeem_reward_points,
    sync_online_session_rewards,
    update_demo_weather_settings,
)
from face_engine import FaceEngine, FaceProcessingError
from firebase_service import FirebaseService

_LAST_VERIFY_TS: dict[str, float] = {}

load_dotenv()

FACE_MATCH_THRESHOLD = float(os.getenv("FACE_MATCH_THRESHOLD", "0.42"))
DUPLICATE_FACE_THRESHOLD = float(os.getenv("DUPLICATE_FACE_THRESHOLD", "0.52"))
MAX_LOGIN_ATTEMPTS = int(os.getenv("MAX_LOGIN_ATTEMPTS", "5"))
LOCKOUT_MINUTES = int(os.getenv("LOCKOUT_MINUTES", "15"))

face_engine: FaceEngine | None = None
firebase_svc: FirebaseService | None = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global face_engine, firebase_svc
    face_engine = FaceEngine()
    firebase_svc = FirebaseService()
    list_service_zones(firebase_svc.db)
    yield


app = FastAPI(title="SpotMechanic Face Auth API", version="1.0.0", lifespan=lifespan)

origins = [
    o.strip().rstrip("/")
    for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    if o.strip() and o.strip() != "*"
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


class RegisterFaceRequest(BaseModel):
    frames: list[str] = Field(..., min_length=3, max_length=5)
    consent: bool


class VerifyFaceRequest(BaseModel):
    front_frame: str
    turn_frame: str
    turn_right_frame: str | None = None


class RecoveryRequest(BaseModel):
    note: str = ""


def _auth_mechanic(authorization: str | None) -> str:
    if firebase_svc is None:
        raise HTTPException(status_code=503, detail="Backend not initialized.")
    try:
        decoded = firebase_svc.verify_token(authorization)
        uid = decoded["uid"]
        firebase_svc.require_mechanic(uid)
        return uid
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@app.get("/health")
def health():
    return {
        "ok": True,
        "engineReady": face_engine is not None,
        "firebaseReady": firebase_svc is not None,
    }


@app.get("/api/face/status")
def face_status(authorization: str | None = Header(default=None)):
    uid = _auth_mechanic(authorization)
    mech = firebase_svc.get_mechanic_doc(uid)
    return {
        "enrolled": firebase_svc.has_face_template(uid),
        "approved": bool(mech.get("approved")),
        "adminVerified": bool(mech.get("faceVerified")),
        "manualReviewRequested": bool(mech.get("manualReviewRequested")),
        "faceVerifiedAt": mech.get("faceVerifiedAt").isoformat() if hasattr(mech.get("faceVerifiedAt"), "isoformat") else None,
        "faceConsentAt": mech.get("faceConsentAt").isoformat() if hasattr(mech.get("faceConsentAt"), "isoformat") else None,
    }


@app.post("/api/face/register")
def register_face(body: RegisterFaceRequest, authorization: str | None = Header(default=None)):
    uid = _auth_mechanic(authorization)
    if not body.consent:
        raise HTTPException(status_code=400, detail="Biometric consent is required.")
    if firebase_svc.has_face_template(uid):
        raise HTTPException(status_code=409, detail="Face is already registered for this mechanic.")

    try:
        embedding = face_engine.register_from_frames(body.frames)
    except FaceProcessingError as exc:
        firebase_svc.log_event(uid, "register", False, None, str(exc))
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    dup_uid = firebase_svc.find_duplicate_face(embedding, exclude_uid=uid, threshold=DUPLICATE_FACE_THRESHOLD)
    if dup_uid:
        firebase_svc.log_event(uid, "register", False, None, f"Duplicate face detected (matches {dup_uid}).")
        raise HTTPException(
            status_code=409,
            detail="This face is already registered to another mechanic account.",
        )

    firebase_svc.save_face_template(uid, embedding)
    firebase_svc.log_event(uid, "register", True, 1.0, "Mechanic face registered.")
    return {"registered": True}


@app.post("/api/face/verify")
def verify_face(body: VerifyFaceRequest, authorization: str | None = Header(default=None)):
    uid = _auth_mechanic(authorization)

    now_mono = time.monotonic()
    if now_mono - _LAST_VERIFY_TS.get(uid, 0.0) < 0.8:
        raise HTTPException(status_code=429, detail="Please wait a moment before scanning again.")
    _LAST_VERIFY_TS[uid] = now_mono

    stored_embedding = firebase_svc.get_face_template(uid)
    if not stored_embedding:
        raise HTTPException(status_code=412, detail="No registered face found. Please complete face registration.")

    try:
        matched, confidence, reason = face_engine.verify_live_frames(
            body.front_frame,
            body.turn_frame,
            stored_embedding,
            threshold=FACE_MATCH_THRESHOLD,
            turn_right_b64=body.turn_right_frame,
        )
    except FaceProcessingError as exc:
        firebase_svc.record_verify_attempt(uid, False, None, str(exc))
        return {
            "verified": False,
            "confidence": 0.0,
            "reason": str(exc),
        }

    firebase_svc.record_verify_attempt(uid, matched, confidence, reason)
    return {
        "verified": matched,
        "confidence": round(confidence, 4),
        "reason": reason,
    }


@app.post("/api/face/delete")
def delete_face(authorization: str | None = Header(default=None)):
    uid = _auth_mechanic(authorization)
    firebase_svc.delete_face_template(uid)
    return {"deleted": True}


@app.post("/api/admin/face/{mechanic_uid}/reset")
def admin_reset_face(mechanic_uid: str, authorization: str | None = Header(default=None)):
    admin_uid = _uid(authorization)
    _commerce(lambda: require_role(firebase_svc.db, admin_uid, {"admin"}))
    firebase_svc.delete_face_template(mechanic_uid)
    firebase_svc.log_event(mechanic_uid, "admin_reset", True, None, f"Reset by admin {admin_uid}")
    return {"reset": True}


@app.post("/api/face/recovery-request")
def request_recovery(body: RecoveryRequest, authorization: str | None = Header(default=None)):
    uid = _auth_mechanic(authorization)
    firebase_svc.request_recovery(uid, body.note)
    return {"requested": True}


class CreateOrderRequest(BaseModel):
    bookingId: str


class VerifyPaymentRequest(BaseModel):
    bookingId: str
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str


class VerifyRegistrationRequest(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str


class VerifyOtpRequest(BaseModel):
    bookingId: str
    otp: str = Field(..., min_length=6, max_length=6)


class BankDetailsRequest(BaseModel):
    accountHolder: str
    accountNumber: str
    bankName: str
    ifsc: str


class WithdrawRequest(BaseModel):
    amount: float
    accountHolder: str = ""
    accountNumber: str = ""
    bankName: str = ""
    ifsc: str = ""


class FailedPaymentRequest(BaseModel):
    bookingId: str = ""
    orderId: str = ""
    reason: str = ""


class ReviewWithdrawalRequest(BaseModel):
    reason: str = ""


class SimulatePaymentRequest(BaseModel):
    bookingId: str
    outcome: str = "success"


class CreateBookingRequest(BaseModel):
    mechanicId: str
    vehicle: str = "bike"
    service: str = "puncture"
    note: str = ""
    priority: str = "normal"
    scheduledAt: str = ""
    customerAddress: str = ""
    customerLocation: dict
    damagePhotos: list[str] = Field(default_factory=list)


class BookingStatusRequest(BaseModel):
    status: str
    reason: str = ""


class BookingQuoteRequest(BaseModel):
    quote: float


class BookingProgressRequest(BaseModel):
    estimatedMins: int | None = None
    repairProgress: str = ""


class BookingPhotosRequest(BaseModel):
    kind: str
    photos: list[str]


class LiveLocationRequest(BaseModel):
    lat: float
    lng: float


class ServiceZoneRequest(BaseModel):
    id: str = ""
    name: str
    lat: float
    lng: float
    radiusKm: float = 15.0
    baseFare: float = 150.0
    perKmRate: float = 15.0
    active: bool = True


class TriggerSosRequest(BaseModel):
    bookingId: str
    lat: float | None = None
    lng: float | None = None
    note: str = ""


class ResolveSosRequest(BaseModel):
    note: str = ""


class MarkNotificationsRequest(BaseModel):
    ids: list[str] = Field(default_factory=list)


class FcmTokenRequest(BaseModel):
    token: str


class MechanicPresenceRequest(BaseModel):
    online: bool
    lat: float | None = None
    lng: float | None = None


class DemoWeatherRequest(BaseModel):
    enabled: bool = False
    simulatedWeather: str = "Normal"
    simulatedHours: int = 0


class DemoRewardRequest(BaseModel):
    mechanicId: str
    action: str


def _uid(authorization: str | None) -> str:
    if firebase_svc is None:
        raise HTTPException(status_code=503, detail="Backend not initialized.")
    try:
        return firebase_svc.verify_token(authorization)["uid"]
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


def _commerce(fn):
    try:
        return fn()
    except CommerceError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@app.post("/api/payment/create-order")
def create_payment_order(body: CreateOrderRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: prepare_service_order(firebase_svc.db, uid, body.bookingId))


@app.post("/api/payment/verify")
def verify_payment(body: VerifyPaymentRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: verify_booking_payment(
        firebase_svc.db, uid, body.bookingId,
        body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature,
    ))


@app.post("/api/payment/registration/create-order")
def create_registration(authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: create_registration_order(firebase_svc.db, uid))


@app.post("/api/payment/registration/verify")
def verify_registration(body: VerifyRegistrationRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: verify_registration_payment(
        firebase_svc.db, uid, body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature,
    ))


@app.post("/api/payment/failed")
def fail_payment(body: FailedPaymentRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: record_failed_payment(
        firebase_svc.db, uid, body.bookingId, body.orderId, body.reason,
    ))


@app.post("/api/payment/registration/failed")
def fail_registration(body: FailedPaymentRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: record_failed_registration(
        firebase_svc.db, uid, body.orderId, body.reason,
    ))


@app.post("/api/orders/issue-otp")
def issue_otp(body: CreateOrderRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: issue_booking_otp(firebase_svc.db, uid, body.bookingId))


@app.post("/api/orders/verify-otp")
def verify_otp(body: VerifyOtpRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: verify_service_otp(firebase_svc.db, uid, body.bookingId, body.otp))


@app.post("/api/wallet/bank-details")
def update_bank_details(body: BankDetailsRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: save_bank_details(firebase_svc.db, uid, body.model_dump()))


@app.post("/api/wallet/withdraw")
def withdraw(body: WithdrawRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: request_withdrawal(firebase_svc.db, uid, body.amount, body.model_dump()))


@app.post("/api/wallet/withdrawals/{withdrawal_id}/approve")
def approve_withdrawal(withdrawal_id: str, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: review_withdrawal(firebase_svc.db, uid, withdrawal_id, True))


@app.post("/api/wallet/withdrawals/{withdrawal_id}/reject")
def reject_withdrawal(withdrawal_id: str, body: ReviewWithdrawalRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: review_withdrawal(firebase_svc.db, uid, withdrawal_id, False, body.reason))


@app.post("/api/wallet/ensure")
def ensure_wallet(authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: ensure_mechanic_wallet(firebase_svc.db, uid))


@app.post("/api/payment/simulate")
def simulate_payment(body: SimulatePaymentRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: simulate_booking_payment(firebase_svc.db, uid, body.bookingId, body.outcome))


@app.post("/api/bookings")
def api_create_booking(body: CreateBookingRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: create_booking(firebase_svc.db, uid, body.model_dump()))


@app.post("/api/bookings/{booking_id}/status")
def api_update_booking_status(booking_id: str, body: BookingStatusRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: update_booking_status(firebase_svc.db, uid, booking_id, body.status, body.reason))


@app.post("/api/bookings/{booking_id}/quote")
def api_set_booking_quote(booking_id: str, body: BookingQuoteRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: set_booking_quote(firebase_svc.db, uid, booking_id, body.quote))


@app.post("/api/bookings/{booking_id}/progress")
def api_update_booking_progress(booking_id: str, body: BookingProgressRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: update_booking_progress(firebase_svc.db, uid, booking_id, body.estimatedMins, body.repairProgress))


@app.post("/api/bookings/{booking_id}/photos")
def api_add_booking_photos(booking_id: str, body: BookingPhotosRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: add_booking_photos(firebase_svc.db, uid, booking_id, body.kind, body.photos))


@app.post("/api/bookings/{booking_id}/location")
def api_update_live_location(booking_id: str, body: LiveLocationRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: update_live_location(firebase_svc.db, uid, booking_id, body.lat, body.lng))


@app.get("/api/zones")
def api_list_zones(authorization: str | None = Header(default=None)):
    _uid(authorization)
    return _commerce(lambda: {"zones": list_service_zones(firebase_svc.db)})


@app.post("/api/admin/zones")
def api_upsert_zone(body: ServiceZoneRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: upsert_service_zone(firebase_svc.db, uid, body.model_dump()))


@app.delete("/api/admin/zones/{zone_id}")
def api_delete_zone(zone_id: str, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: delete_service_zone(firebase_svc.db, uid, zone_id))


@app.post("/api/sos")
def api_trigger_sos(body: TriggerSosRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: trigger_sos(firebase_svc.db, uid, body.bookingId, body.lat, body.lng, body.note))


@app.post("/api/sos/{sos_id}/cancel")
def api_cancel_sos(sos_id: str, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: cancel_sos(firebase_svc.db, uid, sos_id))


@app.post("/api/sos/{sos_id}/resolve")
def api_resolve_sos(sos_id: str, body: ResolveSosRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: resolve_sos(firebase_svc.db, uid, sos_id, body.note))


@app.post("/api/notifications/read")
def api_mark_notifications_read(body: MarkNotificationsRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: mark_notifications_read(firebase_svc.db, uid, body.ids))


@app.post("/api/notifications/fcm-token")
def api_save_fcm_token(body: FcmTokenRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: save_fcm_token(firebase_svc.db, uid, body.token))


@app.post("/api/mechanic/presence")
def api_mechanic_presence(body: MechanicPresenceRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: set_mechanic_presence(firebase_svc.db, uid, body.online, body.lat, body.lng))


@app.post("/api/mechanic/location")
def api_mechanic_location(body: LiveLocationRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: update_mechanic_location(firebase_svc.db, uid, body.lat, body.lng))


@app.get("/api/mechanics/nearby")
def api_nearby_mechanics(
    lat: float,
    lng: float,
    radiusKm: float = 15.0,
    service: str = "",
    authorization: str | None = Header(default=None),
):
    _uid(authorization)
    return _commerce(lambda: {"mechanics": query_nearby_mechanics(firebase_svc.db, lat, lng, radiusKm, service)})


@app.get("/api/weather")
def api_get_weather(
    lat: float,
    lng: float,
    saveLog: bool = True,
    authorization: str | None = Header(default=None),
):
    uid = _uid(authorization)
    return _commerce(lambda: get_weather_for_location(firebase_svc.db, uid, lat, lng, save_log=saveLog))


@app.post("/api/mechanic/rewards/sync")
def api_sync_rewards(authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: sync_online_session_rewards(firebase_svc.db, uid))


@app.post("/api/mechanic/rewards/redeem")
def api_redeem_rewards(authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: redeem_reward_points(firebase_svc.db, uid))


@app.post("/api/admin/demo-weather")
def api_demo_weather(body: DemoWeatherRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: update_demo_weather_settings(
        firebase_svc.db, uid, body.enabled, body.simulatedWeather, body.simulatedHours,
    ))


@app.post("/api/admin/demo-reward")
def api_demo_reward(body: DemoRewardRequest, authorization: str | None = Header(default=None)):
    uid = _uid(authorization)
    return _commerce(lambda: admin_demo_reward_action(firebase_svc.db, uid, body.mechanicId, body.action))
