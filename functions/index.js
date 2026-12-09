const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { hmacHex, safeEqual } = require("./lib/sig");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { setGlobalOptions } = require("firebase-functions/v2");
const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const crypto = require("crypto");
const Razorpay = require("razorpay");

admin.initializeApp();
// Keep REGION equal to your Firestore region (e.g. "asia-south1") and set VITE_FUNCTIONS_REGION to match.
const REGION = "us-central1";
setGlobalOptions({ region: REGION });
const KEY_ID = defineSecret("RAZORPAY_KEY_ID");
const KEY_SECRET = defineSecret("RAZORPAY_KEY_SECRET");
const WEBHOOK_SECRET = defineSecret("RAZORPAY_WEBHOOK_SECRET");
// Set ENFORCE_APP_CHECK=true in functions/.env once App Check works in your app.
const APPCHECK = process.env.ENFORCE_APP_CHECK === "true";

// 1) Create a Razorpay order for a completed booking
exports.createOrder = onCall({ enforceAppCheck: APPCHECK, secrets: [KEY_ID, KEY_SECRET] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Login required");
  const { bookingId } = req.data;
  const ref = admin.firestore().doc(`bookings/${bookingId}`);
  const b = (await ref.get()).data();
  if (!b || b.customerId !== req.auth.uid) throw new HttpsError("permission-denied", "Not your booking");
  // amount always comes from the mechanic's quote stored in Firestore, never from the client
  const amount = b.quote;
  if (b.status !== "completed" || !(amount > 0)) throw new HttpsError("failed-precondition", "Booking not payable yet");
  if (b.paymentStatus === "paid") throw new HttpsError("already-exists", "Already paid");
  const rz = new Razorpay({ key_id: KEY_ID.value(), key_secret: KEY_SECRET.value() });
  const order = await rz.orders.create({ amount: Math.round(amount * 100), currency: "INR", receipt: bookingId });
  await ref.update({ orderId: order.id, amount });
  return { orderId: order.id, amount: order.amount, keyId: KEY_ID.value() };
});

// 2) Verify signature server-side, then record payment + receipt
exports.verifyPayment = onCall({ enforceAppCheck: APPCHECK, secrets: [KEY_SECRET] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Login required");
  const { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.data;
  const expected = crypto.createHmac("sha256", KEY_SECRET.value())
    .update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
  if (!safeEqual(expected, razorpay_signature)) throw new HttpsError("permission-denied", "Invalid signature");
  const db = admin.firestore();
  const bref = db.doc(`bookings/${bookingId}`);
  const b = (await bref.get()).data();
  if (!b || b.customerId !== req.auth.uid || b.orderId !== razorpay_order_id)
    throw new HttpsError("permission-denied", "Booking mismatch");
  const receipt = await recordPayment(bref, b, razorpay_payment_id, razorpay_order_id);
  return { ok: true, receipt };
});

// ---------------- Face verification (server-side matching) ----------------
// Templates live in faceTemplates/{uid}, which Firestore rules block from every client.
const THRESHOLD = 0.5;          // euclidean distance; face-api default is 0.6, 0.5 is stricter
const MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000;
const validDesc = (d) => Array.isArray(d) && d.length === 128 && d.every((x) => typeof x === "number" && isFinite(x));
const euclid = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

async function mechanicRef(req) {
  if (!req.auth) throw new HttpsError("unauthenticated", "Login required");
  const ref = admin.firestore().doc(`mechanics/${req.auth.uid}`);
  if (!(await ref.get()).exists) throw new HttpsError("permission-denied", "Mechanics only");
  return ref;
}

exports.enrollFace = onCall({ enforceAppCheck: APPCHECK }, async (req) => {
  const mref = await mechanicRef(req);
  const { descriptor, consent } = req.data;
  if (consent !== true) throw new HttpsError("failed-precondition", "Consent is required");
  if (!validDesc(descriptor)) throw new HttpsError("invalid-argument", "Invalid face data");
  const tref = admin.firestore().doc(`faceTemplates/${req.auth.uid}`);
  if ((await tref.get()).exists) throw new HttpsError("already-exists", "Face already enrolled. Delete it first to re-enroll.");
  await tref.set({ descriptor, fails: 0, lockedUntil: 0, createdAt: admin.firestore.FieldValue.serverTimestamp() });
  await mref.update({ faceEnrolled: true, faceConsentAt: admin.firestore.FieldValue.serverTimestamp() });
  return { ok: true };
});

exports.verifyFace = onCall({ enforceAppCheck: APPCHECK }, async (req) => {
  const mref = await mechanicRef(req);
  const { descriptor } = req.data;
  if (!validDesc(descriptor)) throw new HttpsError("invalid-argument", "Invalid face data");
  const tref = admin.firestore().doc(`faceTemplates/${req.auth.uid}`);
  const snap = await tref.get();
  if (!snap.exists) throw new HttpsError("failed-precondition", "Enroll your face first");
  const t = snap.data();
  if (t.lockedUntil > Date.now())
    throw new HttpsError("resource-exhausted", "Too many failed attempts. Try later or request manual verification.");
  if (euclid(t.descriptor, descriptor) < THRESHOLD) {
    await tref.update({ fails: 0, lockedUntil: 0 });
    await mref.update({ faceVerifiedAt: admin.firestore.FieldValue.serverTimestamp() });
    return { match: true };
  }
  const fails = (t.fails || 0) + 1;
  const locked = fails >= MAX_FAILS;
  await tref.update({ fails: locked ? 0 : fails, lockedUntil: locked ? Date.now() + LOCK_MS : 0 });
  return { match: false, attemptsLeft: Math.max(0, MAX_FAILS - fails) };
});

exports.deleteFace = onCall({ enforceAppCheck: APPCHECK }, async (req) => {
  const mref = await mechanicRef(req);
  const F = admin.firestore.FieldValue;
  await admin.firestore().doc(`faceTemplates/${req.auth.uid}`).delete();
  await mref.update({ faceEnrolled: false, faceVerified: false, available: false,
    faceVerifiedAt: F.delete(), faceConsentAt: F.delete() });
  return { ok: true };
});

// ---------------- Notifications + reviews (Firestore triggers) ----------------
const FV = admin.firestore.FieldValue;
const notify = (userId, title, body) =>
  admin.firestore().collection("notifications").add({ userId, title, body, read: false, createdAt: FV.serverTimestamp() });
const SAY = { accepted: "accepted", on_the_way: "on the way", arrived: "arrived", repairing: "being repaired", completed: "completed", rejected: "rejected" };

exports.onBookingCreated = onDocumentCreated("bookings/{id}", async (e) => {
  const b = e.data.data();
  await notify(b.mechanicId, "New booking request", `${b.customerName} needs ${b.service} for a ${b.vehicle}.`);
});

exports.onBookingUpdated = onDocumentUpdated("bookings/{id}", async (e) => {
  const a = e.data.before.data(), b = e.data.after.data();
  if (a.status !== b.status && SAY[b.status])
    await notify(b.customerId, `Booking ${SAY[b.status]}`, `${b.mechanicName}: your ${b.service} booking is ${SAY[b.status]}.`);
  if (a.paymentStatus !== "paid" && b.paymentStatus === "paid")
    await notify(b.mechanicId, "Payment received", `₹${b.quote} paid by ${b.customerName}.`);
});

exports.onReviewCreated = onDocumentCreated("reviews/{id}", async (e) => {
  const r = e.data.data();
  const db = admin.firestore();
  const ref = db.doc(`mechanics/${r.mechanicId}`);
  await db.runTransaction(async (t) => {
    const m = (await t.get(ref)).data() || {};
    const n = (m.ratingCount || 0) + 1;
    const avg = ((m.ratingAvg || 0) * (m.ratingCount || 0) + r.rating) / n;
    t.update(ref, { ratingCount: n, ratingAvg: Math.round(avg * 100) / 100 });
  });
  await notify(r.mechanicId, "New review", `A customer rated you ${r.rating}★.`);
});

// ---------------- Razorpay webhook (backup if the browser closes before verifyPayment) ----------------
// One place that records a payment; idempotent, so webhook + verifyPayment can both run safely.
async function recordPayment(bref, b, paymentId, orderId) {
  const db = admin.firestore();
  const receipt = `SM-${paymentId.replace(/^pay_/, "").slice(-8).toUpperCase()}`;
  await db.runTransaction(async (t) => {
    const pref = db.doc(`payments/${paymentId}`);
    if ((await t.get(pref)).exists) return;
    t.set(pref, {
      bookingId: bref.id, customerId: b.customerId, mechanicId: b.mechanicId, amount: b.quote,
      orderId, paymentId, status: "paid", receipt, createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    t.update(bref, { paymentStatus: "paid", receipt });
  });
  return receipt;
}

exports.razorpayWebhook = onRequest({ secrets: [WEBHOOK_SECRET] }, async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("POST only");
  const sig = req.get("x-razorpay-signature");
  if (!safeEqual(sig, hmacHex(WEBHOOK_SECRET.value(), req.rawBody))) return res.status(400).send("Bad signature");

  const entity = req.body?.payload?.payment?.entity;
  if (!["payment.captured", "order.paid"].includes(req.body?.event) || !entity?.order_id) return res.status(200).send("ignored");

  const q = await admin.firestore().collection("bookings").where("orderId", "==", entity.order_id).limit(1).get();
  if (q.empty) return res.status(200).send("no booking"); // 200 so Razorpay doesn't retry forever
  const doc = q.docs[0], b = doc.data();
  if (entity.amount !== Math.round(b.quote * 100)) {
    console.error("Webhook amount mismatch", entity.id, entity.amount, b.quote);
    return res.status(200).send("amount mismatch");
  }
  await recordPayment(doc.ref, b, entity.id, entity.order_id);
  return res.status(200).send("ok");
});
