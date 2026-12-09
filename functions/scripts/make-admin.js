// Usage (from /functions):  GOOGLE_APPLICATION_CREDENTIALS=serviceAccount.json node scripts/make-admin.js you@email.com
// Promotes an existing registered user to admin. Keep the service-account file OUT of git.
const admin = require("firebase-admin");
admin.initializeApp();
const email = process.argv[2];
if (!email) { console.error("Provide an email"); process.exit(1); }
(async () => {
  const u = await admin.auth().getUserByEmail(email);
  await admin.firestore().doc(`users/${u.uid}`).update({ role: "admin" });
  console.log(`${email} is now admin. Log out and back in.`);
})().catch((e) => { console.error(e.message); process.exit(1); });
