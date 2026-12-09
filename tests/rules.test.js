// Run with:  npm run test:rules   (needs Java 11+ for the Firestore emulator)
import { readFileSync } from "fs";
import { beforeAll, afterAll, beforeEach, describe, it } from "vitest";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, addDoc, collection, Timestamp } from "firebase/firestore";

let env;
beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "spot-mechanic-test",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});
afterAll(() => env.cleanup());

const hoursAgo = (h) => Timestamp.fromMillis(Date.now() - h * 3600 * 1000);
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const S = (p, d) => setDoc(doc(db, p), d);
    await S("users/admin1", { role: "admin", name: "Admin" });
    await S("users/cust1", { role: "customer", name: "Cust" });
    await S("users/cust2", { role: "customer", name: "Blocked", blocked: true });
    await S("users/mech1", { role: "mechanic", name: "Mech" });
    await S("mechanics/mech1", { name: "Mech", approved: true, profileComplete: true, available: false, faceVerified: false, faceEnrolled: true, faceVerifiedAt: hoursAgo(1) });
    await S("wallets/mech1", { registrationPaid: true, balance: 0 });
    await S("wallets/mech4", { registrationPaid: true, balance: 0 });
    await S("mechanics/mech2", { name: "Unapproved", approved: false, available: false, faceVerified: false, faceEnrolled: false });
    await S("mechanics/mech3", { name: "Stale", approved: true, profileComplete: true, available: false, faceVerified: false, faceEnrolled: true, faceVerifiedAt: hoursAgo(13) });
    await S("mechanics/mech4", { name: "AdminVerified", approved: true, profileComplete: true, available: false, faceVerified: true, faceEnrolled: false });
    await S("mechanics/mech5", { name: "NoProfile", approved: true, available: false, faceVerified: true, faceEnrolled: false });
    await S("services/puncture", { name: "Puncture", active: true });
    for (const id of ["mech2", "mech3", "mech4", "mech5"]) await S(`users/${id}`, { role: "mechanic", name: id, phone: "9000000099" });
    await S("users/mech1", { role: "mechanic", name: "Mech", phone: "9000000001" });
    await S("bookings/b1", { customerId: "cust1", mechanicId: "mech1", status: "pending", paymentStatus: "unpaid", service: "puncture", customerPhone: "9000000002" });
    await S("bookings/active1", { customerId: "cust1", mechanicId: "mech1", status: "accepted", paymentStatus: "unpaid" });
    await S("bookings/arrived1", { customerId: "cust1", mechanicId: "mech1", status: "arrived", paymentStatus: "unpaid" });
    await S("bookings/done1", { customerId: "cust1", mechanicId: "mech1", status: "completed", paymentStatus: "unpaid" });
    await S("bookings/paid1", { customerId: "cust1", mechanicId: "mech1", status: "completed", paymentStatus: "paid", quote: 300 });
    await S("faceTemplates/mech1", { descriptor: [] });
    await S("notifications/n1", { userId: "cust1", title: "Hi", body: "x", read: false });
    await S("payments/pay_1", { customerId: "cust1", mechanicId: "mech1", amount: 100 });
  });
});
const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const validBooking = { customerId: "cust1", mechanicId: "mech1", status: "pending", paymentStatus: "unpaid", service: "battery" };

describe("users", () => {
  it("cannot self-register as admin", () => assertFails(setDoc(doc(as("new1"), "users/new1"), { role: "admin", name: "x" })));
  it("can register as customer or mechanic", async () => {
    await assertSucceeds(setDoc(doc(as("n1"), "users/n1"), { role: "customer", name: "x" }));
    await assertSucceeds(setDoc(doc(as("n2"), "users/n2"), { role: "mechanic", name: "x" }));
  });
  it("cannot change own role or unblock self", async () => {
    await assertFails(updateDoc(doc(as("cust1"), "users/cust1"), { role: "admin" }));
    await assertFails(updateDoc(doc(as("cust2"), "users/cust2"), { blocked: false }));
  });
  it("cannot read someone else's profile; admin can", async () => {
    await assertFails(getDoc(doc(as("cust1"), "users/mech1")));
    await assertSucceeds(getDoc(doc(as("admin1"), "users/mech1")));
  });
  it("admin can block a customer", () => assertSucceeds(updateDoc(doc(as("admin1"), "users/cust1"), { blocked: true })));
});

describe("mechanics", () => {
  it("cannot approve self or fake verification fields", async () => {
    const db = as("mech2");
    await assertFails(updateDoc(doc(db, "mechanics/mech2"), { approved: true }));
    await assertFails(updateDoc(doc(db, "mechanics/mech2"), { faceVerified: true }));
    await assertFails(updateDoc(doc(db, "mechanics/mech1"), { faceVerifiedAt: Timestamp.now() }));
    await assertFails(updateDoc(doc(as("mech1"), "mechanics/mech1"), { ratingAvg: 5 }));
  });
  it("registers unapproved only", async () => {
    const base = { name: "n", available: false, faceVerified: false };
    await assertFails(setDoc(doc(as("m9"), "mechanics/m9"), { ...base, approved: true }));
    await assertSucceeds(setDoc(doc(as("m9"), "mechanics/m9"), { ...base, approved: false }));
  });
  it("can go available only if approved AND face-verified recently (or admin-verified)", async () => {
    await assertSucceeds(updateDoc(doc(as("mech1"), "mechanics/mech1"), { available: true }));
    await assertFails(updateDoc(doc(as("mech2"), "mechanics/mech2"), { available: true })); // not approved
    await assertFails(updateDoc(doc(as("mech3"), "mechanics/mech3"), { available: true })); // stale check
    await assertSucceeds(updateDoc(doc(as("mech4"), "mechanics/mech4"), { available: true })); // admin-verified
    await assertFails(updateDoc(doc(as("mech5"), "mechanics/mech5"), { available: true })); // profile incomplete
  });
  it("can always go offline and update location", async () => {
    await assertSucceeds(updateDoc(doc(as("mech3"), "mechanics/mech3"), { available: false, location: { lat: 1, lng: 2 } }));
  });
  it("admin can approve", () => assertSucceeds(updateDoc(doc(as("admin1"), "mechanics/mech2"), { approved: true })));
});

describe("bookings", () => {
  it("customer can create a valid booking", () => assertSucceeds(addDoc(collection(as("cust1"), "bookings"), validBooking)));
  it("cannot create as someone else, pre-paid, or with a quote", async () => {
    const db = as("cust1");
    await assertFails(addDoc(collection(db, "bookings"), { ...validBooking, customerId: "other" }));
    await assertFails(addDoc(collection(db, "bookings"), { ...validBooking, paymentStatus: "paid" }));
    await assertFails(addDoc(collection(db, "bookings"), { ...validBooking, quote: 1 }));
    await assertFails(addDoc(collection(db, "bookings"), { ...validBooking, status: "completed" }));
  });
  it("blocked customer cannot book", () => assertFails(addDoc(collection(as("cust2"), "bookings"), { ...validBooking, customerId: "cust2" })));
  it("only the customer, their mechanic and admin can read", async () => {
    await assertSucceeds(getDoc(doc(as("cust1"), "bookings/b1")));
    await assertSucceeds(getDoc(doc(as("mech1"), "bookings/b1")));
    await assertSucceeds(getDoc(doc(as("admin1"), "bookings/b1")));
    await assertFails(getDoc(doc(as("mech2"), "bookings/b1")));
    await assertFails(getDoc(doc(anon(), "bookings/b1")));
  });
  it("customer cannot update a booking", () => assertFails(updateDoc(doc(as("cust1"), "bookings/b1"), { status: "completed" })));
  it("mechanic must move status one valid step at a time", async () => {
    const db = as("mech1");
    await assertFails(updateDoc(doc(db, "bookings/b1"), { status: "completed" }));
    await assertFails(updateDoc(doc(db, "bookings/b1"), { status: "arrived" }));
    await assertSucceeds(updateDoc(doc(db, "bookings/b1"), { status: "accepted" }));
    await assertSucceeds(updateDoc(doc(db, "bookings/arrived1"), { status: "repairing" }));
  });
  it("another mechanic cannot touch it", () => assertFails(updateDoc(doc(as("mech2"), "bookings/b1"), { status: "accepted" })));
  it("mechanic cannot change other fields", async () => {
    const db = as("mech1");
    await assertFails(updateDoc(doc(db, "bookings/b1"), { paymentStatus: "paid" }));
    await assertFails(updateDoc(doc(db, "bookings/b1"), { mechanicId: "mech2" }));
  });
  it("mechanic cannot mark a job completed from the client", () =>
    assertFails(updateDoc(doc(as("mech1"), "bookings/arrived1"), { status: "completed" })));
  it("copies only the mechanic's own phone when accepting", async () => {
    const db = as("mech1");
    await assertSucceeds(updateDoc(doc(db, "bookings/b1"), { status: "accepted", mechanicPhone: "9000000001" }));
    await assertFails(updateDoc(doc(db, "bookings/active1"), { mechanicPhone: "111" }));
  });
  it("quote must be 1..100000 and cannot change after payment", async () => {
    const db = as("mech1");
    await assertSucceeds(updateDoc(doc(db, "bookings/arrived1"), { quote: 450 }));
    await assertFails(updateDoc(doc(db, "bookings/arrived1"), { quote: -5 }));
    await assertFails(updateDoc(doc(db, "bookings/arrived1"), { quote: 999999 }));
    await assertFails(updateDoc(doc(db, "bookings/paid1"), { quote: 1 }));
  });
});

describe("payments, face templates, notifications", () => {
  it("clients can never write payments", async () => {
    await assertFails(setDoc(doc(as("cust1"), "payments/pay_x"), { customerId: "cust1", amount: 1 }));
    await assertFails(setDoc(doc(as("admin1"), "payments/pay_x"), { amount: 1 }));
  });
  it("payment readable by its customer, mechanic and admin only", async () => {
    await assertSucceeds(getDoc(doc(as("cust1"), "payments/pay_1")));
    await assertSucceeds(getDoc(doc(as("mech1"), "payments/pay_1")));
    await assertFails(getDoc(doc(as("mech2"), "payments/pay_1")));
  });
  it("face templates are unreachable from every client, even admin and owner", async () => {
    await assertFails(getDoc(doc(as("mech1"), "faceTemplates/mech1")));
    await assertFails(getDoc(doc(as("admin1"), "faceTemplates/mech1")));
    await assertFails(setDoc(doc(as("mech1"), "faceTemplates/mech1"), { descriptor: [1] }));
  });
  it("notifications: owner may only flip `read`", async () => {
    await assertSucceeds(updateDoc(doc(as("cust1"), "notifications/n1"), { read: true }));
    await assertFails(updateDoc(doc(as("cust1"), "notifications/n1"), { title: "hacked" }));
    await assertFails(getDoc(doc(as("mech1"), "notifications/n1")));
    await assertFails(addDoc(collection(as("cust1"), "notifications"), { userId: "cust1", title: "x" }));
  });
});

describe("reviews & complaints", () => {
  const review = (over = {}) => ({ bookingId: "done1", customerId: "cust1", mechanicId: "mech1", rating: 5, comment: "", ...over });
  it("review: own completed booking, doc id = booking id, once only", async () => {
    const db = as("cust1");
    await assertSucceeds(setDoc(doc(db, "reviews/done1"), review()));
    await assertFails(setDoc(doc(db, "reviews/done1"), review({ rating: 1 }))); // second write = update → denied
  });
  it("review rejected for incomplete booking, bad rating, or wrong id", async () => {
    const db = as("cust1");
    await assertFails(setDoc(doc(db, "reviews/b1"), review({ bookingId: "b1" })));
    await assertFails(setDoc(doc(db, "reviews/done1"), review({ rating: 6 })));
    await assertFails(setDoc(doc(db, "reviews/random"), review()));
    await assertFails(setDoc(doc(db, "reviews/done1"), review({ mechanicId: "mech2" })));
  });
  it("complaint: only about own booking; only admin can resolve", async () => {
    const c = { bookingId: "b1", customerId: "cust1", text: "overcharged me", status: "open" };
    const ref = await assertSucceeds(addDoc(collection(as("cust1"), "complaints"), c));
    await assertFails(addDoc(collection(as("mech1"), "complaints"), { ...c, customerId: "mech1" }));
    await assertFails(updateDoc(doc(as("cust1"), `complaints/${ref.id}`), { status: "resolved" }));
    await assertSucceeds(updateDoc(doc(as("admin1"), `complaints/${ref.id}`), { status: "resolved" }));
  });
});

describe("private tracking, wallet, and OTP", () => {
  const live = { mechanicId: "mech1", customerId: "cust1", lat: 10.81, lng: 78.68, active: true };
  it("shares live GPS only with the assigned customer, mechanic, and admin", async () => {
    await assertSucceeds(setDoc(doc(as("mech1"), "liveLocations/active1"), live));
    await assertFails(setDoc(doc(as("mech1"), "liveLocations/b1"), live));
    await assertSucceeds(getDoc(doc(as("cust1"), "liveLocations/active1")));
    await assertSucceeds(getDoc(doc(as("admin1"), "liveLocations/active1")));
    await assertFails(getDoc(doc(as("cust2"), "liveLocations/active1")));
    await assertFails(setDoc(doc(as("cust1"), "liveLocations/active1"), live));
  });
  it("clients cannot write wallets or read another mechanic's wallet", async () => {
    await assertFails(setDoc(doc(as("mech1"), "wallets/mech1"), { balance: 9999, registrationPaid: true }));
    await assertFails(getDoc(doc(as("cust1"), "wallets/mech1")));
    await assertSucceeds(getDoc(doc(as("mech1"), "wallets/mech1")));
  });
  it("OTP codes are visible to the customer only", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "orderOtps/active1"), { code: "123456", customerId: "cust1", mechanicId: "mech1", used: false });
    });
    await assertSucceeds(getDoc(doc(as("cust1"), "orderOtps/active1")));
    await assertFails(getDoc(doc(as("mech1"), "orderOtps/active1")));
    await assertFails(getDoc(doc(as("admin1"), "orderOtps/active1")));
  });
});

describe("mechanic profile & services", () => {
  it("mechanic can edit own profile fields; oversized bio is rejected", async () => {
    const ref = doc(as("mech1"), "mechanics/mech1");
    await assertSucceeds(updateDoc(ref, { experienceYears: 5, shopAddress: "12 Main Rd, Trichy", bio: "ok", services: ["puncture"] }));
    await assertFails(updateDoc(ref, { bio: "x".repeat(301) }));
    await assertFails(updateDoc(ref, { services: "puncture" }));
  });
  it("any signed-in user reads services; only admin writes", async () => {
    await assertSucceeds(getDoc(doc(as("cust1"), "services/puncture")));
    await assertFails(setDoc(doc(as("cust1"), "services/evil"), { name: "x", active: true }));
    await assertFails(updateDoc(doc(as("mech1"), "services/puncture"), { active: false }));
    await assertSucceeds(setDoc(doc(as("admin1"), "services/ac-repair"), { name: "AC repair", active: true }));
  });
});
