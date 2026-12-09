# Spot Mechanic – Live Mechanic Finder (Stage 1)

## Setup
1. `npm install`
2. Create a Firebase project → enable **Authentication (Email/Password)**, **Firestore**, **Storage**.
3. `cp .env.example .env` and fill the Firebase web-app config.
4. Deploy rules: `firebase deploy --only firestore:rules`
5. `npm run dev`

## Create an admin
Register normally, then in Firebase console → Firestore → `users/<uid>` change `role` to `admin`.
(Clients cannot self-register as admin – rules block it.)

## Approving mechanics
Mechanic registers → Admin dashboard → Approve → mechanic can go available and appear on customer map.
Note: the customer map query needs no extra index (two equality filters).

## Razorpay (Cloud Functions, needs Blaze plan)
```
cd functions && npm install
firebase functions:secrets:set RAZORPAY_KEY_ID
firebase functions:secrets:set RAZORPAY_KEY_SECRET
firebase deploy --only functions
```
Use Razorpay **test** keys only. Secret never reaches frontend.

## Test flow
Two browsers: customer + mechanic (approved & available) → book → accept → advance statuses.
Geolocation needs HTTPS or localhost.

## Stage 2 – Payments
- Mechanic sets a **service charge (quote)** once they arrive; customer can pay after status = Completed.
- Amount is read server-side from `bookings/{id}.quote` (client cannot tamper with it).
- Razorpay test card: `4111 1111 1111 1111`, any future expiry, any CVV, any OTP. UPI test: `success@razorpay`.
- After verification the booking shows **Paid** and a downloadable receipt.

## Stage 3 – Face verification
- `npm install` runs a postinstall script that copies the face-api model weights into `public/models`.
- Camera needs HTTPS (or localhost).
- Flow: mechanic consents → scans face (3 frames averaged → 128-number template) → server stores template
  in `faceTemplates/{uid}` (blocked from all clients) → before going available, mechanic re-verifies (valid 12h).
- Server-side matching (`verifyFace`), threshold 0.5, lock for 15 min after 5 failures.
- Raw photos are never captured, uploaded or stored. "Delete face data" removes the template.
- Fallback: mechanic taps "Request manual verification" → Admin dashboard shows it → admin clicks "Verify manually".
- Firestore rules block mechanics from setting `approved`, `faceVerified`, `faceVerifiedAt`; going available is
  enforced in rules (approved + fresh face check or admin-verified), not just in the UI.
- Deploy: `firebase deploy --only firestore:rules,functions`

**Known limits:** no liveness detection (a photo/video of the mechanic could fool it) – add a liveness step
before production. A face template is biometric data: check Indian DPDP Act obligations before real use.

## Stage 4 – Admin analytics, reviews, notifications, photos, complaints
- **Admin tabs:** Overview (stat cards + 3 charts), Mechanics (approve / face manual-verify), Customers (block/unblock),
  Bookings & Payments (CSV export), Complaints (resolve).
- **Reviews:** customer rates a completed booking (1 review per booking, enforced by rules). A Cloud Function keeps
  `ratingAvg` / `ratingCount` on the mechanic; mechanics can't edit those fields.
- **Notifications:** Cloud Functions create them on new booking, status change, payment and review. Bell icon in the navbar.
- **Profile photo:** click the avatar in the navbar. Resized to 256px JPEG in-browser (strips EXIF/GPS), stored at `avatars/{uid}`.
- **Complaints:** customers use "Report a problem" on a booking; admin resolves.
- **Region:** triggers must run in your Firestore region. Set `REGION` in `functions/index.js` and
  `VITE_FUNCTIONS_REGION` in `.env` to the same value (e.g. `asia-south1`).
- Deploy everything: `firebase deploy --only firestore:rules,storage,functions`

## Stage 5 – Hardening & deployment
- **Liveness:** face enroll/verify now asks the mechanic to look straight → turn head to a random side → look straight,
  then captures the template. Stops photos and simple replayed clips. It is a client-side check, so it does not stop
  someone who calls the Cloud Function directly – see "Going further".
- **Code-splitting:** dashboards are lazy-loaded; firebase and leaflet are separate chunks; face-api loads only on demand.
- **Error boundary** shows a reload screen instead of a blank page.
- **Tests:** `npm test` (vitest) covers distance maths and the booking status order.
- **Make an admin from the terminal:** `cd functions && GOOGLE_APPLICATION_CREDENTIALS=serviceAccount.json node scripts/make-admin.js you@email.com`
- **Deploy frontend (Netlify):** build `npm run build`, publish `dist`. `public/_redirects` handles React Router.
  Add the `VITE_*` variables in Netlify settings. Never commit `.env` or service-account files (`.gitignore` covers them).

### Going further (not done)
Self-host OSRM instead of the public demo server · Firebase App Check to stop non-app clients calling functions ·
move the face check behind App Check + a server-issued challenge nonce · Razorpay webhooks as a backup to client-side
verification · pagination for admin lists · Firestore emulator tests for security rules.

## Stage 6 – Webhook backup + App Check
**Razorpay webhook** (`razorpayWebhook`): if the customer's browser closes after paying, Razorpay calls this function and the
booking is still marked Paid. Signature-checked, amount-checked against the stored quote, idempotent with `verifyPayment`.
1. `firebase functions:secrets:set RAZORPAY_WEBHOOK_SECRET` (any long random string)
2. `firebase deploy --only functions` → copy the `razorpayWebhook` URL from the output
3. Razorpay Dashboard (Test Mode) → Settings → Webhooks → Add: that URL, same secret, event **payment.captured**

**App Check** (optional, blocks requests from outside your app):
1. Firebase console → App Check → register your web app with reCAPTCHA v3 → put the site key in `VITE_RECAPTCHA_SITE_KEY`
2. In dev the console prints a debug token – add it under App Check → Manage debug tokens
3. Once it works, set `ENFORCE_APP_CHECK=true` in `functions/.env` (copy `.env.example`) and redeploy functions
4. Then enable enforcement for Firestore/Storage in the console. Do this last, otherwise you lock yourself out.

## Stage 7 – Rules tests + self-hosted routing
- **Security-rules tests:** `npm run test:rules` starts the Firestore emulator and runs `tests/rules.test.js`
  (~35 cases: no self-promotion to admin, status can't skip steps, payments/face templates unreachable from clients,
  one review per completed booking, blocked users can't book, …). Needs Java 11+. `npm test` skips these.
- **Rules tightened while writing the tests:** mechanics can only move a booking one valid status step, can't change the
  quote after payment (quote must be 1–100000), bookings can't be created with a quote/order fields, mechanics can read
  their own payments, complaints must reference the customer's own booking.
- **Routing:** `routing/` has a Docker setup for your own OSRM server; point `VITE_OSRM_URL` at it.

## Stage 8 – Mechanic profile + managed services
- **Mechanic profile** (spec: "complete profile, upload photo"): experience, shop address, bio, services offered. Needs the
  avatar photo first. A mechanic can't go available until the profile is complete (UI + rules). Note `profileComplete` is
  set by the client, so the real gate is still **admin approval** – the Admin → Mechanics tab shows experience/address.
- **Services collection** (spec: `services`): Admin → Services → "Load defaults", then add / hide services. Customers only see
  active ones and only mechanics who offer the chosen service. Until you load them, built-in defaults are used.
- **Privacy:** new mechanic documents no longer store the phone number (it stays in the private `users` doc; admin reads it there).
  Existing mechanic docs may still contain `phone` – delete the field in the console if you want it gone.
- The spec's `locations` collection is not used: live position is kept on each mechanic document, which gives the same
  real-time tracking with one listener instead of two.
