# Barbar Luxe Cuts — Project Status & Handover

**Last Updated:** 2026-12-10  
**Branch:** `main`  
**Deployment Status:** Local development & Firebase Emulator testing only (**not deployed to production**).

> This document is the single continuation guide for future sessions. It avoids repeating the public [README.md](../README.md) and excludes all private credentials, account identifiers, and production project details.

---

## 1. Project Summary

**Barbar Luxe Cuts** is a single-salon, multi-branch appointment booking and operations management app for Turkey (`Europe/Istanbul`). It supports four roles (`owner`, `branch_manager`, `barber`, `customer`) using React 19, TypeScript, Vite, Capacitor, Firebase Auth (Custom Claims RBAC), Cloud Firestore, Firebase Storage, and Cloud Functions v2.

---

## 2. Confirmed Business Decisions (Do Not Change Without Owner Approval)

| Area | Final Decision |
|---|---|
| **Business Model** | Single salon with multiple branches (not a multi-tenant SaaS or marketplace). |
| **Service Catalog** | One shared, fixed service catalog per branch (`branchCatalog`). No barber-specific service catalogs or barber-specific pricing. Owner manages all branches; Branch Manager manages own branch only; Barbers are read-only. 45-min fallback applies only to legacy services without a configured duration. |
| **Timezone & Hours** | `Europe/Istanbul` (UTC+3). **Sunday is a fixed weekly closure with no override.** Mon–Sat hours are configured per branch. |
| **Advance Window** | Fixed **4-day maximum** advance booking window (customer bookings, walk-ins, and reschedules), enforced server-side. |
| **Pending Hold** | Customer bookings start `Pending` with a **1-hour server-authoritative slot hold**. |
| **Barber Availability** | No fixed daily break schedule. Time-bound temporary unavailability with automatic expiry and manual early return (no manager approval required). Conflicting bookings are flagged, never silently deleted. |
| **Holidays & Closures** | Owner manually creates/edits/deletes full-day or partial-day closures (no internet import, no recurring rules). Creating/expanding a closure cancels overlapping bookings, releases slots, creates manual refund obligations for prepaid bookings, and queues customer notifications (notification failure never reverses cancellation). Reopening slots never restores cancelled bookings or notifies customers. |
| **Rescheduling** | Customer: 1 self-reschedule, >= 1 hour before appointment. Staff/Owner: unlimited without consuming customer allowance. Staff can propose an alternative time while keeping the original booking active until confirmed. |
| **Cancellations** | Customer submits a cancellation request (not immediate cancellation). Assigned barber responds first; unanswered requests auto-escalate to Branch Manager after **30 minutes** (no invented manager deadline). Original slot stays reserved while pending. |
| **No-Show & Blocking** | No-show feature is permanently removed. Barbers may block/unblock individual customers for **that barber only** without affecting other barbers or historical records. |
| **Ratings & Reviews** | 1–5 stars + optional comment, eligible **only after service completion** (enforced server-side). Real average rating, count, and comments appear on barber profiles. |
| **Payments & Refunds** | Bank transfers require manual staff verification. Cancelled/rejected prepaid transfers create a manual refund obligation (`due`), never an automatic refund; owner records out-of-band refunds manually. |
| **Commissions** | Unconfigured until the salon owner decides the policy. |

---

## 3. Implementation & Verification Status

### Completed & Emulator-Verified (Backend, Rules, Core Frontend)
- Role-based access control via Firebase Auth Custom Claims, least-privilege Firestore & Storage rules, and public/private barber profile separation (`publicBarbers` synced automatically).
- Shared branch service catalog enforcement, `Europe/Istanbul` timezone helpers, 4-day advance window, configurable branch operating hours, and mandatory Sunday closure.
- Atomic booking creation, walk-in creation, rescheduling (direct + staff-proposed alternatives), 1-hour pending hold expiry, time-bound barber unavailability + early return, owner branch closures, 30-minute cancellation escalation, barber-specific customer blocking, post-completion reviews & rating aggregation, manual refund obligations/recording, and persistent in-app notification records with retry handling.
- Core customer and barber screens wired (onboarding, Google sign-in, profile setup, barber discovery, profile/slots/reviews, booking payment/receipt validation, active booking reschedule/cancellation request/alternative confirmation/rating, barber unavailability/early return/verify transfer/mark completed/block client).

### Implemented, Awaiting Manual Browser Verification
- Owner-only user listing and staff role assignment UI in `BranchManagerDashboard.tsx` (connected to `setUserRole` Cloud Function).
- Dynamic branch loading from Firestore in `BranchManagerDashboard.tsx` (replacing hardcoded branch lists) and Owner-only guard on barber branch reassignment.
- Customer cancellation request, alternative confirmation, completed-booking rating, and barber unavailability UI flows in a desktop browser.

### Remaining Unfinished Work (Prioritized)
1. **Admin & Checkout UI Wiring** *(backend Cloud Functions & client wrappers already exist)*:
   - Owner branch closures/holidays management UI (`BranchManagerDashboard.tsx`).
   - Manual refund tracking & recording UI (`BranchManagerDashboard.tsx`).
   - Escalated cancellation approval UI and receipt preview/PDF button on booking cards (`BranchManagerDashboard.tsx`).
   - Checkout coupon input (`PaymentScreen.tsx`).
   - Barber customer unblock list UI, `proposeAlternative` toggle in staff reschedule modals, and removal of obsolete barber services tab (`BarberDashboard.tsx`).
   - In-app notifications inbox UI.
2. **UI/UX & Minor Logic Fixes:**
   - Add `Completed` status filter and badge styling in staff dashboards.
   - Replace remaining UTC date helper calls in dashboard analytics with `Europe/Istanbul` date helpers.
   - Fix disabled-user splash screen redirect notice in `src/app/App.tsx`.
   - Standardize remaining currency labels to `₺`.
3. **Backend & Build Hardening (Pre-Production):**
   - Move remaining pre-transaction availability/closure/block checks inside transactions and add remaining composite indexes.
   - Replace Tailwind Play CDN in `index.html` with bundled Tailwind CSS, code-split dashboards in Vite, and upgrade `firebase-functions` to the latest v2 release.
   - Replace placeholder bank transfer details with real owner-configured details before launch.

---

## 4. Automated Test & Build Results

All automated checks below were executed against **local Firebase Emulators** (zero production access):

| Check / Suite | Result |
|---|---|
| Cloud Functions TypeScript build (`functions/npm run build`) | **PASS** |
| Frontend TypeScript check (`npx tsc --noEmit`) | **PASS** |
| Frontend production bundle (`npm run build`) | **PASS** |
| 9 Local Firebase Emulator test suites (`tests/*.test.mjs`) | **69 / 69 PASS** (0 failures) |
| Live local Emulator SDK workflow verification (all 4 roles) | **PASS** |
| Independent code review (Backend & Rules, Round 2) | **PASS** (0 Critical/High issues) |
| Full interactive Browser UI E2E | **NOT RUN** (smoke check only) |
| Production Firebase / external integrations | **NOT VERIFIED** (intentionally untouched) |

---

## 5. Owner Manual Testing Checklist (Local Emulators)

Run the local Firebase Emulators (`auth,firestore,storage,functions`) and Vite with `VITE_USE_FIREBASE_EMULATORS=true`, then open `http://127.0.0.1:3000/` in Chrome/Edge:

- [ ] **Owner:** Confirm live branches load dynamically, list registered users, assign/reassign staff roles, and manage branch services.
- [ ] **Branch Manager:** Confirm branch-scoped access, manage services/bookings/settings/CSV export, and verify Owner-only controls are restricted.
- [ ] **Barber:** Confirm own-booking visibility, walk-in booking, temporary unavailability + early return, cancellation request approval/rejection, transfer verification, mark completed, and customer blocking.
- [ ] **Customer:** Discover visible barbers, book a slot within 4 days (non-Sunday), test 1x reschedule, request cancellation, confirm an alternative proposal, and submit a post-completion review.

---

## 6. NEXT SESSION — START HERE

1. **Branch:** Open `main` (preserve all local `backup/*` branches; never deploy or modify production Firebase without explicit owner approval).
2. **Read First:** This file (`docs/PROJECT_STATUS_AND_HANDOVER.md`), then `firestore.rules` and `functions/src/index.ts`.
3. **Last Completed Work:** Phase 3 backend/rules remediation, Owner-only user listing + role assignment + dynamic branch loading in `BranchManagerDashboard.tsx`, and documentation/README polish.
4. **Immediate Next Step:** Collect the owner's manual browser testing feedback, then implement the remaining Admin & Checkout UI panels listed in Section 3 (wiring them to the existing `FirebaseMock` callable wrappers).
5. **Rules:** Do not alter confirmed business decisions (Section 2), keep commission rules unconfigured, and keep all private/local credentials out of Git.
