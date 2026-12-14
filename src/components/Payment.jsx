import { useState } from "react";
import { apiPost } from "../utils/api";

function loadRazorpay() {
  return new Promise((res, rej) => {
    if (window.Razorpay) return res();
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = res;
    s.onerror = () => rej(new Error("Could not load Razorpay checkout"));
    document.body.appendChild(s);
  });
}

function downloadReceipt(b) {
  const html = `<!doctype html><meta charset="utf-8"><title>Receipt ${b.receipt}</title>
<body style="font-family:sans-serif;max-width:480px;margin:40px auto">
<h2 style="color:#0b1f3a">Spot<span style="color:#ff7a00">Mechanic</span> – Demo Receipt</h2>
<p><b>Receipt:</b> ${b.receipt}<br><b>Booking:</b> ${b.id}<br><b>Service:</b> ${b.service} (${b.vehicle})<br>
<b>Mechanic:</b> ${b.mechanicName}<br><b>Customer:</b> ${b.customerName}<br>
<b>Amount (Demo):</b> ₹${Number(b.quote).toFixed(2)}<br><b>Mode:</b> Razorpay Test / Demo Mode (No real money)</p></body>`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  a.download = `${b.receipt}.html`;
  a.click();
}

export default function Payment({ b }) {
  const [busy, setBusy] = useState(false);
  const [simOrder, setSimOrder] = useState(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  if (b.paymentStatus === "paid") {
    return (
      <div className="actions">
        <span className="badge ok">Paid ₹{b.quote} (Demo Test)</span>
        <button className="btn ghost" onClick={() => downloadReceipt(b)}>Download receipt</button>
      </div>
    );
  }
  if (b.status !== "completed" || !(b.quote > 0)) {
    return b.quote > 0 ? <p className="muted">Quote: ₹{b.quote} (Demo test payment opens after OTP completion)</p> : null;
  }

  const runSimulated = async (outcome) => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      const res = await apiPost("/api/payment/simulate", { bookingId: b.id, outcome });
      if (res.paid) setMsg(`Simulated test payment verified (${res.receipt}).`);
      else if (res.cancelled) setMsg("Demo test payment cancelled.");
      else if (res.status === "failed") setErr("Simulated test payment failed.");
      setSimOrder(null);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const pay = async () => {
    setErr(""); setMsg(""); setBusy(true);
    try {
      const o = await apiPost("/api/payment/create-order", { bookingId: b.id });
      if (o.mode === "simulated") {
        setSimOrder(o);
        setBusy(false);
        return;
      }
      await loadRazorpay();
      const rz = new window.Razorpay({
        key: o.keyId, amount: o.amount, currency: "INR", order_id: o.orderId,
        name: "Spot Mechanic (TEST MODE)", description: `${b.service} – ${b.mechanicName} (Demo)`,
        prefill: { name: b.customerName, contact: b.customerPhone },
        theme: { color: "#ff7a00" },
        handler: async (r) => {
          try {
            const v = await apiPost("/api/payment/verify", { bookingId: b.id, ...r });
            setMsg(`Test payment verified (${v.receipt}).`);
          } catch (e) { setErr("Payment verification failed: " + e.message); }
          setBusy(false);
        },
        modal: {
          ondismiss: async () => {
            try { await apiPost("/api/payment/simulate", { bookingId: b.id, outcome: "cancelled" }); } catch {}
            setBusy(false);
          },
        },
      });
      rz.on("payment.failed", async (r) => {
        const reason = r.error?.description || "Test payment failed";
        try {
          await apiPost("/api/payment/failed", { bookingId: b.id, orderId: o.orderId, reason });
        } catch {}
        setErr(reason);
        setBusy(false);
      });
      rz.open();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <div className="actions">
        {b.paymentStatus === "pending" && <span className="badge warn">Demo Payment Pending</span>}
        {b.paymentStatus === "failed" && <span className="badge bad">Demo Payment Failed — Retry</span>}
        {b.paymentStatus === "cancelled" && <span className="badge warn">Demo Payment Cancelled</span>}
        <button className="btn" onClick={pay} disabled={busy}>
          {busy ? "Processing…" : `Pay ₹${b.quote} (Demo Test Mode)`}
        </button>
      </div>
      {simOrder && (
        <div className="facecard">
          <b>Razorpay Test / Demo Checkout Simulator</b>
          <p className="muted" style={{ margin: "4px 0 8px" }}>
            Order <code>{simOrder.orderId}</code> · ₹{b.quote} · No real money is charged.
          </p>
          <div className="actions">
            <button className="btn" disabled={busy} onClick={() => runSimulated("success")}>Simulate Success</button>
            <button className="btn ghost" disabled={busy} onClick={() => runSimulated("failed")}>Simulate Failure</button>
            <button className="btn ghost" disabled={busy} onClick={() => runSimulated("cancelled")}>Cancel Payment</button>
          </div>
        </div>
      )}
      {msg && <p className="badge ok" style={{ display: "inline-block", marginTop: 6 }}>{msg}</p>}
      {err && <p className="error" style={{ marginTop: 6 }}>{err}</p>}
    </div>
  );
}
