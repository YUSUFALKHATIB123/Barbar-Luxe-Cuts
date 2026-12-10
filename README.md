<div align="center">
  <img src="docs/assets/banner.svg" alt="Luxe Cuts — Multi-Branch Salon Booking & Operations Platform" width="100%" />
</div>

<br />

# Barbar Luxe Cuts

**Barbar Luxe Cuts** is a mobile-first appointment booking and operations platform built for **a single salon business operating multiple branches** in Turkey (`Europe/Istanbul`). It pairs a bilingual (Arabic / English) customer booking experience with real-time slot management and role-based dashboards for barbers, branch managers, and the salon owner.

> **Scope:** Single-salon, multi-branch system (not a multi-tenant SaaS or marketplace).

---

## Main Features

- **Real-Time Booking & Slot Integrity** — Transactional slot reservations prevent double-booking, enforce a 4-day advance window, respect branch operating hours and fixed Sunday closures, and hold pending requests for 1 hour.
- **Shared Branch Service Catalog** — Each branch maintains one authoritative catalog of services, durations, and prices in Turkish Lira (`₺`).
- **Flexible Staff Scheduling** — Barbers manage temporary time-bound unavailability with automatic expiry and early return; the owner manages manual public holidays and full-day or partial-day branch closures.
- **Structured Rescheduling & Cancellations** — Customers can self-reschedule once (at least 1 hour ahead) and submit cancellation requests routed to their barber first, escalating to the branch manager if unanswered after 30 minutes.
- **Payments, Refunds & Reviews** — Supports pay-at-salon and verified bank transfers, manual refund tracking for cancelled prepaid appointments, per-barber customer blocking, and post-completion 1–5 star ratings.

---

## Application Screenshots

Captured directly from the running local application against local Firebase Emulators:

| Onboarding | Sign-In | Customer Discovery |
| :---: | :---: | :---: |
| <img src="docs/screenshots/01-onboarding.png" alt="Onboarding Screen" width="240" /> | <img src="docs/screenshots/02-auth-signin.png" alt="Sign-In Screen" width="240" /> | <img src="docs/screenshots/03-customer-home.png" alt="Customer Home and Barber Discovery" width="240" /> |
| *Bilingual welcome & swipe-to-start entry.* | *Google Sign-In with role-based routing.* | *Live branch & available barber discovery.* |

| Barber Profile & Slot Picker | Branch Manager — Service Catalog |
| :---: | :---: |
| <img src="docs/screenshots/04-barber-profile-booking.png" alt="Barber Profile and Time Slot Selection" width="260" /> | <img src="docs/screenshots/05-branch-manager-services.png" alt="Branch Manager Service Catalog" width="260" /> |
| *Real-time slot grid, service selection & pricing.* | *Branch-scoped shared catalog management.* |

---

## User Roles

| Role | Scope | Capabilities |
| :--- | :--- | :--- |
| **Owner** | All branches | Manage branches, assign staff roles, configure holidays/closures, manage services, record manual refunds, and view analytics. |
| **Branch Manager** | Assigned branch | Manage branch bookings, shared services & pricing, operating hours, financials, own-branch barbers, and escalated cancellations. |
| **Barber** | Own schedule & branch | Manage assigned bookings, create walk-ins, set temporary unavailability, respond to cancellation requests, verify transfers, mark services completed, and block/unblock individual clients. |
| **Customer** | Own account | Browse active barbers, book available slots, reschedule once, submit cancellation requests, and rate completed services. |

---

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Capacitor (Android / iOS)
- **Backend:** Firebase Authentication (Custom Claims), Cloud Firestore, Firebase Storage, Cloud Functions v2 (Node 22)
- **Testing:** Node.js test runner + Firebase Local Emulator Suite

---

## Architecture Overview

```mermaid
flowchart LR
    App["React 19 / Capacitor App"]
    Auth["Firebase Auth\n(Role & Branch Claims)"]
    DB[("Cloud Firestore\nCatalog · Bookings · Slots")]
    Fns["Cloud Functions v2\n(Booking & Operations Logic)"]
    Storage[("Firebase Storage\nAvatars & Receipts")]

    App --> Auth
    App -->|Scoped Reads| DB
    App -->|Uploads| Storage
    App -->|Transactional Actions| Fns --> DB
```

---

## Installation & Local Setup

### Prerequisites
- Node.js 22+
- Java 21+ (for Firebase Local Emulators)
- Firebase CLI (`npx firebase-tools`)

### 1. Configure Environment
Copy `.env.example` to `.env.local` and fill in your Firebase web configuration placeholders. Never commit `.env.local`.

### 2. Install & Build
```bash
npm install
cd functions && npm install && npm run build && cd ..
```

### 3. Run Locally with Firebase Emulators
```bash
# Terminal 1 — Start local emulators
npx firebase-tools emulators:start --project <your-firebase-project-id> --only "auth,firestore,storage,functions"

# Terminal 2 — Start frontend connected to local emulators
VITE_USE_FIREBASE_EMULATORS=true npm run dev
```
Open **`http://127.0.0.1:3000/`** (Emulator UI: `http://127.0.0.1:4000/`).

### 4. Run Automated Checks
```bash
npx tsc --noEmit
npm run build
```
Emulator test suites live in `tests/` and run sequentially via `firebase emulators:exec`.

---

## Current Project Status

- **Stage:** Active development — **not yet deployed or ready for production**.
- **Verified:** Backend rules, Cloud Functions, core customer/barber booking flows, and 9 local Firebase Emulator test suites (**69/69 tests passing**).
- **In Progress:** Remaining admin/checkout UI panels (branch closures UI, manual refund UI, escalated cancellation UI, notification inbox, checkout coupon input) and full manual browser E2E testing.
- **Continuation Guide:** See [docs/PROJECT_STATUS_AND_HANDOVER.md](docs/PROJECT_STATUS_AND_HANDOVER.md).
