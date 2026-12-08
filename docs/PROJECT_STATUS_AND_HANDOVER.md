# Barbar Luxe Cuts — Project Status & Handover Document

**Last Updated:** 2026-12-08  
**Project Directory:** `E:\barbar new`  
**GitHub Repository:** `https://github.com/YUSUFALKHATIB123/Barbar-Luxe-Cuts`  
**Active Branch:** `main`  
**Firebase Project ID:** `barbar-luxe-cuts-yk-2026` (Firestore `(default)`, region `us-central1`)  
**Production Status:** **NOT DEPLOYED / NOT PRODUCTION-READY YET** (all recent changes are local + emulator-verified only; production Firebase rules, functions, indexes, and data have NOT been modified).

---

## A. Project Overview

**Barbar Luxe Cuts** is a commercial booking and salon operations management application for **one salon business operating multiple branches** in Turkey (`Europe/Istanbul`). It is **not** a multi-tenant SaaS platform or open marketplace.

### Intended Users & Roles
- **`owner`**: Central management across all branches (role/branch assignment via `setUserRole`, branch settings, closures/holidays, manual refunds, services/pricing, financial analytics, full read/write visibility).
- **`branch_manager`** (legacy alias `admin`): Operational management strictly scoped to their assigned branch (bookings, own-branch barbers enable/disable, shared branch service catalog & pricing, branch operating hours, financials, escalated cancellation requests).
- **`barber`**: Personal operational workflow (own assigned bookings only, walk-in bookings using branch catalog pricing, time-bound unavailability & early return, customer cancellation request decisions, barber-specific customer blocking, marking bookings completed, verifying transfer receipts).
- **`customer`** (legacy alias `user`): Self-service discovery of visible barbers (`publicBarbers`), real-time slot selection, booking creation, 1x self-reschedule (>=1h before appointment), cancellation requests, alternative time confirmation, and post-completion ratings/reviews.

### Architecture & Technology Stack
- **Frontend:** React 19, TypeScript 5.8, Vite 6.4, Capacitor 6 (Android/iOS webview packaging).
- **Backend:** Firebase Authentication (Google Sign-In + Custom Claims RBAC), Cloud Firestore, Firebase Storage, Firebase Cloud Functions v2 (Node 22, TypeScript).
- **Key Files:**
  - Security & Indexes: `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `firebase.json`
  - Cloud Functions: `functions/src/index.ts`, `functions/src/helpers.ts`, `functions/src/operations.ts`
  - Client Services & Config: `src/services/firebaseConfig.ts`, `src/services/FirebaseMock.ts`, `src/services/firestoreData.ts`, `src/services/NotificationService.ts`
  - Domain Utilities & Types: `src/types/index.ts`, `src/utils/bookingSlots.ts`, `src/utils/branchIdentity.ts`, `src/utils/translations.ts`
  - Primary Screens: `src/app/App.tsx`, `src/pages/AuthScreen.tsx`, `src/pages/ProfileSetup.tsx`, `src/pages/HomeScreen.tsx`, `src/pages/BarberProfileScreen.tsx`, `src/pages/PaymentScreen.tsx`, `src/pages/BookingHistory.tsx`, `src/pages/SettingsScreen.tsx`, `src/pages/BarberDashboard.tsx`, `src/pages/BranchManagerDashboard.tsx`
  - Initialization & Tests: `scripts/set-initial-owner.mjs`, `tests/*.test.mjs` (9 emulator test suites)
  - Historical Reports: `docs/PHASE_3_FINAL_REMEDIATION_REPORT.md`, `docs/PHASE_3_PROGRESS_LOG.md`

---

## B. Confirmed Business Decisions (FINAL — Do Not Change Without Owner Approval)

1. **Single Salon, Multi-Branch Model:** One business with multiple branches (NOT SaaS/marketplace). Roles: `owner`, `branch_manager`, `barber`, `customer`. Backend enforces all authorization via Firebase Auth Custom Claims.
2. **Shared Fixed Service Catalog per Branch:** There are **no** barber-specific service catalogs or barber-specific prices. `branchCatalog/{branchId}` is the sole authoritative source for prices and durations (45-minute fallback ONLY for legacy services missing a valid duration in `[15, 480]`). Owner manages all branches; Branch Manager manages own branch only; Barbers can view/select services but cannot create, edit, delete, or change prices.
3. **Timezone & Operating Hours:** All branches use **`Europe/Istanbul`** (UTC+3, fixed +180 min). **Sunday is a fixed weekly closure with no override.** Mon–Sat opening/closing hours are configured per branch in `branchSettings/{branchId}.operatingHours`.
4. **Advance Booking Window:** Customers, staff walk-ins, and reschedules are capped at a **fixed maximum of 4 days in advance** (not owner-configurable), enforced server-side.
5. **Atomic Slots & 1-Hour Pending Hold:** Customer bookings start `Pending` with a **1-hour server-authoritative slot hold** (`holdExpiresAt`) in `barberSlots/{barberUid}_{date}`. Expired holds release slots automatically on conflict checks and via scheduled `expirePendingHolds`.
6. **Barber Availability:** No fixed daily break schedule. Barbers set temporary time-bound unavailable periods (`setBarberUnavailability`) that end automatically at `unavailableUntil` or immediately on manual early return (`returnEarly: true`), with no manager approval required. Existing bookings are never silently deleted; overlapping conflicts are detected and returned.
7. **Holidays & Exceptional Closures:** Owner manually creates/edits/deletes official holidays and full-day or partial-day closures for selected branches (`manageBranchClosure`, no internet import, no recurring rules). Creating/expanding a closure cancels overlapping active bookings, releases slots, creates manual refund obligations (`status: 'due'`) for prepaid bookings, and enqueues persistent notifications (notification failures never reverse cancellations). Editing/deleting a closure to reopen slots never restores cancelled bookings and never sends customer notifications.
8. **Rescheduling:** Customers get **1 self-reschedule**, >= 1 hour before the original appointment; afterward they must contact the barber/manager via WhatsApp/chat. Staff/Owner have unlimited reschedules without consuming the customer's `rescheduleCount`. Staff can propose an alternative time while keeping the original booking & slot active until the customer confirms.
9. **Cancellation Requests & 30-Minute Escalation:** Customers submit a cancellation request (`requestBookingCancellation`, NOT immediate cancellation). It goes to the assigned barber first (`pending_barber`), keeping the booking & slot reserved, with a prompt encouraging direct WhatsApp contact. If unanswered after **30 minutes**, it automatically escalates to the branch manager (`pending_manager`, no invented secondary deadline). Approved cancellations release the slot, record the reason, and create a manual refund obligation if prepaid.
10. **No-Show Removed & Barber-Specific Blocking:** The No-show feature is **deliberately removed** (0 occurrences in code; never reintroduce). Barbers can block/unblock individual customers at their discretion (`setBarberCustomerBlock`) for **that barber only**—blocked customers can still book other barbers, and historical bookings/customer data are never altered.
11. **Ratings & Reviews:** Customers can rate 1–5 stars with optional comment (<= 1000 chars) **only after service completion** (`status === 'Completed'` or elapsed `Approved` end time), enforced server-side by `submitBookingReview`. Real average rating, count, and comments are stored in `publicBarbers` + `barberReviews` and displayed on barber profiles (no hardcoded `'5.0'`).
12. **Payments & Manual Refunds:** Bank transfers remain `paymentStatus: 'unverified'` until verified by staff (`verify_payment`). Cancelled/rejected prepaid transfers create a manual refund obligation (`refunds/{id}`, `status: 'due'`), never an automatic completed refund. The owner performs refunds outside the system and records amount, date, method, and reference via `recordManualRefund`.
13. **Notifications & Retries:** Persistent in-app `notifications` records track delivery status (`sent`, `failed`, `dead_letter`), attempts, and retry scheduling (`retryFailedNotifications`). No fake SMS/WhatsApp server delivery claims.
14. **Commission Rules:** Intentionally unconfigured until the owner decides them.

---

## C. Development History & Completed Work

- **Phase 1 & 1.2 (Security Foundation):** Replaced open Firestore Test Mode rules with least-privilege RBAC (`firestore.rules`), locked `storage.rules` (ownership + size/MIME limits + legacy receipt protection), removed client `'5500'` admin passcode, implemented Custom Claims (`setUserRole`), added `onAuthStateChanged` session restoration (`App.tsx`), created `scripts/set-initial-owner.mjs`. **Verified** via `tests/security.rules.test.mjs` & `tests/e2e.staging.test.mjs`.
- **Phase 2.1 (Branch Identity):** Created `src/utils/branchIdentity.ts`, fixed `HomeScreen` `'all'` branch overwrite bug, validated `PaymentScreen` booking payloads, added Owner branch switcher in `BranchManagerDashboard`. **Verified** via `tests/phase2-1.branch-identity.test.mjs`.
- **Phase 2.2, 2.2.1 & 2.2.2 (Public Barbers & Auth Fallback):** Separated private `users/{uid}` from customer-safe `publicBarbers/{barberUid}` projection synced by `syncPublicBarberOnUserWrite` Cloud Function; added `signInWithRedirect` + `getRedirectResult` fallback. **Verified** via `tests/phase2-2*.test.mjs`.
- **Phase 2.3 (Atomic Booking & Slots):** Implemented transactional `createBooking` & `cancelBooking` using non-PII `barberSlots/{barberUid}_{date}` with `clientRequestId` idempotency. **Verified** via `tests/phase2-3.atomic-booking.test.mjs`.
- **Phase 2.6 (Booking Lifecycle & Security Hardening):** Added `barberServices` index, closed cross-branch write holes (`financialRecords`, `salaries`, `bulkNotifications`, `coupons`, `barberAvailability`, `workingHours`), locked direct client `bookings` writes, implemented `createStaffBooking` (walk-ins), `updateBookingStatus`, `rescheduleBooking`, 45-min legacy fallback, 1-hour pending hold, Sunday closure, and peer-barber mutation isolation. Independently reviewed (Round 1 + Round 2 PASS). **Verified** via `tests/phase2-6.booking-lifecycle.test.mjs`.
- **Phase 3 (Full Business Rules Remediation & Local Testing Setup):**
  - Modularized Cloud Functions (`functions/src/helpers.ts`, `functions/src/operations.ts`, `functions/src/index.ts`).
  - Implemented shared branch catalog enforcement, `Europe/Istanbul` 4-day advance window, configurable branch operating hours, `setBarberUnavailability`, `manageBranchClosure`, `requestBookingCancellation`, `respondToCancellationRequest`, `setBarberCustomerBlock`, `submitBookingReview`, `recordManualRefund`, `expirePendingHolds`, `escalatePendingCancellations`, `retryFailedNotifications`, `runMaintenanceSweep`, server-side coupon redemption, `receiptUrl` validation, peer-barber `bookings` read isolation, and `favorites`/`publicBarbers`/`customerNotes`/`barberReports` rules fixes.
  - Independently cross-reviewed (Round 1 backend + frontend reviewers; Round 2 backend/security PASS with 0 Critical/High issues). **Verified** via `tests/phase3.full-remediation.test.mjs` and all 8 regression suites (69/69 tests passing).
  - Wired Owner-only user listing (`getAllUsers`) + staff role assignment (`setUserRole`) + dynamic Firestore branch loading (`getPublicBranches`) in `BranchManagerDashboard.tsx` and restricted barber branch reassignment to Owner only.

---

## D. Full Issue Register

| Issue | Area | Original Severity | Current Status | Evidence | Remaining Work |
|---|---|---|---|---|---|
| Peer-barber booking PII read & mutation exposure | Security / Rules / Functions | High | **FIXED AND VERIFIED** | `firestore.rules:143-167`, `functions/src/helpers.ts`, `tests/phase3.full-remediation.test.mjs` Test 2, Cross-Reviewer 1 Round 2 PASS | None |
| Cross-user `favorites` overwrite hijack | Security / Rules | High | **FIXED AND VERIFIED** | `firestore.rules:170-176`, `tests/phase3.full-remediation.test.mjs` Test 8, Round 2 PASS | None |
| Branch manager rating forgery on `publicBarbers` | Security / Rules | Medium | **FIXED AND VERIFIED** | `firestore.rules:114-134`, Round 2 PASS | None |
| `barberReports` cross-branch write & `customerNotes` update hijack | Security / Rules | Medium / Low | **FIXED AND VERIFIED** | `firestore.rules:311, 332`, Test 2, Round 2 PASS | None |
| Client-writable `coupons.usedCount` DoS | Security / Rules / Functions | Medium | **FIXED AND VERIFIED** | `firestore.rules:178-188`, `functions/src/index.ts`, Test 1 & Test 2 | Wire checkout coupon input UI in `PaymentScreen.tsx` |
| Shared fixed branch catalog (remove barber pricing/writes) | Catalog / Security | High | **FIXED AND VERIFIED** | `firestore.rules:315-327`, `functions/src/helpers.ts`, `FirebaseMock.ts`, Tests 2 & `e2e.staging` | Clean up legacy `services` tab UI in `BarberDashboard.tsx` |
| False refund obligations for unpaid walk-in bookings | Financial / Functions | High | **FIXED AND VERIFIED** | `functions/src/helpers.ts:320-325`, Test 8, Round 2 PASS | None |
| `manageBranchClosure` `update` not cancelling newly overlapping bookings | Operations / Functions | High | **FIXED AND VERIFIED** | `functions/src/operations.ts:242-391`, Round 2 PASS | Add dedicated emulator test for `update` expansion |
| `respondToCancellationRequest` / `cancelBooking` / `updateBookingStatus` on `Completed` bookings | Lifecycle / Functions | High / Medium | **FIXED AND VERIFIED** | `functions/src/operations.ts:519-521`, `functions/src/index.ts`, Round 2 PASS | None |
| 4-day advance limit & `Europe/Istanbul` server enforcement | Booking / Timezone | High | **FIXED AND VERIFIED** | `functions/src/helpers.ts`, `bookingSlots.ts`, Test 1 | Clean remaining `toISOString().split('T')[0]` in `BranchManagerDashboard.tsx` analytics |
| Time-bound barber unavailability & early return | Availability | Critical (UI) / High | **FIXED AND VERIFIED** | `functions/src/operations.ts`, `BarberDashboard.tsx`, Test 3 | Manual browser verification |
| Post-completion ratings & real `publicBarbers` aggregation | Ratings / Reviews | Critical (UI) / High | **FIXED AND VERIFIED** | `submitBookingReview`, `BarberProfileScreen.tsx`, `HomeScreen.tsx`, Test 7 | Manual browser verification |
| Owner role assignment & dynamic branch loading in Dashboard | Admin UX / RBAC | High | **IMPLEMENTED, NOT VERIFIED** *(SDK verified; browser UI awaiting manual test)* | `BranchManagerDashboard.tsx`, `FirebaseMock.getAllUsers`, `tsc`/`vite build` PASS | Manual browser verification by Owner |
| Silent `blob:` receipt fallback & broken PDF viewer | Payments / UX | High | **PARTIALLY FIXED** | Fixed in `FirebaseMock.ts`, `PaymentScreen.tsx`, `BarberDashboard.tsx`; `BranchManagerDashboard.tsx` cards still need View Receipt + PDF modal trigger | Wire View Receipt + PDF preview on `BranchManagerDashboard.tsx` cards |
| Missing Admin UI panels (Owner closures CRUD, manual refunds UI, manager escalated cancellations UI, barber unblock list UI, in-app notifications inbox UI, checkout coupon input) | Frontend UX | Critical (Cross-Reviewer 2) | **OPEN** *(Backend Cloud Functions & `FirebaseMock` wrappers are implemented & emulator-tested)* | `docs/PHASE_3_FINAL_REMEDIATION_REPORT.md` Section G | Build UI panels wired to existing `FirebaseMock` methods |
| `Completed` booking badge/filter & revenue counts in dashboard UI | Frontend UX | High | **PARTIALLY FIXED** | Fixed in `FirebaseMock.ts` P&L & `getBarberPerformance`; dashboard JSX badge/filter still treats `Completed` as fallback red | Add `'Completed'` filter & blue badge in `BarberDashboard.tsx` & `BranchManagerDashboard.tsx` |
| Staff `proposeAlternative` toggle in reschedule modals | Frontend UX | Critical (Cross-Reviewer 2) | **OPEN** *(Backend + customer confirm UI implemented)* | `HomeScreen.tsx` confirms proposals; staff modals do not pass `proposeAlternative: true` | Add checkbox/reason in staff reschedule modals |
| Pre-transaction TOCTOU reads & multi-branch coupon code collision | Backend Hardening | Medium | **OPEN** | Cross-Reviewer 1 Findings #7, #8, #11 | Move critical checks inside transaction, filter coupon by `branchId`, add composite indexes |
| Tailwind Play CDN (`index.html`), 1 MB bundle, `firebase-functions@^5.1.1` | Build / Performance | Medium | **OPEN** | `index.html:8`, `vite.config.ts`, `functions/package.json` | Bundle Tailwind CSS, add `React.lazy` + `manualChunks`, upgrade `firebase-functions` |
| Disabled-user splash redirect routing bug (`App.tsx`) | Auth UX | Medium | **OPEN** | `src/app/App.tsx:101-162`, `FirebaseMock.ts:182-186` | Preserve `authNotice` across `signOut()` and route to `AuthScreen` |
| Full Browser UI E2E across all 4 roles | QA / Verification | High | **OPEN** | Only smoke-check on Onboarding/Auth run in headless webview; `localhost` vs `127.0.0.1` popup/redirect quirk in headless webview | Perform manual browser testing in Chrome/Edge at `http://127.0.0.1:3000/` |
| Production Firebase deployment | Deployment | — | **NOT APPLICABLE** *(Intentionally deferred)* | Zero production mutations performed | Deploy only after all High UI & manual tests pass |

---

## E. Current Implementation Progress (Verified Against Live Local Emulators)

| Component | Status | Verification Detail |
|---|---|---|
| Owner-only user listing (`getAllUsers`) & role assignment UI (`setUserRole`) | **Completed** *(SDK verified; UI awaiting manual click-through)* | Implemented in `BranchManagerDashboard.tsx` & `FirebaseMock.ts`; `setUserRole` verified HTTP 200 for Owner, HTTP 403 for Branch Manager |
| Dynamic branch loading from Firestore | **Completed** *(code + build verified)* | `BranchManagerDashboard.tsx` loads `firebase.getPublicBranches()` instead of hardcoded `BRANCH_OPTIONS` |
| Owner vs Branch Manager barber branch reassignment guard | **Completed** | Branch reassignment `<select>` restricted to `isOwner`; Branch Manager retains own-branch operations |
| Local Emulator Test Environment *(in-memory while emulator daemon is running)* | **Verified active during session** | Confirmed live in `127.0.0.1:9099` / `8080`: `owner.local@test.local` (`owner`), `manager.istanbul@test.local` (`branch_manager`, `Istanbul Main`), `barber1.istanbul@test.local` & `barber2.istanbul@test.local` (`barber`, `Istanbul Main`), preserved existing Customer account, `branchSettings/Istanbul Main`, `branchCatalog/Istanbul Main` (3 services), `publicBarbers` (2 synced docs), 1 verified test booking (`300 ₺`, `barberSlots` reserved). *(Note: Emulator state is in-memory and resets if the emulator process stops.)* |
| Add Branch UI | **Deferred by Owner** | Explicitly deferred in Stage 2 |

---

## F. Testing & Verification Record

### 1. Automated Builds & Local Emulator Tests Passed
- `Set-Location "e:\barbar new\functions"; npm run build` → **PASS** (`EXIT=0`)
- `npx tsc --noEmit` → **PASS** (`EXIT=0`)
- `npm run build` (`vite build`) → **PASS** (`EXIT=0`, `dist/assets/index-DwZRvbiQ.js`, 2.61s)
- **All 9 Local Firebase Emulator Test Suites (69/69 tests, 0 failures):**
  1. `tests/phase3.full-remediation.test.mjs` (`auth,firestore,functions`) — **9/9 PASS**
  2. `tests/security.rules.test.mjs` (`auth,firestore,storage`) — **9/9 PASS**
  3. `tests/e2e.staging.test.mjs` (`auth,firestore,storage`) — **6/6 PASS**
  4. `tests/phase2-1.branch-identity.test.mjs` (`auth,firestore`) — **4/4 PASS**
  5. `tests/phase2-2.live-data-auth.test.mjs` (`auth,firestore`) — **5/5 PASS**
  6. `tests/phase2-2-1.public-barbers-security.test.mjs` (`auth,firestore`) — **6/6 PASS**
  7. `tests/phase2-2-2.functions-sync.test.mjs` (`auth,firestore,functions`) — **8/8 PASS**
  8. `tests/phase2-3.atomic-booking.test.mjs` (`auth,firestore,functions`) — **9/9 PASS**
  9. `tests/phase2-6.booking-lifecycle.test.mjs` (`auth,firestore,functions`) — **13/13 PASS**
- **Live Emulator Workflow Verification (SDK):** Owner `getAllUsers` (5), `setUserRole` for 2 barbers (HTTP 200), `syncPublicBarberOnUserWrite` (2 `publicBarbers`), Manager `setUserRole` blocked (HTTP 403) & unscoped `users` list denied, both Barbers sign-in + own-booking queries, Customer discovery (2 barbers, 3 services) + real `createBooking` (HTTP 200, `barberSlots` reserved).

### 2. Code Inspection Completed
- Two-round independent adversarial cross-review completed on backend/rules (`Cross-Reviewer 1` Round 2 **PASS** — 0 Critical/High issues).
- One-round independent review completed on frontend (`Cross-Reviewer 2` — core Critical/High issues fixed; remaining admin UI panels logged in Section D).

### 3. Manual Browser Testing Completed
- **Smoke check only:** Onboarding screen and Auth screen verified in headless inspection browser at `http://localhost:3000/` and `http://127.0.0.1:3000/` (HTTP 200, 0 console errors, 0 failed network requests, 0 production Firebase traffic).
- **Full interactive browser E2E across Customer, Barber, Branch Manager, and Owner roles has NOT been completed yet** and requires the owner's manual testing in Chrome/Edge at `http://127.0.0.1:3000/`.

### 4. External Integrations Verified
- **None in production.** Real Google OAuth (production), FCM push delivery, Cloud Scheduler (Blaze), WhatsApp Business API, SMS, and live Firebase Hosting/Functions deployment have **not** been tested against production.

---

## G. Remaining Work — Prioritized Roadmap

1. **Critical Security & Correctness Hardening (Backend):**
   - Move `barberBlocks`/`barberAvailability`/`branchClosures` reads inside transactions (TOCTOU hardening).
   - Filter coupon lookup in `createBooking` by `branchId` + add composite indexes (`coupons(code,isActive)`, `bookings(branchName,date)`, `bookings(cancellationRequest.status,cancellationRequest.escalateAt)`).
   - Add emulator test for `manageBranchClosure` `update` expansion.
2. **Functional UI Gaps (Wiring Existing Cloud Functions):**
   - `BranchManagerDashboard.tsx`: Owner closures/holidays CRUD modal (`manageBranchClosure`), manual refunds tab/modal (`getRefunds` / `recordManualRefund`), escalated `pending_manager` cancellation approval UI (`respondToCancellationRequest`), View Receipt + PDF preview on booking cards, and editable operating hours inputs in Settings.
   - `PaymentScreen.tsx`: Checkout coupon code input forwarded to `createBooking`.
   - `BarberDashboard.tsx`: Customer unblock list UI (`getBarberBlocks` + `setBarberCustomerBlock(..., false)`), `proposeAlternative` toggle in reschedule modal, remove obsolete barber `services` tab.
   - Global in-app Notifications inbox (`getUserNotifications` / `markNotificationRead`).
3. **UI/UX Improvements:**
   - Add `'Completed'` status filter & blue badge in dashboards; replace remaining `toISOString().split('T')[0]` UTC dates in `BranchManagerDashboard.tsx`; fix disabled-user splash routing in `App.tsx`; replace remaining `SAR`/`ريال` labels with `₺`.
4. **Manual Testing (Owner):**
   - Test all 4 roles end-to-end in Chrome/Edge at `http://127.0.0.1:3000/` with local Emulators running.
5. **External Integrations (Requires Real Credentials/Services):**
   - Production Firebase Blaze plan (for `onSchedule` functions), FCM web/mobile push tokens, real bank IBAN configuration (replace placeholder Ziraat IBAN in `PaymentScreen.tsx`).
6. **Production Readiness:**
   - Replace Tailwind Play CDN with bundled Tailwind CSS, code-split dashboards (`React.lazy` + `manualChunks`), upgrade `firebase-functions`, and run staged deployment checklist only with explicit owner approval.

---

## H. NEXT SESSION — START HERE

- **Repository & Branch:** Open `E:\barbar new` on branch **`main`** (GitHub: `https://github.com/YUSUFALKHATIB123/Barbar-Luxe-Cuts`). Preserve all 8 `backup/*` branches. Never touch other local copies (`E:\Barbar`, `E:\Barbar new1`, `E:\عرس محمد\barbar new`).
- **Read First:**
  1. `docs/PROJECT_STATUS_AND_HANDOVER.md` (this file)
  2. `docs/PHASE_3_FINAL_REMEDIATION_REPORT.md`
  3. `firestore.rules` and `functions/src/index.ts`
- **Last Completed Task:** Phase 3 full backend/rules remediation + Owner-only user listing (`getAllUsers`), staff role assignment (`setUserRole`), and dynamic Firestore branch loading in `BranchManagerDashboard.tsx`, plus local Emulator setup (Owner, Branch Manager, 2 Barbers, `Istanbul Main`, 3 services).
- **What Remains Unfinished:** Secondary admin/checkout UI panels listed in Section G #2 (closures UI, refunds UI, escalated cancellations UI, unblock list UI, notifications inbox UI, coupon checkout input), frontend UI polish (Section G #3), and production build hardening (Section G #6).
- **Exact Next Recommended Action:** Wait for the owner's feedback from manual browser testing at `http://127.0.0.1:3000/`, then implement the highest-priority remaining UI panels in `BranchManagerDashboard.tsx` / `BarberDashboard.tsx` / `PaymentScreen.tsx` using the already-tested `FirebaseMock` Cloud Function wrappers.
- **Do NOT Change Without Asking the Owner:** Any confirmed business rule in Section B, commission rules (stay unconfigured), single-salon/multi-branch architecture, or ANY production Firebase resource (never deploy or touch production data without explicit authorization).
- **Manual Testing Rule:** The owner personally performs manual application testing in their desktop browser; start local services with Java in `PATH` (`firebase emulators:start --project barbar-luxe-cuts-yk-2026 --only "auth,firestore,storage,functions"`) and `$env:VITE_USE_FIREBASE_EMULATORS = "true"; npm run dev`.
