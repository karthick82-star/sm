import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../AuthContext";
import { API_URL } from "../utils/api";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LOGIN_INSTRUCTIONS = [
  "Keep your face directly in front of the camera",
  "Look straight into the camera",
  "Keep your face inside the scanning frame",
  "Remove anything that covers your face",
  "Ensure sufficient front lighting",
  "Slowly turn your face left and right when instructed",
  "Keep only one person in the camera frame",
];

export default function MechanicFaceAuth() {
  const { profile, loading, faceSessionVerified, markFaceVerified, getIdToken, logout } = useAuth();
  const nav = useNavigate();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const autoRanRef = useRef(false);

  const [statusInfo, setStatusInfo] = useState(null);
  const [camReady, setCamReady] = useState(false);
  const [camError, setCamError] = useState("");
  const [consent, setConsent] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [scanStage, setScanStage] = useState("Initializing Camera");
  const [stepMsg, setStepMsg] = useState("Initializing camera and verification status…");
  const [resultMsg, setResultMsg] = useState({ type: "", text: "" });

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCamError("");
    setScanStage("Initializing Camera");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCamReady(true);
      setScanStage("Detecting Face");
      return true;
    } catch (e) {
      const msg =
        e.name === "NotAllowedError"
          ? "Camera permission denied. Enable camera access in browser settings and click Retry Camera."
          : e.name === "NotFoundError"
          ? "Camera unavailable. Connect a webcam or request account recovery."
          : `Camera error: ${e.message}`;
      setCamError(msg);
      setCamReady(false);
      return false;
    }
  }, []);

  const apiCall = useCallback(
    async (path, options = {}) => {
      const token = await getIdToken();
      const res = await fetch(`${API_URL}${path}`, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(options.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `Server error (${res.status})`);
      return data;
    },
    [getIdToken]
  );

  const loadStatus = useCallback(async () => {
    try {
      const data = await apiCall("/api/face/status");
      setStatusInfo(data);
      if (data.adminVerified) {
        setStepMsg("Account verified by admin.");
      } else if (data.enrolled) {
        setStepMsg("Position your face inside the cyan frame to verify.");
      } else {
        setStepMsg("Complete one-time multi-angle face registration.");
      }
    } catch (e) {
      setStatusInfo(null);
      setResultMsg({ type: "error", text: `Face service unavailable: ${e.message}. Ensure the Python backend is running on ${API_URL}.` });
      setStepMsg("Unable to reach face authentication server.");
    }
  }, [apiCall]);

  useEffect(() => {
    if (profile?.role === "mechanic" && !faceSessionVerified) {
      loadStatus();
      startCamera();
    }
    return () => stopCamera();
  }, [profile?.role, faceSessionVerified, loadStatus, startCamera, stopCamera]);

  const captureFrame = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) {
      throw new Error("Camera feed is not ready.");
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
  };

  const runRegistration = async () => {
    if (!consent) {
      setResultMsg({ type: "error", text: "Explicit biometric consent is required before enrollment." });
      return;
    }
    setScanning(true);
    setResultMsg({ type: "", text: "" });
    try {
      const prompts = [
        { stage: "Checking Face Position", msg: "1/5: Look straight at the camera…", pct: 18 },
        { stage: "Capturing Face Samples", msg: "2/5: Slowly turn your head LEFT…", pct: 35 },
        { stage: "Capturing Face Samples", msg: "3/5: Slowly turn your head RIGHT…", pct: 52 },
        { stage: "Capturing Face Samples", msg: "4/5: Look slightly UPWARD…", pct: 68 },
        { stage: "Capturing Face Samples", msg: "5/5: Look slightly DOWNWARD, then return front…", pct: 82 },
      ];
      const frames = [];
      for (const p of prompts) {
        setScanStage(p.stage);
        setStepMsg(p.msg);
        setProgress(p.pct);
        await sleep(1250);
        frames.push(captureFrame());
      }
      setScanStage("Analyzing Facial Features");
      setStepMsg("Extracting facial descriptors on secure server…");
      setProgress(95);
      await apiCall("/api/face/register", {
        method: "POST",
        body: JSON.stringify({ frames, consent: true }),
      });
      setProgress(100);
      setScanStage("Detecting Face");
      setResultMsg({ type: "ok", text: "Face Registered! Continuing to live verification…" });
      setStatusInfo((s) => (s ? { ...s, enrolled: true } : s));
      autoRanRef.current = true;
      await sleep(900);
      await runVerification();
    } catch (e) {
      setProgress(0);
      setScanStage("Detecting Face");
      setResultMsg({ type: "error", text: `${e.message} Reposition your face in good lighting and click Retry.` });
      setStepMsg("Registration failed. Please retry.");
    } finally {
      setScanning(false);
    }
  };

  const runVerification = useCallback(async () => {
    setScanning(true);
    setResultMsg({ type: "", text: "" });
    try {
      setScanStage("Checking Image Quality");
      setStepMsg("1/4: Checking image quality — look straight at the camera…");
      setProgress(22);
      await sleep(1050);
      const frontFrame = captureFrame();

      setScanStage("Checking Liveness");
      setStepMsg("2/4: Slowly turn your face LEFT…");
      setProgress(48);
      await sleep(1250);
      const turnLeftFrame = captureFrame();

      setStepMsg("3/4: Slowly turn your face RIGHT…");
      setProgress(70);
      await sleep(1250);
      const turnRightFrame = captureFrame();

      setScanStage("Verifying Identity");
      setStepMsg("4/4: Look straight again — verifying identity…");
      setProgress(86);
      await sleep(650);

      const res = await apiCall("/api/face/verify", {
        method: "POST",
        body: JSON.stringify({
          front_frame: frontFrame,
          turn_frame: turnLeftFrame,
          turn_right_frame: turnRightFrame,
        }),
      });

      if (res.verified) {
        setProgress(100);
        setScanStage("Verification Successful");
        const pct = Math.round((res.confidence || 0) * 100);
        if (!statusInfo?.approved) {
          setResultMsg({
            type: "ok",
            text: `Verification Successful (${pct}% match). Awaiting Admin approval before entering Mechanic Dashboard.`,
          });
          setStepMsg("Awaiting admin approval.");
        } else {
          setResultMsg({ type: "ok", text: `Face Verified Successfully – Welcome to Mechanic Dashboard. (${pct}% match)` });
          stopCamera();
          markFaceVerified();
          await sleep(700);
          nav("/mechanic", { replace: true });
        }
      } else {
        setProgress(0);
        setScanStage("Access Denied");
        setResultMsg({
          type: "error",
          text: `Face Not Recognized – Access Denied. Only the registered mechanic can access this account. (${res.reason || "Please retry."})`,
        });
        setStepMsg("Access Denied. Reposition your face and click Retry Scan.");
      }
    } catch (e) {
      setProgress(0);
      setScanStage("Detecting Face");
      setResultMsg({ type: "error", text: e.message });
      setStepMsg("Verification error. Please click Retry Scan.");
    } finally {
      setScanning(false);
    }
  }, [apiCall, markFaceVerified, nav, statusInfo?.approved, stopCamera]);

  useEffect(() => {
    if (
      statusInfo?.enrolled &&
      !statusInfo?.adminVerified &&
      camReady &&
      !scanning &&
      !autoRanRef.current
    ) {
      autoRanRef.current = true;
      runVerification();
    }
  }, [statusInfo, camReady, scanning, runVerification]);

  const deleteFaceData = async () => {
    if (!window.confirm("Delete your enrolled face data? You will need to re-register your face.")) return;
    try {
      await apiCall("/api/face/delete", { method: "POST" });
      setStatusInfo((s) => (s ? { ...s, enrolled: false, adminVerified: false } : s));
      autoRanRef.current = false;
      setConsent(false);
      setResultMsg({ type: "ok", text: "Enrolled face data deleted." });
    } catch (e) {
      setResultMsg({ type: "error", text: e.message });
    }
  };

  const requestRecovery = async () => {
    try {
      await apiCall("/api/face/recovery-request", {
        method: "POST",
        body: JSON.stringify({ note: "Mechanic requested manual verification / recovery." }),
      });
      setStatusInfo((s) => (s ? { ...s, manualReviewRequested: true } : s));
      setResultMsg({ type: "ok", text: "Recovery request sent to Admin." });
    } catch (e) {
      setResultMsg({ type: "error", text: e.message });
    }
  };

  if (loading) return <div className="center">Loading…</div>;
  if (!profile) return <Navigate to="/login" replace />;
  if (profile.role !== "mechanic") return <Navigate to={`/${profile.role}`} replace />;
  if (faceSessionVerified && statusInfo?.approved) return <Navigate to="/mechanic" replace />;

  const enrolled = Boolean(statusInfo?.enrolled);

  return (
    <div className="auth-wrap">
      <div className="card face-auth-card">
        <div className="row">
          <h2>{enrolled ? "Mechanic Face Verification" : "Register Your Face"}</h2>
          <span className={`badge ${camReady ? "ok" : "warn"}`}>
            {camReady ? scanStage : "Camera Off"}
          </span>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>{stepMsg}</p>

        <div className="face-stage">
          <video ref={videoRef} muted playsInline className="face-stage-video" />
          <div className={`face-oval ${scanning ? "scanning" : ""}`} />
          {scanning && <div className="scan-line" />}
          <canvas ref={canvasRef} style={{ display: "none" }} />
        </div>

        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${progress}%` }} />
        </div>

        <div className="face-steps">
          <b>Instructions:</b>
          <ol>
            {LOGIN_INSTRUCTIONS.map((s) => <li key={s}>{s}</li>)}
          </ol>
        </div>

        {camError && (
          <div className="face-alert">
            <p style={{ margin: "0 0 8px" }}>{camError}</p>
            <div className="actions" style={{ marginTop: 0 }}>
              <button className="btn ghost" onClick={startCamera}>Retry Camera</button>
              {statusInfo?.approved && statusInfo?.adminVerified ? (
                <button
                  className="btn"
                  onClick={() => {
                    stopCamera();
                    markFaceVerified();
                    nav("/mechanic", { replace: true });
                  }}
                >
                  Quick Mechanic Login ({profile.name})
                </button>
              ) : !statusInfo?.manualReviewRequested && (
                <button className="btn" disabled={scanning} onClick={requestRecovery}>
                  Request Admin Verification
                </button>
              )}
            </div>
          </div>
        )}

        {resultMsg.text && (
          <p
            className={resultMsg.type === "error" ? "face-alert" : "badge ok"}
            style={{ display: "block", margin: "10px 0" }}
          >
            {resultMsg.text}
          </p>
        )}

        {statusInfo?.adminVerified && statusInfo?.approved && (
          <button
            className="btn"
            style={{ width: "100%", marginBottom: 10 }}
            onClick={() => {
              stopCamera();
              markFaceVerified();
              nav("/mechanic", { replace: true });
            }}
          >
            Continue to Mechanic Portal (Admin Verified)
          </button>
        )}

        {statusInfo && !enrolled && (
          <label className="consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              I consent to Spot Mechanic capturing multi-angle face samples to store my secure biometric template for mechanic login verification. I can delete this data anytime.
            </span>
          </label>
        )}

        <div className="actions">
          {!statusInfo && (
            <button className="btn" onClick={() => { setResultMsg({ type: "", text: "" }); loadStatus(); }}>
              Reconnect Server
            </button>
          )}
          {statusInfo && !enrolled && (
            <button className="btn" disabled={!camReady || !consent || scanning} onClick={runRegistration}>
              {scanning ? "Scanning…" : "Register Your Face"}
            </button>
          )}
          {statusInfo && enrolled && !statusInfo.adminVerified && (
            <button className="btn" disabled={!camReady || scanning} onClick={runVerification}>
              {scanning ? "Scanning…" : "Retry Scan"}
            </button>
          )}
          {statusInfo && enrolled && (
            <button className="btn ghost" disabled={scanning} onClick={deleteFaceData}>
              Delete Face Data
            </button>
          )}
          {!statusInfo?.manualReviewRequested && (
            <button className="btn ghost" disabled={scanning} onClick={requestRecovery}>
              Account Recovery
            </button>
          )}
          <button className="btn ghost" onClick={logout}>Sign Out</button>
        </div>

        {statusInfo?.manualReviewRequested && (
          <p className="muted" style={{ marginTop: 8 }}>
            Recovery requested — waiting for an Admin to verify your account.
          </p>
        )}
      </div>
    </div>
  );
}
