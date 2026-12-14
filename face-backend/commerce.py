"""Server-side payments, OTP, commission, and mechanic wallet rules.

Razorpay secret keys never leave this module. Amounts are calculated in paise
so the 15/85 split cannot drift, and each order can be settled only once.
"""

from __future__ import annotations

import hashlib
import hmac
import math
import os
import secrets
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
from firebase_admin import firestore as fb_firestore, messaging as fb_messaging

IST = ZoneInfo("Asia/Kolkata")
COMMISSION_PERCENT = 15
INITIAL_DEMO_WALLET_RUPEES = 1000.0
REGISTRATION_FEE_RUPEES = 500
MIN_WITHDRAWAL_RUPEES = 200
ACTIVE_STATUSES = ("accepted", "on_the_way", "arrived", "repairing")
OTP_ATTEMPT_LIMIT = 8


class CommerceError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def has_razorpay_keys() -> bool:
    if os.getenv("RAZORPAY_MODE", "test").strip().lower() != "test":
        raise CommerceError(400, "Only RAZORPAY_MODE=test is allowed.")
    key_id = os.getenv("RAZORPAY_KEY_ID", "").strip()
    key_secret = os.getenv("RAZORPAY_KEY_SECRET", "").strip()
    if key_id and not key_id.startswith("rzp_test_"):
        raise CommerceError(400, "Live Razorpay keys are blocked; only rzp_test_ keys are allowed.")
    return bool(key_id and key_secret)


def razorpay_keys() -> tuple[str, str]:
    if not has_razorpay_keys():
        raise CommerceError(500, "Razorpay test keys not configured on server.")
    return os.getenv("RAZORPAY_KEY_ID", "").strip(), os.getenv("RAZORPAY_KEY_SECRET", "").strip()


def notify_user(db, user_id: str, title: str, body: str, kind: str = "info", booking_id: str = "") -> None:
    """Write an in-app Firestore notification and best-effort FCM push if a token exists."""
    if not user_id:
        return
    try:
        db.collection("notifications").document().set({
            "userId": user_id,
            "title": title,
            "body": body,
            "kind": kind,
            "bookingId": booking_id,
            "demoMode": True,
            "read": False,
            "createdAt": fb_firestore.SERVER_TIMESTAMP,
        })
        tok_snap = db.collection("fcmTokens").document(user_id).get()
        token = (tok_snap.to_dict() or {}).get("token") if tok_snap.exists else None
        if token:
            fb_messaging.send(fb_messaging.Message(
                notification=fb_messaging.Notification(title=title, body=body),
                data={"kind": kind, "bookingId": booking_id},
                token=token,
            ))
    except Exception:
        pass


def notify_admins(db, title: str, body: str, kind: str = "alert", booking_id: str = "") -> None:
    try:
        for snap in db.collection("users").where("role", "==", "admin").stream():
            notify_user(db, snap.id, title, body, kind=kind, booking_id=booking_id)
    except Exception:
        pass


def payment_signature(secret: str, order_id: str, payment_id: str) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        f"{order_id}|{payment_id}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def signatures_match(secret: str, order_id: str, payment_id: str, signature: str) -> bool:
    if not signature:
        return False
    expected = payment_signature(secret, order_id, payment_id)
    return hmac.compare_digest(expected, signature)


def split_commission(amount_rupees: float) -> dict:
    """15% platform commission, 85% mechanic. Example: ₹1000 → ₹150 + ₹850."""
    paise = int(round(float(amount_rupees) * 100))
    if paise <= 0:
        raise CommerceError(400, "Amount must be greater than zero.")
    admin_paise = (paise * COMMISSION_PERCENT) // 100
    mechanic_paise = paise - admin_paise
    return {
        "amount": paise / 100,
        "commission": admin_paise / 100,
        "mechanicEarning": mechanic_paise / 100,
    }


def is_withdrawal_day(now: datetime) -> bool:
    local = now.astimezone(IST) if now.tzinfo else now.replace(tzinfo=IST)
    return local.weekday() == 1  # Tuesday


def valid_ifsc(code: str) -> bool:
    import re
    return bool(re.fullmatch(r"[A-Z]{4}0[A-Z0-9]{6}", (code or "").strip().upper()))


def normalize_bank(account_holder: str, account_number: str, bank_name: str, ifsc: str) -> dict:
    holder = (account_holder or "").strip()
    number = "".join(ch for ch in (account_number or "") if ch.isdigit())
    bank = (bank_name or "").strip()
    code = (ifsc or "").strip().upper()
    if len(holder) < 3:
        raise CommerceError(400, "Enter the bank account holder name.")
    if not (9 <= len(number) <= 18):
        raise CommerceError(400, "Enter a valid bank account number.")
    if len(bank) < 2:
        raise CommerceError(400, "Enter the bank name.")
    if not valid_ifsc(code):
        raise CommerceError(400, "Enter a valid IFSC code.")
    return {
        "accountHolder": holder,
        "accountNumber": number,
        "maskedAccount": f"****{number[-4:]}",
        "bankName": bank,
        "ifsc": code,
    }


def withdrawal_error(amount_rupees: float, balance: float, now: datetime) -> str | None:
    if not is_withdrawal_day(now):
        return "Withdrawals are available only on Tuesdays."
    if float(balance) <= MIN_WITHDRAWAL_RUPEES:
        return f"Balance must be greater than ₹{MIN_WITHDRAWAL_RUPEES} to withdraw."
    if float(amount_rupees) < MIN_WITHDRAWAL_RUPEES:
        return f"Minimum withdrawal is ₹{MIN_WITHDRAWAL_RUPEES}."
    if float(amount_rupees) > float(balance):
        return "Withdrawal amount is higher than the wallet balance."
    return None


def generate_otp_candidate() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def pick_unused_otp(existing_codes: set[str], candidates: list[str]) -> str:
    for code in candidates:
        if code not in existing_codes and len(code) == 6 and code.isdigit():
            return code
    raise CommerceError(500, "Could not allocate a unique OTP.")


def create_razorpay_order(amount_rupees: float, receipt: str) -> dict:
    key_id, key_secret = razorpay_keys()
    paise = int(round(float(amount_rupees) * 100))
    if paise < 100:
        raise CommerceError(400, "Amount is too small for Razorpay.")
    resp = httpx.post(
        "https://api.razorpay.com/v1/orders",
        auth=(key_id, key_secret),
        json={"amount": paise, "currency": "INR", "receipt": receipt[:40]},
        timeout=15.0,
    )
    if resp.status_code >= 400:
        raise CommerceError(502, "Razorpay could not create the test order.")
    order = resp.json()
    return {"orderId": order["id"], "amount": paise, "keyId": key_id}


def _user(db, uid: str) -> dict:
    snap = db.collection("users").document(uid).get()
    if not snap.exists:
        raise CommerceError(403, "User profile not found.")
    data = snap.to_dict() or {}
    if data.get("blocked"):
        raise CommerceError(403, "This account has been blocked.")
    return data


def require_role(db, uid: str, roles: set[str]) -> dict:
    data = _user(db, uid)
    if data.get("role") not in roles:
        raise CommerceError(403, "You cannot perform this action.")
    return data


def _money(value) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def verify_booking_payment(db, uid: str, booking_id: str, order_id: str, payment_id: str, signature: str) -> dict:
    _, key_secret = razorpay_keys()
    if not signatures_match(key_secret, order_id, payment_id, signature):
        raise CommerceError(400, "Invalid payment signature.")
    require_role(db, uid, {"customer"})

    booking_ref = db.collection("bookings").document(booking_id)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = booking_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(404, "Booking not found.")
        booking = snap.to_dict() or {}
        if booking.get("customerId") != uid:
            raise CommerceError(403, "Not your booking.")
        mech_snap = db.collection("mechanics").document(booking.get("mechanicId", "")).get()
        if mech_snap.exists and (mech_snap.to_dict() or {}).get("isDemo"):
            raise CommerceError(400, "Demo mechanics cannot receive real payments.")
        if booking.get("orderId") != order_id:
            raise CommerceError(400, "Payment does not match this booking.")
        if booking.get("paymentStatus") == "paid":
            if booking.get("paymentId") == payment_id:
                return {"paid": True, "already": True, "receipt": booking.get("receipt")}
            raise CommerceError(409, "Already paid.")

        amount = _money(booking.get("quote"))
        if amount <= 0:
            raise CommerceError(400, "Booking not payable yet.")
        status = booking.get("status")
        otp_verified = booking.get("otpStatus") == "verified"
        post_service = status == "completed" and not booking.get("settled")
        if status not in ACTIVE_STATUSES and not post_service:
            raise CommerceError(400, "Booking not payable yet.")

        wallet_current = {}
        if post_service and booking.get("mechanicId"):
            wallet_snap = db.collection("wallets").document(booking["mechanicId"]).get(transaction=tx)
            wallet_current = wallet_snap.to_dict() if wallet_snap.exists else {}

        candidates = [generate_otp_candidate() for _ in range(12)]
        used_refs = [db.collection("usedOtps").document(code) for code in candidates]
        used_snaps = [ref.get(transaction=tx) for ref in used_refs] if not post_service else []
        code = None
        if not post_service:
            taken = {ref.id for ref, s in zip(used_refs, used_snaps) if s.exists}
            code = pick_unused_otp(taken, candidates)

        now = fb_firestore.SERVER_TIMESTAMP
        receipt = f"RCPT-{booking_id[:6].upper()}"
        booking_update = {
            "paymentStatus": "paid",
            "paymentId": payment_id,
            "receipt": receipt,
            "paidAt": now,
            "otpAttempts": 0,
        }
        if post_service:
            shares = split_commission(amount)
            booking_update.update({
                "settled": True,
                "commission": shares["commission"],
                "mechanicEarning": shares["mechanicEarning"],
                "otpStatus": "verified" if otp_verified else "legacy",
                "settledAt": now,
            })
        else:
            booking_update["otpStatus"] = "issued"

        tx.update(booking_ref, booking_update)
        tx.set(db.collection("payments").document(payment_id), {
            "bookingId": booking_id,
            "customerId": booking.get("customerId"),
            "mechanicId": booking.get("mechanicId"),
            "amount": amount,
            "status": "paid",
            "type": "service",
            "orderId": order_id,
            "receipt": receipt,
            "testMode": True,
            "createdAt": now,
            **({"commission": booking_update["commission"], "mechanicEarning": booking_update["mechanicEarning"], "settled": True} if post_service else {"settled": False}),
        })
        if code:
            chosen = used_refs[candidates.index(code)]
            tx.set(chosen, {"bookingId": booking_id, "createdAt": now})
            tx.set(db.collection("orderOtps").document(booking_id), {
                "code": code,
                "customerId": booking.get("customerId"),
                "mechanicId": booking.get("mechanicId"),
                "used": False,
                "createdAt": now,
            })
        if post_service:
            _credit_wallet(
                tx, db, booking.get("mechanicId"),
                booking_update["mechanicEarning"], booking_update["commission"],
                booking_id, "Service earning (85%)", wallet_current,
            )
        return {
            "paid": True,
            "receipt": receipt,
            "otpIssued": bool(code),
            "customerId": booking.get("customerId"),
            "mechanicId": booking.get("mechanicId"),
            "amount": amount,
            "mechanicEarning": booking_update.get("mechanicEarning"),
        }

    res = _txn(transaction)
    if res.get("paid") and not res.get("already"):
        notify_user(db, res.get("customerId", ""), "Demo Payment Successful", f"₹{res['amount']:.0f} test payment verified ({res['receipt']}).", kind="payment", booking_id=booking_id)
        if res.get("mechanicEarning"):
            notify_user(db, res.get("mechanicId", ""), "Demo Earning Credited", f"₹{res['mechanicEarning']:.0f} (85%) added to your demo wallet.", kind="payment", booking_id=booking_id)
    return {"paid": True, "receipt": res["receipt"], "otpIssued": res.get("otpIssued", False), "already": res.get("already", False)}


def issue_booking_otp(db, uid: str, booking_id: str) -> dict:
    booking_ref = db.collection("bookings").document(booking_id)
    otp_ref = db.collection("orderOtps").document(booking_id)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = booking_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(404, "Booking not found.")
        booking = snap.to_dict() or {}
        if uid not in (booking.get("customerId"), booking.get("mechanicId")):
            raise CommerceError(403, "Not authorized for this booking.")
        if booking.get("status") not in ACTIVE_STATUSES:
            return {"otpIssued": False}
        if otp_ref.get(transaction=tx).exists:
            return {"otpIssued": True, "already": True}

        candidates = [generate_otp_candidate() for _ in range(12)]
        used_refs = [db.collection("usedOtps").document(code) for code in candidates]
        used_snaps = [ref.get(transaction=tx) for ref in used_refs]
        taken = {ref.id for ref, s in zip(used_refs, used_snaps) if s.exists}
        code = pick_unused_otp(taken, candidates)
        now = fb_firestore.SERVER_TIMESTAMP
        chosen = used_refs[candidates.index(code)]
        tx.set(chosen, {"bookingId": booking_id, "createdAt": now})
        tx.set(otp_ref, {
            "code": code,
            "customerId": booking.get("customerId"),
            "mechanicId": booking.get("mechanicId"),
            "used": False,
            "createdAt": now,
        })
        tx.update(booking_ref, {"otpStatus": "issued", "otpAttempts": 0})
        return {"otpIssued": True, "customerId": booking.get("customerId")}

    res = _txn(transaction)
    if res.get("otpIssued") and not res.get("already"):
        notify_user(db, res.get("customerId", ""), "Service OTP Issued", "Your unique 6-digit service OTP is ready in Bookings.", kind="otp", booking_id=booking_id)
    return {"otpIssued": res.get("otpIssued", False), "already": res.get("already", False)}


def save_bank_details(db, uid: str, bank: dict) -> dict:
    require_role(db, uid, {"mechanic"})
    details = normalize_bank(bank.get("accountHolder", ""), bank.get("accountNumber", ""), bank.get("bankName", ""), bank.get("ifsc", ""))
    db.collection("wallets").document(uid).set({
        "bankDetails": details,
        "maskedAccount": details["maskedAccount"],
        "bankName": details["bankName"],
        "ifsc": details["ifsc"],
        "accountHolder": details["accountHolder"],
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return {"saved": True, "maskedAccount": details["maskedAccount"]}


def verify_service_otp(db, uid: str, booking_id: str, otp: str) -> dict:
    require_role(db, uid, {"mechanic"})
    code = "".join(ch for ch in (otp or "") if ch.isdigit())
    if len(code) != 6:
        raise CommerceError(400, "Enter the 6-digit OTP.")

    booking_ref = db.collection("bookings").document(booking_id)
    otp_ref = db.collection("orderOtps").document(booking_id)
    mech_ref = db.collection("mechanics").document(uid)
    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        # Firestore requires ALL reads in a transaction before ANY write.
        snap = booking_ref.get(transaction=tx)
        otp_snap = otp_ref.get(transaction=tx)
        mech_snap = mech_ref.get(transaction=tx)
        wallet_snap = wallet_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(404, "Booking not found.")
        booking = snap.to_dict() or {}
        if booking.get("mechanicId") != uid:
            raise CommerceError(403, "Not your job.")
        if booking.get("otpStatus") == "verified" or booking.get("status") == "completed":
            raise CommerceError(409, "Service already verified and completed.")
        if booking.get("status") not in ("arrived", "repairing"):
            raise CommerceError(400, "Mark as Arrived or Repairing before entering the customer OTP.")
        if int(booking.get("otpAttempts") or 0) >= OTP_ATTEMPT_LIMIT:
            raise CommerceError(429, "Too many incorrect OTP attempts.")
        if not otp_snap.exists:
            raise CommerceError(400, "No OTP has been issued for this order.")
        otp_doc = otp_snap.to_dict() or {}
        if otp_doc.get("used"):
            raise CommerceError(409, "This OTP was already used.")
        stored = str(otp_doc.get("code") or "")
        if len(stored) != len(code) or not hmac.compare_digest(stored, code):
            tx.update(booking_ref, {"otpAttempts": int(booking.get("otpAttempts") or 0) + 1})
            return {"ok": False}

        now = fb_firestore.SERVER_TIMESTAMP
        tx.update(otp_ref, {"used": True, "usedAt": now})
        update_data = {
            "status": "completed",
            "otpStatus": "verified",
            "otpVerifiedAt": now,
            "otpAttempts": 0,
        }
        # If already paid before OTP, settle commission now; otherwise customer pays post-service
        if booking.get("paymentStatus") == "paid" and not booking.get("settled"):
            wallet_current = wallet_snap.to_dict() if wallet_snap.exists else {}
            shares = split_commission(_money(booking.get("quote")))
            update_data.update({
                "settled": True,
                "settledAt": now,
                "commission": shares["commission"],
                "mechanicEarning": shares["mechanicEarning"],
            })
            payment_id = booking.get("paymentId")
            if payment_id:
                tx.set(db.collection("payments").document(payment_id), {
                    "commission": shares["commission"],
                    "mechanicEarning": shares["mechanicEarning"],
                    "settled": True,
                }, merge=True)
            _credit_wallet(
                tx, db, uid,
                shares["mechanicEarning"], shares["commission"],
                booking_id, "Service earning (85%)", wallet_current,
            )

        tx.update(booking_ref, update_data)
        tx.delete(db.collection("liveLocations").document(booking_id))
        if mech_snap.exists:
            mdata = mech_snap.to_dict() or {}
            if mdata.get("currentBookingId") in (booking_id, None, ""):
                still_online = bool(mdata.get("isOnline"))
                tx.set(mech_ref, {
                    "currentBookingId": None,
                    "isAvailable": still_online,
                    "available": still_online,
                }, merge=True)
        return {"ok": True}

    result = _txn(transaction)
    if not result.get("ok"):
        raise CommerceError(400, "Incorrect OTP.")
    snap = booking_ref.get()
    if snap.exists:
        b = snap.to_dict() or {}
        notify_user(
            db,
            b.get("customerId", ""),
            "Service completed (Demo Mode)",
            f"{b.get('mechanicName', 'Mechanic')} verified your OTP. Proceed with Demo Test Checkout.",
            kind="booking_completed",
            booking_id=booking_id,
        )
    return result


def ensure_mechanic_wallet(db, uid: str) -> dict:
    """Create a ₹1,000 virtual demo wallet once for a mechanic; never duplicate on repeat logins."""
    require_role(db, uid, {"mechanic"})
    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = wallet_ref.get(transaction=tx)
        if snap.exists:
            data = snap.to_dict() or {}
            return {
                "created": False,
                "balance": _money(data.get("balance")),
                "initialDemoCredit": _money(data.get("initialDemoCredit")),
                "demoMode": True,
            }
        now = fb_firestore.SERVER_TIMESTAMP
        tx.set(wallet_ref, {
            "mechanicId": uid,
            "balance": INITIAL_DEMO_WALLET_RUPEES,
            "initialDemoCredit": INITIAL_DEMO_WALLET_RUPEES,
            "totalEarned": 0.0,
            "totalCommission": 0.0,
            "totalWithdrawn": 0.0,
            "pendingWithdrawal": 0.0,
            "registrationPaid": True,
            "registrationStatus": "demo_credited",
            "demoMode": True,
            "createdAt": now,
            "updatedAt": now,
        })
        tx.set(db.collection("walletTransactions").document(), {
            "mechanicId": uid,
            "type": "initial_demo_credit",
            "status": "completed",
            "amount": INITIAL_DEMO_WALLET_RUPEES,
            "demoMode": True,
            "note": "Initial ₹1,000 virtual demo wallet balance (non-real funds)",
            "createdAt": now,
        })
        return {
            "created": True,
            "balance": INITIAL_DEMO_WALLET_RUPEES,
            "initialDemoCredit": INITIAL_DEMO_WALLET_RUPEES,
            "demoMode": True,
        }

    return _txn(transaction)


def _credit_wallet(
    tx,
    db,
    mechanic_id: str,
    earning: float,
    commission: float,
    booking_id: str,
    note: str,
    current: dict,
) -> None:
    wallet_ref = db.collection("wallets").document(mechanic_id)
    balance = _money(current.get("balance")) + earning
    total = _money(current.get("totalEarned")) + earning
    total_comm = _money(current.get("totalCommission")) + commission
    now = fb_firestore.SERVER_TIMESTAMP
    tx.set(wallet_ref, {
        "mechanicId": mechanic_id,
        "balance": round(balance, 2),
        "initialDemoCredit": _money(current.get("initialDemoCredit")) or INITIAL_DEMO_WALLET_RUPEES,
        "totalEarned": round(total, 2),
        "totalCommission": round(total_comm, 2),
        "totalWithdrawn": _money(current.get("totalWithdrawn")),
        "pendingWithdrawal": _money(current.get("pendingWithdrawal")),
        "registrationPaid": True if current.get("registrationPaid") is None else bool(current.get("registrationPaid")),
        "demoMode": True,
        "updatedAt": now,
    }, merge=True)
    tx.set(db.collection("walletTransactions").document(), {
        "mechanicId": mechanic_id,
        "type": "credit",
        "status": "completed",
        "amount": earning,
        "commission": commission,
        "bookingId": booking_id,
        "demoMode": True,
        "note": note,
        "createdAt": now,
    })
    tx.set(db.collection("walletTransactions").document(), {
        "mechanicId": mechanic_id,
        "type": "commission",
        "status": "completed",
        "amount": commission,
        "bookingId": booking_id,
        "demoMode": True,
        "note": "Platform commission (15% demo ledger)",
        "createdAt": now,
    })


def create_registration_order(db, uid: str) -> dict:
    require_role(db, uid, {"mechanic"})
    wallet = db.collection("wallets").document(uid).get()
    if wallet.exists and (wallet.to_dict() or {}).get("registrationPaid"):
        raise CommerceError(409, "Registration fee is already paid.")
    order = create_razorpay_order(REGISTRATION_FEE_RUPEES, f"reg_{uid[:20]}")
    db.collection("registrationOrders").document(uid).set({
        "orderId": order["orderId"],
        "amount": REGISTRATION_FEE_RUPEES,
        "status": "pending",
        "createdAt": fb_firestore.SERVER_TIMESTAMP,
    })
    db.collection("wallets").document(uid).set({
        "mechanicId": uid,
        "registrationStatus": "pending",
        "updatedAt": fb_firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return order


def record_failed_registration(db, uid: str, order_id: str = "", reason: str = "") -> dict:
    require_role(db, uid, {"mechanic"})
    now = fb_firestore.SERVER_TIMESTAMP
    wallet_ref = db.collection("wallets").document(uid)
    snap = wallet_ref.get()
    if snap.exists and (snap.to_dict() or {}).get("registrationPaid"):
        return {"recorded": False, "alreadyPaid": True}
    wallet_ref.set({
        "mechanicId": uid,
        "registrationPaid": False,
        "registrationStatus": "failed",
        "registrationError": (reason or "Payment failed")[:200],
        "updatedAt": now,
    }, merge=True)
    db.collection("walletTransactions").document().set({
        "mechanicId": uid,
        "type": "registration",
        "status": "failed",
        "amount": REGISTRATION_FEE_RUPEES,
        "orderId": order_id,
        "note": f"Initial ₹500 deposit failed: {(reason or 'Test payment failed')[:120]}",
        "createdAt": now,
    })
    return {"recorded": True, "status": "failed"}


def record_failed_payment(db, uid: str, booking_id: str, order_id: str = "", reason: str = "") -> dict:
    require_role(db, uid, {"customer"})
    booking_ref = db.collection("bookings").document(booking_id)
    snap = booking_ref.get()
    if not snap.exists:
        raise CommerceError(404, "Booking not found.")
    booking = snap.to_dict() or {}
    if booking.get("customerId") != uid:
        raise CommerceError(403, "Not your booking.")
    if booking.get("paymentStatus") == "paid":
        return {"recorded": False, "alreadyPaid": True}
    now = fb_firestore.SERVER_TIMESTAMP
    booking_ref.update({
        "paymentStatus": "failed",
        "paymentError": (reason or "Payment failed")[:200],
    })
    db.collection("payments").document().set({
        "bookingId": booking_id,
        "customerId": uid,
        "mechanicId": booking.get("mechanicId"),
        "amount": _money(booking.get("quote")),
        "status": "failed",
        "type": "service",
        "orderId": order_id,
        "reason": (reason or "Payment failed")[:200],
        "testMode": True,
        "createdAt": now,
    })
    return {"recorded": True, "status": "failed"}


def verify_registration_payment(db, uid: str, order_id: str, payment_id: str, signature: str) -> dict:
    _, key_secret = razorpay_keys()
    if not signatures_match(key_secret, order_id, payment_id, signature):
        raise CommerceError(400, "Invalid payment signature.")
    require_role(db, uid, {"mechanic"})
    pending = db.collection("registrationOrders").document(uid).get()
    if not pending.exists or (pending.to_dict() or {}).get("orderId") != order_id:
        raise CommerceError(400, "Registration order was not found.")

    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = wallet_ref.get(transaction=tx)
        current = snap.to_dict() if snap.exists else {}
        if current.get("registrationPaid"):
            return {"paid": True, "already": True}
        now = fb_firestore.SERVER_TIMESTAMP
        tx.set(wallet_ref, {
            "mechanicId": uid,
            "balance": _money(current.get("balance")),
            "totalEarned": _money(current.get("totalEarned")),
            "totalCommission": _money(current.get("totalCommission")),
            "totalWithdrawn": _money(current.get("totalWithdrawn")),
            "pendingWithdrawal": _money(current.get("pendingWithdrawal")),
            "registrationPaid": True,
            "registrationStatus": "successful",
            "registrationPaymentId": payment_id,
            "registrationPaidAt": now,
            "updatedAt": now,
        }, merge=True)
        tx.set(db.collection("payments").document(payment_id), {
            "mechanicId": uid,
            "customerId": uid,
            "amount": REGISTRATION_FEE_RUPEES,
            "status": "paid",
            "type": "registration",
            "orderId": order_id,
            "receipt": f"REG-{uid[:6].upper()}",
            "testMode": True,
            "createdAt": now,
        })
        tx.set(db.collection("walletTransactions").document(), {
            "mechanicId": uid,
            "type": "registration",
            "status": "completed",
            "amount": REGISTRATION_FEE_RUPEES,
            "note": "Initial ₹500 wallet deposit",
            "createdAt": now,
        })
        return {"paid": True, "receipt": f"REG-{uid[:6].upper()}"}

    return _txn(transaction)


def request_withdrawal(db, uid: str, amount: float, bank: dict | None = None, now: datetime | None = None) -> dict:
    require_role(db, uid, {"mechanic"})
    mech_snap = db.collection("mechanics").document(uid).get()
    if mech_snap.exists and (mech_snap.to_dict() or {}).get("isDemo"):
        raise CommerceError(403, "Demo mechanics cannot request withdrawals.")
    moment = now or datetime.now(IST)
    wallet_ref = db.collection("wallets").document(uid)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = wallet_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(400, "Pay the ₹500 registration fee before using the wallet.")
        wallet = snap.to_dict() or {}
        if not wallet.get("registrationPaid"):
            raise CommerceError(400, "Pay the ₹500 registration fee before withdrawing.")
        saved = wallet.get("bankDetails") or {}
        has_inline = bool(bank and (bank.get("accountNumber") or "").strip())
        src = bank if has_inline else saved
        if not src or not src.get("accountNumber"):
            raise CommerceError(400, "Save your bank account details before requesting a withdrawal.")
        details = normalize_bank(
            src.get("accountHolder", ""),
            src.get("accountNumber", ""),
            src.get("bankName", ""),
            src.get("ifsc", ""),
        )
        balance = _money(wallet.get("balance"))
        message = withdrawal_error(amount, balance, moment)
        if message:
            raise CommerceError(400, message)
        debit = round(float(amount), 2)
        if balance - debit < 0:
            raise CommerceError(400, "Wallet balance cannot become negative.")
        pending = _money(wallet.get("pendingWithdrawal")) + debit
        ts = fb_firestore.SERVER_TIMESTAMP
        withdrawal_ref = db.collection("withdrawals").document()
        tx.set(wallet_ref, {
            "balance": round(balance - debit, 2),
            "pendingWithdrawal": round(pending, 2),
            "bankDetails": details,
            "maskedAccount": details["maskedAccount"],
            "bankName": details["bankName"],
            "ifsc": details["ifsc"],
            "accountHolder": details["accountHolder"],
            "demoMode": True,
            "updatedAt": ts,
        }, merge=True)
        tx.set(withdrawal_ref, {
            "mechanicId": uid,
            "amount": debit,
            "status": "pending",
            "demoMode": True,
            "isDemoWithdrawal": True,
            **details,
            "createdAt": ts,
        })
        tx.set(db.collection("walletTransactions").document(), {
            "mechanicId": uid,
            "type": "withdrawal_hold",
            "status": "pending",
            "amount": debit,
            "withdrawalId": withdrawal_ref.id,
            "demoMode": True,
            "note": "Demo withdrawal requested (Tuesday policy)",
            "createdAt": ts,
        })
        return {"requested": True, "id": withdrawal_ref.id, "status": "pending", "demoMode": True}

    res = _txn(transaction)
    notify_admins(db, "New Demo Withdrawal Request", f"Mechanic requested a ₹{amount:.0f} demo withdrawal.", kind="withdrawal", booking_id=res["id"])
    return res


def review_withdrawal(db, admin_uid: str, withdrawal_id: str, approve: bool, reason: str = "") -> dict:
    require_role(db, admin_uid, {"admin"})
    if not approve and len((reason or "").strip()) < 3:
        raise CommerceError(400, "A rejection reason is required.")
    withdrawal_ref = db.collection("withdrawals").document(withdrawal_id)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = withdrawal_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(404, "Withdrawal not found.")
        item = snap.to_dict() or {}
        if item.get("status") != "pending":
            raise CommerceError(409, "This withdrawal was already reviewed.")
        mechanic_id = item.get("mechanicId")
        wallet_ref = db.collection("wallets").document(mechanic_id)
        wallet_snap = wallet_ref.get(transaction=tx)
        wallet = wallet_snap.to_dict() if wallet_snap.exists else {}
        amount = _money(item.get("amount"))
        pending = max(0.0, _money(wallet.get("pendingWithdrawal")) - amount)
        ts = fb_firestore.SERVER_TIMESTAMP
        if approve:
            tx.set(wallet_ref, {
                "pendingWithdrawal": round(pending, 2),
                "totalWithdrawn": round(_money(wallet.get("totalWithdrawn")) + amount, 2),
                "updatedAt": ts,
            }, merge=True)
            tx.update(withdrawal_ref, {
                "status": "approved",
                "reviewedBy": admin_uid,
                "reviewedAt": ts,
            })
            note = "Withdrawal approved"
            kind = "withdrawal"
        else:
            tx.set(wallet_ref, {
                "balance": round(_money(wallet.get("balance")) + amount, 2),
                "pendingWithdrawal": round(pending, 2),
                "updatedAt": ts,
            }, merge=True)
            tx.update(withdrawal_ref, {
                "status": "rejected",
                "rejectReason": reason.strip()[:300],
                "reviewedBy": admin_uid,
                "reviewedAt": ts,
            })
            note = "Withdrawal rejected — amount returned"
            kind = "withdrawal_reversal"
        tx.set(db.collection("walletTransactions").document(), {
            "mechanicId": mechanic_id,
            "type": kind,
            "status": "approved" if approve else "rejected",
            "amount": amount,
            "withdrawalId": withdrawal_id,
            "demoMode": True,
            "note": f"Demo {note}",
            "createdAt": ts,
        })
        return {"status": "approved" if approve else "rejected", "mechanicId": mechanic_id, "amount": amount}

    res = _txn(transaction)
    notify_user(
        db,
        res["mechanicId"],
        f"Demo Withdrawal {res['status'].title()}",
        f"Your ₹{res['amount']:.0f} demo withdrawal request was {res['status']}.",
        kind="withdrawal_review",
        booking_id=withdrawal_id,
    )
    return {"status": res["status"]}


def prepare_service_order(db, uid: str, booking_id: str) -> dict:
    require_role(db, uid, {"customer"})
    ref = db.collection("bookings").document(booking_id)
    snap = ref.get()
    booking = snap.to_dict() if snap.exists else None
    if not booking or booking.get("customerId") != uid:
        raise CommerceError(403, "Not your booking.")
    mech_snap = db.collection("mechanics").document(booking.get("mechanicId", "")).get()
    if mech_snap.exists and (mech_snap.to_dict() or {}).get("isDemo"):
        raise CommerceError(400, "Demo mechanics cannot receive real payments.")
    if booking.get("paymentStatus") == "paid":
        raise CommerceError(409, "Already paid.")
    amount = _money(booking.get("quote"))
    status = booking.get("status")
    if amount <= 0 or status != "completed":
        raise CommerceError(400, "Payment opens after OTP service completion and mechanic quote.")
    paise = int(round(amount * 100))
    if not has_razorpay_keys():
        sim_order_id = f"sim_order_{booking_id[:12]}_{paise}"
        ref.update({"orderId": sim_order_id, "orderAmount": paise, "paymentStatus": "pending", "demoMode": True})
        return {"mode": "simulated", "orderId": sim_order_id, "amount": paise, "demoMode": True}
    if booking.get("orderId") and int(booking.get("orderAmount") or 0) == paise and booking.get("paymentStatus") != "failed":
        key_id, _secret = razorpay_keys()
        return {"mode": "razorpay_test", "orderId": booking["orderId"], "amount": paise, "keyId": key_id, "reused": True, "demoMode": True}
    order = create_razorpay_order(amount, f"bk_{booking_id[:20]}")
    order["mode"] = "razorpay_test"
    order["demoMode"] = True
    ref.update({"orderId": order["orderId"], "orderAmount": paise, "paymentStatus": "pending", "demoMode": True})
    return order


def simulate_booking_payment(db, uid: str, booking_id: str, outcome: str) -> dict:
    """Process a simulated demo test payment (success, failed, cancelled) with full backend ledger guarantees."""
    require_role(db, uid, {"customer"})
    if outcome not in ("success", "failed", "cancelled"):
        raise CommerceError(400, "Invalid simulated payment outcome.")
    if outcome == "failed":
        res = record_failed_payment(db, uid, booking_id, f"sim_order_{booking_id[:12]}", "Simulated test payment failure")
        return res

    booking_ref = db.collection("bookings").document(booking_id)
    transaction = db.transaction()

    @fb_firestore.transactional
    def _txn(tx):
        snap = booking_ref.get(transaction=tx)
        if not snap.exists:
            raise CommerceError(404, "Booking not found.")
        booking = snap.to_dict() or {}
        if booking.get("customerId") != uid:
            raise CommerceError(403, "Not your booking.")
        if booking.get("paymentStatus") == "paid":
            raise CommerceError(409, "Already paid.")
        amount = _money(booking.get("quote"))
        if amount <= 0 or booking.get("status") != "completed":
            raise CommerceError(400, "Payment opens after OTP service completion and mechanic quote.")

        now = fb_firestore.SERVER_TIMESTAMP
        if outcome == "cancelled":
            tx.update(booking_ref, {"paymentStatus": "cancelled"})
            return {"cancelled": True, "status": "cancelled", "mechanicId": booking.get("mechanicId"), "amount": amount}

        mech_id = booking.get("mechanicId", "")
        wallet_current = {}
        if mech_id:
            w_snap = db.collection("wallets").document(mech_id).get(transaction=tx)
            wallet_current = w_snap.to_dict() if w_snap.exists else {}
        shares = split_commission(amount)
        payment_id = f"sim_pay_{booking_id[:8]}_{secrets.token_hex(4)}"
        order_id = booking.get("orderId") or f"sim_order_{booking_id[:12]}"
        receipt = f"DEMO-{booking_id[:6].upper()}"
        tx.update(booking_ref, {
            "paymentStatus": "paid",
            "paymentId": payment_id,
            "orderId": order_id,
            "receipt": receipt,
            "paidAt": now,
            "settled": True,
            "settledAt": now,
            "commission": shares["commission"],
            "mechanicEarning": shares["mechanicEarning"],
            "demoMode": True,
        })
        tx.set(db.collection("payments").document(payment_id), {
            "bookingId": booking_id,
            "customerId": uid,
            "mechanicId": mech_id,
            "amount": amount,
            "status": "paid",
            "type": "service",
            "orderId": order_id,
            "receipt": receipt,
            "commission": shares["commission"],
            "mechanicEarning": shares["mechanicEarning"],
            "settled": True,
            "testMode": True,
            "demoMode": True,
            "createdAt": now,
        })
        if mech_id:
            _credit_wallet(
                tx, db, mech_id,
                shares["mechanicEarning"], shares["commission"],
                booking_id, "Simulated service earning (85% demo ledger)", wallet_current,
            )
        return {
            "paid": True,
            "receipt": receipt,
            "paymentId": payment_id,
            "commission": shares["commission"],
            "mechanicEarning": shares["mechanicEarning"],
            "mechanicId": mech_id,
            "amount": amount,
            "demoMode": True,
        }

    res = _txn(transaction)
    if res.get("paid"):
        notify_user(db, uid, "Demo Payment Successful", f"Simulated ₹{res['amount']:.0f} test payment completed ({res['receipt']}).", kind="payment", booking_id=booking_id)
        notify_user(db, res.get("mechanicId", ""), "Demo Earning Credited", f"₹{res['mechanicEarning']:.0f} (85%) added to your demo wallet.", kind="payment", booking_id=booking_id)
    elif res.get("cancelled"):
        notify_user(db, uid, "Payment Cancelled", "Demo test payment was cancelled. You can retry anytime.", kind="payment", booking_id=booking_id)
    return res
