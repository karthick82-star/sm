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
