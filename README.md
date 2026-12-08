<div align="center">
  <img src="docs/assets/banner.svg" alt="Barbar Luxe Cuts — Single-Salon, Multi-Branch Booking & Operations Platform" width="100%" />
</div>

<br />

# Barbar Luxe Cuts

**Barbar Luxe Cuts** is a commercial booking and operations management platform built for **a single salon business operating multiple branches** in Turkey (`Europe/Istanbul`). It combines a mobile-first bilingual (Arabic / English) customer booking experience with server-enforced atomic slot reservations, branch-scoped staff operations, and owner-level oversight.

> **Product Scope:** Single-salon, multi-branch management system (not a multi-tenant SaaS platform or open marketplace).  
> **Current Status:** Active development — backend security rules, Cloud Functions, and business logic are verified in local Firebase Emulators (**69/69 automated tests passing across 9 suites**). Secondary admin UI panels and full manual browser E2E testing are still in progress; **not yet deployed to production**.

---

## Key Features

- **Atomic Slot Engine & Double-Booking Prevention** — Transactional Cloud Functions (`createBooking`, `createStaffBooking`, `rescheduleBooking`) lock non-PII `barberSlots` documents with idempotent `clientRequestId` support and a 1-hour server-authoritative hold for pending bookings.
- **Shared Fixed Branch Service Catalog** — One authoritative service and pricing catalog per branch (`branchCatalog/{branchId}`), managed by the Owner or assigned Branch Manager; prices and durations are always resolved server-side.
- **Timezone & Scheduling Controls (`Europe/Istanbul`)** — Fixed 4-day maximum advance booking window, mandatory Sunday weekly closure (no override), configurable Mon–Sat branch operating hours, time-bound barber unavailability with auto-expiry & early return, and owner-managed full-day / partial-day branch closures.
- **Structured Booking Lifecycle** — Customer self-reschedule (1x, >= 1 hour before appointment), unlimited staff rescheduling, staff-proposed alternative times with customer confirmation, and barber-first cancellation requests with automatic 30-minute escalation to the Branch Manager.
- **Bank Transfer Verification & Manual Refund Tracking** — Validated receipt uploads (`image/*` / `application/pdf`), staff-only transfer verification, and automatic manual refund obligations (`status: 'due'`) when prepaid bookings are cancelled or impacted by closures.
- **Barber-Specific Customer Blocking & Post-Completion Reviews** — Per-barber customer blocklists (never salon-wide) and server-enforced post-completion ratings (1–5 stars + optional comment) aggregated into customer-safe `publicBarbers` profiles.

---

## Application Preview

Captured from the live local application (`http://127.0.0.1:3000/`) running against local Firebase Emulators with zero production data or PII:

| Customer Onboarding | Google Sign-In & Role Entry |
| :---: | :---: |
| <img src="docs/screenshots/01-onboarding.png" alt="Barbar Luxe Cuts Onboarding Screen" width="320" /> | <img src="docs/screenshots/02-auth-signin.png" alt="Barbar Luxe Cuts Sign-In Screen" width="320" /> |
| *Bilingual mobile-first onboarding flow with swipe-to-start entry.* | *Google Authentication entry routing automatically by Firebase Auth Custom Claims.* |

*Additional authenticated screenshots (Customer Booking Flow, Barber Dashboard, Branch Manager & Owner Panels) will be added after full manual browser verification.*

---

## User Roles & Permissions

Authorization is enforced server-side via **Firebase Auth Custom Claims** (`role`, `branchId`), **Cloud Firestore Security Rules**, **Firebase Storage Rules**, and **Cloud Functions v2**.

| Role | Scope | Core Capabilities |
| :--- | :--- | :--- |
| **`owner`** | All branches (`branchId: null`) | Assign staff roles & branches (`setUserRole`), manage all branches, services, holidays/closures (`manageBranchClosure`), manual refunds (`recordManualRefund`), and full analytics. |
| **`branch_manager`** *(legacy: `admin`)* | Assigned branch only | Manage own-branch bookings, shared branch services/pricing, operating hours, financials, enable/disable own-branch barbers, and handle escalated cancellation requests. Cannot access other branches or assign roles. |
| **`barber`** | Own assigned bookings & branch | View own bookings (isolated from peer barbers' PII), create walk-in bookings (`createStaffBooking`), set time-bound unavailability & early return, approve/reject customer cancellation requests, verify transfers, mark services completed, and block/unblock individual customers. |
| **`customer`** *(legacy: `user`)* | Own profile & bookings | Discover visible barbers (`publicBarbers`), book within 4 days, self-reschedule once (>= 1h), request cancellations, confirm staff-proposed alternatives, and submit post-completion reviews. |

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.8, Vite 6.4, Capacitor 6 (Android / iOS) |
| **Backend** | Firebase Cloud Functions v2 (Node 22, TypeScript), Firebase Admin SDK |
| **Data & Auth** | Cloud Firestore, Firebase Authentication (Google Sign-In + Custom Claims), Firebase Storage |
| **Testing** | Node.js `node:test`, Firebase Local Emulator Suite (Auth, Firestore, Storage, Functions) |

---

## Architecture Overview

```mermaid
flowchart LR
    Client["React 19 + Vite / Capacitor Client"]
    Auth["Firebase Auth (Custom Claims RBAC)"]
    Rules["Firestore & Storage Security Rules"]
    Fns["Cloud Functions v2 (Transactions & Triggers)"]
    DB[("Cloud Firestore\nbookings · barberSlots · publicBarbers\nbranchCatalog · branchSettings · refunds")]
    Storage[("Firebase Storage\navatars · receipts")]

    Client --> Auth
    Client -->|Scoped Reads| Rules --> DB
    Client -->|Validated Uploads| Storage
    Client -->|Trusted Mutations| Fns --> DB
    DB -->|onDocumentWritten| Fns
```

---

## Project Structure

```text
.
├── docs/
│   ├── assets/banner.svg                    # Custom SVG project banner
│   ├── screenshots/                         # Verified local application screenshots
│   ├── PROJECT_STATUS_AND_HANDOVER.md       # Complete handover, issue register & next steps
│   ├── PHASE_3_FINAL_REMEDIATION_REPORT.md  # Detailed Phase 3 engineering & audit report
│   └── PHASE_3_PROGRESS_LOG.md              # Stage-by-stage remediation log
├── functions/
│   └── src/
│       ├── index.ts                         # Core callables (setUserRole, createBooking, reschedule, etc.)
│       ├── operations.ts                    # Unavailability, closures, escalation, blocking, reviews, refunds
│       └── helpers.ts                       # Europe/Istanbul timezone, 4-day window, catalog & slot helpers
├── scripts/
│   └── set-initial-owner.mjs                # Controlled one-time Owner initialization script
├── src/
│   ├── app/App.tsx                          # Session restoration & role-based screen routing
│   ├── pages/                               # Customer, Barber, Branch Manager & Owner screens
│   ├── services/                            # Firebase config, Firestore data layer & callable wrappers
│   ├── types/                               # TypeScript domain models
│   └── utils/                               # Slot calculations, branch identity & translations
├── tests/                                   # 9 local Firebase Emulator security & integration test suites
├── firebase.json                            # Emulator & Firebase service configuration
├── firestore.rules                          # Least-privilege Firestore RBAC rules
├── firestore.indexes.json                   # Composite Firestore indexes
└── storage.rules                            # Scoped Storage upload & legacy receipt protection rules
```

---

## Local Development Setup

### Prerequisites
- **Node.js 22+**
- **Java 21+** (required by Firebase Local Emulator Suite; e.g., Android Studio JBR)
- **Firebase CLI** (`npx firebase-tools`)

### 1. Install Dependencies
```powershell
npm install
Set-Location functions; npm install; npm run build; Set-Location ..
```

### 2. Start Local Firebase Emulators (Never Production)
```powershell
# Add Java to PATH if not already configured globally
$env:PATH = "C:\Program Files\Android\Android Studio\jbr\bin;" + $env:PATH
npx firebase-tools emulators:start --project barbar-luxe-cuts-yk-2026 --only "auth,firestore,storage,functions"
```
- **Emulator UI:** `http://127.0.0.1:4000/` (Auth `:9099`, Firestore `:8080`, Storage `:9199`, Functions `:5001`)

### 3. Start Frontend Connected Strictly to Local Emulators
```powershell
$env:VITE_USE_FIREBASE_EMULATORS = "true"
npm run dev
```
- Open **`http://127.0.0.1:3000/`** (matching `127.0.0.1` avoids cross-host storage partitioning with the Auth Emulator).

---

## Environment Variables & Firebase Configuration

Copy `.env.example` to `.env.local` and provide your Firebase Web SDK keys (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`).

> **Safety Warning:** Never commit `.env.local` (ignored by `.gitignore`). When developing locally against Emulators, **always** pass `VITE_USE_FIREBASE_EMULATORS=true` so the app connects to `127.0.0.1` instead of production Firebase.

---

## Testing Instructions

### Type-Checking & Production Builds
```powershell
Set-Location functions; npm run build; Set-Location ..
npx tsc --noEmit
npm run build
```

### Automated Local Emulator Suites (Run Sequentially)
```powershell
$env:PATH = "C:\Program Files\Android\Android Studio\jbr\bin;" + $env:PATH
npx firebase-tools emulators:exec --project barbar-luxe-cuts-yk-2026 --only "auth,firestore,functions" "node --test tests/phase3.full-remediation.test.mjs"
npx firebase-tools emulators:exec --project barbar-luxe-cuts-yk-2026 --only "auth,firestore,storage" "node --test tests/security.rules.test.mjs"
npx firebase-tools emulators:exec --project barbar-luxe-cuts-yk-2026 --only "auth,firestore,storage" "node --test tests/e2e.staging.test.mjs"
```
All 9 suites in `tests/` (`security.rules`, `e2e.staging`, `phase2-1`, `phase2-2`, `phase2-2-1`, `phase2-2-2`, `phase2-3`, `phase2-6`, `phase3.full-remediation`) are verified at **69/69 tests passing**.

---

## Current Development Status & Documentation

- **Full Handover & Issue Register:** [docs/PROJECT_STATUS_AND_HANDOVER.md](docs/PROJECT_STATUS_AND_HANDOVER.md)
- **Phase 3 Remediation & Audit Report:** [docs/PHASE_3_FINAL_REMEDIATION_REPORT.md](docs/PHASE_3_FINAL_REMEDIATION_REPORT.md)
- **Phase 3 Progress Log:** [docs/PHASE_3_PROGRESS_LOG.md](docs/PHASE_3_PROGRESS_LOG.md)

---

## Roadmap

1. **Manual Browser Verification** — End-to-end walkthrough of Owner, Branch Manager, Barber, and Customer flows in a local desktop browser.
2. **Remaining Admin & Checkout UI Panels** — Wire UI modals for existing Cloud Functions (Owner branch closures CRUD, manual refund recording, escalated cancellation decisions in Branch Manager dashboard, barber customer unblock list, in-app notification inbox, and checkout coupon input).
3. **Production Hardening** — Bundle Tailwind CSS (remove Play CDN), code-split dashboards (`React.lazy` + Vite `manualChunks`), complete remaining backend TOCTOU & composite index hardening, and configure real bank/notification credentials before staged deployment.

---

## Security & Deployment Notes

- **Least-Privilege Rules:** `firestore.rules` and `storage.rules` deny all unauthenticated or cross-branch access by default. Private `users/{uid}` documents are never readable by customers; customer discovery reads strictly from the `publicBarbers` projection.
- **No Production Deployment Performed:** Do not deploy rules, indexes, or Cloud Functions to `barbar-luxe-cuts-yk-2026` until all remaining High UI items and manual browser verification are complete and explicitly approved by the salon owner.
