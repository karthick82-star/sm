from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import firebase_admin
from firebase_admin import auth, credentials, firestore

from face_engine import cosine_similarity

DEMO_MECHANICS = [
    {
        "id": "demo_arun",
        "name": "Arun Kumar",
        "serviceLabel": "General Mechanic",
        "services": ["repair", "puncture", "battery", "engine", "towing"],
        "city": "Erode",
        "shopAddress": "Erode, Tamil Nadu",
        "location": {"lat": 11.3410, "lng": 77.7172},
    },
    {
        "id": "demo_praveen",
        "name": "Praveen Kumar",
        "serviceLabel": "Bike Mechanic",
        "services": ["puncture", "battery", "engine", "repair"],
        "city": "Tiruchirappalli",
        "shopAddress": "Tiruchirappalli, Tamil Nadu",
        "location": {"lat": 10.7905, "lng": 78.7047},
    },
    {
        "id": "demo_suresh",
        "name": "Suresh",
        "serviceLabel": "Car Mechanic",
        "services": ["engine", "battery", "repair", "towing"],
        "city": "Coimbatore",
        "shopAddress": "Coimbatore, Tamil Nadu",
        "location": {"lat": 11.0168, "lng": 76.9558},
    },
    {
        "id": "demo_vignesh",
        "name": "Vignesh",
        "serviceLabel": "Bike and Car Mechanic",
        "services": ["puncture", "battery", "engine", "repair", "towing"],
        "city": "Salem",
        "shopAddress": "Salem, Tamil Nadu",
        "location": {"lat": 11.6643, "lng": 78.1460},
    },
    {
        "id": "demo_karthi",
        "name": "Karthi",
        "serviceLabel": "General Mechanic",
        "services": ["repair", "puncture", "battery", "engine", "towing"],
        "city": "Karur",
        "shopAddress": "Karur, Tamil Nadu",
        "location": {"lat": 10.9601, "lng": 78.0766},
    },
]


class FirebaseService:
    def __init__(self, cred_path: str | None = None):
        if not firebase_admin._apps:
            raw_json = os.getenv("FIREBASE_CREDENTIALS_JSON", "").strip()
            if raw_json:
                try:
                    info = json.loads(raw_json)
                except json.JSONDecodeError as exc:
                    raise RuntimeError(
                        "FIREBASE_CREDENTIALS_JSON is not valid JSON. "
                        "Paste the full Firebase service account JSON without extra quotes."
                    ) from exc
                if not isinstance(info, dict) or not all(
                    info.get(k) for k in ("project_id", "private_key", "client_email")
                ):
                    raise RuntimeError(
                        "FIREBASE_CREDENTIALS_JSON is missing required service account fields."
                    )
                if isinstance(info.get("private_key"), str):
                    info["private_key"] = info["private_key"].replace("\\n", "\n")
                cred = credentials.Certificate(info)
            else:
                path = cred_path or os.getenv("FIREBASE_CREDENTIALS_PATH", "./serviceAccount.json")
                resolved = Path(path)
                if not resolved.is_absolute():
                    resolved = Path(__file__).resolve().parent / resolved
                if not resolved.exists():
                    raise RuntimeError(
                        f"Firebase service account file not found at {resolved}. "
                        "Set FIREBASE_CREDENTIALS_JSON or FIREBASE_CREDENTIALS_PATH."
                    )
                cred = credentials.Certificate(str(resolved))
            firebase_admin.initialize_app(cred)
        self.db = firestore.client()

    def verify_token(self, authorization_header: str | None) -> dict[str, Any]:
        if not authorization_header or not authorization_header.startswith("Bearer "):
            raise PermissionError("Missing Bearer token.")
        token = authorization_header.split(" ", 1)[1].strip()
        try:
            return auth.verify_id_token(token)
        except Exception as exc:
            raise PermissionError("Invalid or expired Firebase ID token.") from exc

    def require_mechanic(self, uid: str) -> dict[str, Any]:
        user_doc = self.db.collection("users").document(uid).get()
        if not user_doc.exists:
            raise PermissionError("User profile not found.")
        user_data = user_doc.to_dict() or {}
        if user_data.get("role") != "mechanic":
            raise PermissionError("Face authentication is restricted to mechanic accounts.")
        if user_data.get("blocked"):
            raise PermissionError("This account has been blocked.")
        return user_data

    def has_face_template(self, uid: str) -> bool:
        return self.get_face_template(uid) is not None

    def find_duplicate_face(self, embedding: list[float], exclude_uid: str, threshold: float) -> str | None:
        for snap in self.db.collection("faceTemplates").stream():
            if snap.id == exclude_uid:
                continue
            other = (snap.to_dict() or {}).get("embedding")
            if isinstance(other, list) and len(other) == len(embedding):
                if cosine_similarity(embedding, other) >= threshold:
                    return snap.id
        return None

    def save_face_template(self, uid: str, embedding: list[float]) -> None:
        now = firestore.SERVER_TIMESTAMP
        self.db.collection("faceTemplates").document(uid).set(
            {
                "embedding": embedding,
                "model": "opencv-sface-2021dec",
                "updatedAt": now,
            }
        )
        self.db.collection("mechanics").document(uid).set(
            {
                "faceEnrolled": True,
                "faceConsentAt": now,
                "faceVerifiedAt": now,
                "faceFailedAttempts": 0,
                "faceLockedUntil": None,
            },
            merge=True,
        )

    def get_mechanic_doc(self, uid: str) -> dict[str, Any]:
        snap = self.db.collection("mechanics").document(uid).get()
        return snap.to_dict() or {} if snap.exists else {}

    def get_face_template(self, uid: str) -> list[float] | None:
        snap = self.db.collection("faceTemplates").document(uid).get()
        if not snap.exists:
            return None
        emb = (snap.to_dict() or {}).get("embedding")
        return emb if isinstance(emb, list) else None

    def ensure_demo_mechanics(self) -> None:
        """Create the 5 default DEMO mechanics once using deterministic IDs (no duplicates)."""
        col = self.db.collection("mechanics")
        for m in DEMO_MECHANICS:
            ref = col.document(m["id"])
            if not ref.get().exists:
                ref.set({
                    "name": m["name"],
                    "serviceLabel": m["serviceLabel"],
                    "services": m["services"],
                    "city": m["city"],
                    "shopAddress": m["shopAddress"],
                    "location": m["location"],
                    "available": True,
                    "approved": True,
                    "profileComplete": True,
                    "isDemo": True,
                    "faceVerified": False,
                    "faceEnrolled": False,
                    "experienceYears": 5,
                    "bio": f"Sample DEMO {m['serviceLabel']} profile in {m['city']}.",
                    "createdAt": firestore.SERVER_TIMESTAMP,
                })

    def delete_face_template(self, uid: str) -> None:
        self.db.collection("faceTemplates").document(uid).delete()
        self.db.collection("mechanics").document(uid).set(
            {
                "faceEnrolled": False,
                "faceVerified": False,
                "available": False,
                "faceVerifiedAt": firestore.DELETE_FIELD,
                "faceConsentAt": firestore.DELETE_FIELD,
            },
            merge=True,
        )
        self.log_event(uid, "delete_face", True, None, "Mechanic deleted enrolled face template.")

    def check_lockout(self, uid: str) -> datetime | None:
        return None

    def record_verify_attempt(
        self,
        uid: str,
        success: bool,
        confidence: float | None,
        reason: str,
        max_attempts: int = 0,
        lockout_minutes: int = 0,
    ) -> tuple[int | None, datetime | None]:
        mech_ref = self.db.collection("mechanics").document(uid)
        if success:
            mech_ref.set(
                {
                    "faceVerifiedAt": firestore.SERVER_TIMESTAMP,
                    "faceFailedAttempts": 0,
                    "faceLockedUntil": None,
                },
                merge=True,
            )
        else:
            mech = self.get_mechanic_doc(uid)
            fails = int(mech.get("faceFailedAttempts") or 0) + 1
            mech_ref.set({"faceFailedAttempts": fails, "faceLockedUntil": None}, merge=True)

        self.log_event(uid, "verify", success, confidence, reason)
        return None, None

    def log_event(
        self,
        uid: str,
        action: str,
        success: bool,
        confidence: float | None,
        reason: str,
    ) -> None:
        self.db.collection("faceVerificationLogs").add(
            {
                "uid": uid,
                "action": action,
                "success": success,
                "confidence": round(confidence, 4) if confidence is not None else None,
                "reason": reason,
                "createdAt": firestore.SERVER_TIMESTAMP,
            }
        )

    def request_recovery(self, uid: str, note: str) -> None:
        self.db.collection("mechanics").document(uid).set(
            {
                "manualReviewRequested": True,
                "recoveryNote": note[:300],
                "recoveryRequestedAt": firestore.SERVER_TIMESTAMP,
            },
            merge=True,
        )
        self.log_event(uid, "recovery_request", True, None, note[:200] or "Manual recovery requested")
