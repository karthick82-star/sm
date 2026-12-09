import { useEffect, useRef, useState } from "react";

let faceapiPromise = null;
async function loadFace() {
  if (!faceapiPromise) {
    faceapiPromise = (async () => {
      const faceapi = await import("@vladmandic/face-api"); // lazy: keeps main bundle small
      await faceapi.tf.ready();
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
        faceapi.nets.faceLandmark68Net.loadFromUri("/models"),
        faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
      ]);
      return faceapi;
    })().catch((e) => { faceapiPromise = null; throw e; });
  }
  return faceapiPromise;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Active liveness: look straight -> turn head to a RANDOM side -> look straight again.
// "yaw" = nose position between the jaw's left/right ends (~0.5 when facing the camera).
// Raw (un-mirrored) landmark 0 is the person's right side, so yaw < 0.5 = turned to THEIR right.
async function challenge(faceapi, video, opts, setStatus) {
  const dir = Math.random() < 0.5 ? "right" : "left";
  const yaw = async () => {
    const r = await faceapi.detectSingleFace(video, opts).withFaceLandmarks();
    if (!r) return null;
    const p = r.landmarks.positions;
    return (p[30].x - p[0].x) / (p[16].x - p[0].x);
  };
  const until = async (test, ms, msg) => {
    setStatus(msg);
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const y = await yaw();
      if (y != null && test(y)) return true;
      await sleep(80);
    }
    return false;
  };
  const centred = (y) => y > 0.44 && y < 0.56;
  return (
    (await until(centred, 8000, "Look straight at the camera")) &&
    (await until(dir === "right" ? (y) => y < 0.38 : (y) => y > 0.62, 8000,
      `Slowly turn your head to YOUR ${dir.toUpperCase()}`)) &&
    (await until(centred, 8000, "Now look straight again"))
  );
}

/**
 * Opens the camera, detects exactly one face and returns an averaged 128-number descriptor.
 * No image is ever saved or uploaded: frames only exist inside the <video> element.
 */
export default function FaceCapture({ samples = 3, onCapture, onCancel, liveness = true, autoStart = false }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const autoStartedRef = useRef(false);
  const [status, setStatus] = useState("Loading face models…");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const [, stream] = await Promise.all([
          loadFace(),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 480, height: 360 }, audio: false }),
        ]);
        if (dead) return stream.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setReady(true);
        setStatus("Look straight at the camera in good light.");
      } catch (e) {
        setStatus(e.name === "NotAllowedError"
          ? "Camera permission denied. Use manual verification instead."
          : e.message);
      }
    })();
    return () => { dead = true; streamRef.current?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const capture = async () => {
    setBusy(true);
    try {
      const faceapi = await loadFace();
      const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.6 });
      if (liveness && !(await challenge(faceapi, videoRef.current, opts, setStatus)))
        throw new Error("Liveness check failed – follow the on-screen instruction and try again.");
      const acc = new Array(128).fill(0);
      let got = 0, tries = 0;
      while (got < samples && tries < samples * 8) {
        tries++;
        setStatus(`Capturing ${got + 1} of ${samples}…`);
        const dets = await faceapi.detectAllFaces(videoRef.current, opts).withFaceLandmarks().withFaceDescriptors();
        if (dets.length === 1) {
          dets[0].descriptor.forEach((v, i) => (acc[i] += v));
          got++;
          await sleep(350);
        } else {
          setStatus(dets.length === 0 ? "No face found – move closer / add light." : "Only one person in frame, please.");
          await sleep(500);
        }
      }
      if (got < samples) throw new Error("Couldn't get a clear face. Try again.");
      onCapture(acc.map((v) => v / samples)); // parent unmounts us → camera stops
      return;
    } catch (e) { setStatus(e.message); }
    setBusy(false);
  };

  useEffect(() => {
    if (autoStart && ready && !busy && !autoStartedRef.current) {
      autoStartedRef.current = true;
      capture();
    }
  }, [autoStart, ready, busy]);

  return (
    <div className="facebox">
      <video ref={videoRef} muted playsInline className="facevideo" />
      <p className="muted">{status}</p>
      <div className="actions">
        <button className="btn" disabled={!ready || busy} onClick={capture}>{busy ? "Scanning…" : "Scan face"}</button>
        <button className="btn ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
