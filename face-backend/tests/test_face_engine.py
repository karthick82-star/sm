import base64
import cv2
import numpy as np
import pytest

from face_engine import FaceEngine, FaceProcessingError, cosine_similarity


def _encode_b64(img: np.ndarray) -> str:
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def _synthetic_blank(val: int = 120) -> np.ndarray:
    return np.full((240, 320, 3), val, dtype=np.uint8)


def test_cosine_similarity_bounds():
    a = [1.0, 0.0, 0.0]
    b = [1.0, 0.0, 0.0]
    c = [0.0, 1.0, 0.0]
    assert cosine_similarity(a, b) == pytest.approx(1.0)
    assert cosine_similarity(a, c) == pytest.approx(0.0)


def test_no_face_rejected():
    engine = FaceEngine()
    with pytest.raises(FaceProcessingError, match="No face detected"):
        engine.detect_and_check_quality(_synthetic_blank(128))


def test_static_spoof_frames_rejected():
    engine = FaceEngine()
    frame = _encode_b64(_synthetic_blank(128))
    with pytest.raises(FaceProcessingError, match="static"):
        engine.verify_live_frames(frame, frame, [0.1] * 128)


def test_firebase_credentials_json_invalid_and_missing(monkeypatch, tmp_path):
    import firebase_admin
    from firebase_service import FirebaseService

    monkeypatch.setattr(firebase_admin, "_apps", {})
    monkeypatch.setenv("FIREBASE_CREDENTIALS_JSON", "{bad-json")
    with pytest.raises(RuntimeError, match="not valid JSON"):
        FirebaseService()

    monkeypatch.setenv("FIREBASE_CREDENTIALS_JSON", '{"project_id": "x"}')
    with pytest.raises(RuntimeError, match="missing required"):
        FirebaseService()

    monkeypatch.delenv("FIREBASE_CREDENTIALS_JSON", raising=False)
    monkeypatch.setenv("FIREBASE_CREDENTIALS_PATH", str(tmp_path / "missing.json"))
    with pytest.raises(RuntimeError, match="not found"):
        FirebaseService()


def test_firebase_credentials_json_escaped_newlines(monkeypatch):
    import firebase_admin
    from firebase_admin import credentials
    from firebase_service import FirebaseService

    captured = {}

    def fake_cert(info):
        captured["info"] = info
        return object()

    monkeypatch.setattr(firebase_admin, "_apps", {})
    monkeypatch.setattr(credentials, "Certificate", fake_cert)
    monkeypatch.setattr(firebase_admin, "initialize_app", lambda c: None)
    import firebase_admin.firestore as fs_mod
    monkeypatch.setattr(fs_mod, "client", lambda: object())

    monkeypatch.setenv(
        "FIREBASE_CREDENTIALS_JSON",
        '{"project_id":"demo","private_key":"line1\\\\nline2","client_email":"a@b.com"}',
    )
    FirebaseService()
    assert captured["info"]["private_key"] == "line1\nline2"


def test_commission_and_tuesday_withdrawal():
    from datetime import datetime
    from commerce import IST, split_commission, withdrawal_error

    s = split_commission(1000)
    assert s["commission"] == 150.0
    assert s["mechanicEarning"] == 850.0

    tuesday = datetime(2026, 12, 8, 12, 0, tzinfo=IST)  # Dec 8, 2026 is Tuesday
    wednesday = datetime(2026, 12, 9, 12, 0, tzinfo=IST)
    assert "Tuesday" in (withdrawal_error(200, 500, wednesday) or "")
    assert "greater than" in (withdrawal_error(200, 200, tuesday) or "")
    assert withdrawal_error(250, 500, tuesday) is None
