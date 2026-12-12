from __future__ import annotations

import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from commerce import CommerceError, prepare_service_order, record_failed_payment, record_failed_registration, request_withdrawal, review_withdrawal, verify_booking_payment, verify_registration_payment, verify_service_otp, create_registration_order, require_role, issue_booking_otp, save_bank_details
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
    firebase_svc.ensure_demo_mechanics()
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
    allow_methods=["GET", "POST", "OPTIONS"],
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
