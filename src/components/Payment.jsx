import { useState } from "react";
import { auth } from "../firebase";
import { API_URL } from "../utils/api";

async function postApi(path, body) {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Payment error (${res.status})`);
  return data;
}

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
<h2 style="color:#0b1f3a">Spot<span style="color:#ff7a00">Mechanic</span> – Receipt</h2>
<p><b>Receipt:</b> ${b.receipt}<br><b>Booking:</b> ${b.id}<br><b>Service:</b> ${b.service} (${b.vehicle})<br>
<b>Mechanic:</b> ${b.mechanicName}<br><b>Customer:</b> ${b.customerName}<br>
<b>Amount paid:</b> ₹${Number(b.quote).toFixed(2)}<br><b>Mode:</b> Razorpay (Test)</p></body>`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  a.download = `${b.receipt}.html`;
  a.click();
}

export default function Payment({ b }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  if (b.paymentStatus === "paid")
    return (
      <div className="actions">
        <span className="badge ok">Paid ₹{b.quote}</span>
        <button className="btn ghost" onClick={() => downloadReceipt(b)}>Download receipt</button>
      </div>
    );
  if (b.status !== "completed" || !(b.quote > 0)) {
    return b.quote > 0 ? <p className="muted">Quote: ₹{b.quote} (pay after completion)</p> : null;
  }

  const pay = async () => {
    setErr(""); setBusy(true);
    try {
      await loadRazorpay();
      const o = await postApi("/api/payment/create-order", { bookingId: b.id });
      const rz = new window.Razorpay({
        key: o.keyId, amount: o.amount, currency: "INR", order_id: o.orderId,
        name: "Spot Mechanic", description: `${b.service} – ${b.mechanicName}`,
        prefill: { name: b.customerName, contact: b.customerPhone },
        theme: { color: "#ff7a00" },
        handler: async (r) => {
          try {
            await postApi("/api/payment/verify", { bookingId: b.id, ...r });
          } catch (e) { setErr("Payment verification failed: " + e.message); }
          setBusy(false);
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rz.on("payment.failed", async (r) => {
        const reason = r.error?.description || "Payment failed";
        try {
          await postApi("/api/payment/failed", { bookingId: b.id, orderId: o.orderId, reason });
        } catch {}
        setErr(reason);
        setBusy(false);
      });
      rz.open();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="actions">
      {b.paymentStatus === "pending" && <span className="badge warn">Payment Pending</span>}
      {b.paymentStatus === "failed" && <span className="badge bad">Payment Failed — Retry</span>}
      <button className="btn" onClick={pay} disabled={busy}>{busy ? "Processing…" : `Pay ₹${b.quote}`}</button>
      {err && <span className="error">{err}</span>}
    </div>
  );
}
