from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Iterable

import cv2
import numpy as np

from download_models import ensure_models


class FaceProcessingError(ValueError):
    """Raised when an uploaded image fails quality, detection, or liveness checks."""


@dataclass
class DetectedFace:
    image: np.ndarray
    raw_face: np.ndarray
    yaw: float
    blur_score: float
    brightness: float


def decode_base64_image(data_url: str) -> np.ndarray:
    payload = data_url.split(",", 1)[1] if "," in data_url else data_url
    try:
        raw = base64.b64decode(payload, validate=True)
    except Exception as exc:
        raise FaceProcessingError("Invalid base64 image payload.") from exc
    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise FaceProcessingError("Could not decode image frame.")
    if img.shape[0] < 160 or img.shape[1] < 160:
        raise FaceProcessingError("Image resolution is too low.")
    return img


def cosine_similarity(a: Iterable[float], b: Iterable[float]) -> float:
    va = np.asarray(list(a), dtype=np.float32)
    vb = np.asarray(list(b), dtype=np.float32)
    na = np.linalg.norm(va)
    nb = np.linalg.norm(vb)
    if na == 0 or nb == 0:
        return 0.0
    return float(np.dot(va, vb) / (na * nb))


def _l2_normalize(v: np.ndarray) -> np.ndarray:
    norm = np.linalg.norm(v)
    return v / norm if norm > 0 else v


class FaceEngine:
    def __init__(self, yunet_path: str | None = None, sface_path: str | None = None):
        if not yunet_path or not sface_path:
            yp, sp = ensure_models()
            yunet_path = str(yp)
            sface_path = str(sp)
        self.yunet_path = yunet_path
        self.sface_path = sface_path
        self.recognizer = cv2.FaceRecognizerSF.create(self.sface_path, "")

    def detect_and_check_quality(self, img: np.ndarray) -> DetectedFace:
        h, w = img.shape[:2]
        detector = cv2.FaceDetectorYN.create(
            self.yunet_path,
            "",
            (w, h),
            score_threshold=0.75,
            nms_threshold=0.3,
            top_k=5,
        )
        _, faces = detector.detect(img)
        if faces is None or len(faces) == 0:
            raise FaceProcessingError("No face detected. Move closer and improve lighting.")
        if len(faces) > 1:
            raise FaceProcessingError("Multiple faces detected. Only one person may be in frame.")

        face = faces[0]
        x, y, fw, fh = int(max(0, face[0])), int(max(0, face[1])), int(face[2]), int(face[3])
        if fw < 65 or fh < 65:
            raise FaceProcessingError("Face is too small or too far from the camera.")

        roi = img[y : min(h, y + fh), x : min(w, x + fw)]
        if roi.size == 0:
            raise FaceProcessingError("Invalid face crop.")
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        brightness = float(np.mean(gray))
        if brightness < 35.0:
            raise FaceProcessingError("Image is too dark. Please move to a brighter area.")
        if brightness > 235.0:
            raise FaceProcessingError("Image is overexposed. Reduce direct glare.")

        blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        if blur_score < 22.0:
            raise FaceProcessingError("Image is too blurry. Hold the camera steady.")

        right_eye_x = float(face[4])
        left_eye_x = float(face[6])
        nose_x = float(face[8])
        eye_mid_x = (right_eye_x + left_eye_x) / 2.0
        inter_ocular = max(abs(left_eye_x - right_eye_x), 1.0)
        yaw = (nose_x - eye_mid_x) / inter_ocular

        return DetectedFace(
            image=img,
            raw_face=face,
            yaw=yaw,
            blur_score=blur_score,
            brightness=brightness,
        )

    def extract_embedding(self, detected: DetectedFace) -> np.ndarray:
        aligned = self.recognizer.alignCrop(detected.image, detected.raw_face)
        feat = self.recognizer.feature(aligned).flatten().astype(np.float32)
        return _l2_normalize(feat)

    @staticmethod
    def _frame_diff(img_a: np.ndarray, img_b: np.ndarray) -> float:
        if img_a.shape != img_b.shape:
            img_b = cv2.resize(img_b, (img_a.shape[1], img_a.shape[0]))
        return float(np.mean(cv2.absdiff(img_a, img_b)))

    def register_from_frames(self, frames_b64: list[str]) -> list[float]:
        if len(frames_b64) < 3:
            raise FaceProcessingError("At least 3 face angle samples are required.")

        imgs = [decode_base64_image(f) for f in frames_b64[:5]]
        detected = [self.detect_and_check_quality(img) for img in imgs]

        # Anti-spoof: reject identical/static frames
        for idx in range(1, len(imgs)):
            if self._frame_diff(imgs[0], imgs[idx]) < 2.0:
                raise FaceProcessingError("Liveness check failed: static or duplicate frames detected.")

        yaws = [d.yaw for d in detected]
        if max(yaws) - min(yaws) < 0.09:
            raise FaceProcessingError(
                "Please turn your head left and right during multi-angle capture."
            )

        embs = [self.extract_embedding(d) for d in detected]
        # Ensure all angle captures belong to the same person
        for emb in embs[1:]:
            if cosine_similarity(embs[0], emb) < 0.30:
                raise FaceProcessingError("Face samples did not match each other. Please try again.")

        avg = _l2_normalize(np.mean(np.stack(embs, axis=0), axis=0))
        return avg.tolist()

    def verify_live_frames(
        self,
        front_b64: str,
        turn_b64: str,
        stored_embedding: list[float],
        threshold: float = 0.42,
        turn_right_b64: str | None = None,
    ) -> tuple[bool, float, str]:
        img_front = decode_base64_image(front_b64)
        img_turn = decode_base64_image(turn_b64)

        if self._frame_diff(img_front, img_turn) < 2.5:
            raise FaceProcessingError("Liveness failed: static photo or frozen video detected.")

        det_front = self.detect_and_check_quality(img_front)
        det_turn = self.detect_and_check_quality(img_turn)

        if abs(det_front.yaw) > 0.38:
            raise FaceProcessingError("Look straight at the camera for the primary capture.")
        if abs(det_turn.yaw - det_front.yaw) < 0.10:
            raise FaceProcessingError("Liveness check failed: left/right head turn not detected.")

        if turn_right_b64:
            img_turn2 = decode_base64_image(turn_right_b64)
            if self._frame_diff(img_front, img_turn2) < 2.5 or self._frame_diff(img_turn, img_turn2) < 2.0:
                raise FaceProcessingError("Liveness failed: duplicate frames during head-turn check.")
            det_turn2 = self.detect_and_check_quality(img_turn2)
            if abs(det_turn2.yaw - det_front.yaw) < 0.10:
                raise FaceProcessingError("Liveness check failed: second head turn not detected.")

        live_emb = self.extract_embedding(det_front)
        confidence = cosine_similarity(live_emb, stored_embedding)
        matched = confidence >= threshold
        reason = "Face verified." if matched else "Face not recognized. Adjust lighting, center your face, and retry."
        return matched, confidence, reason
