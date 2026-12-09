import urllib.request
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent / "models"
MODELS = {
    "face_detection_yunet_2023mar.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/"
        "face_detection_yunet/face_detection_yunet_2023mar.onnx"
    ),
    "face_recognition_sface_2021dec.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/"
        "face_recognition_sface/face_recognition_sface_2021dec.onnx"
    ),
}


def ensure_models() -> tuple[Path, Path]:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    paths = []
    for name, url in MODELS.items():
        dest = MODELS_DIR / name
        if not dest.exists() or dest.stat().st_size < 10_000:
            print(f"Downloading {name}...")
            urllib.request.urlretrieve(url, dest)
        paths.append(dest)
    return paths[0], paths[1]


if __name__ == "__main__":
    yunet, sface = ensure_models()
    print(f"Models ready: {yunet.name}, {sface.name}")
