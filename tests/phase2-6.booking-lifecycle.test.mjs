import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

function getIstanbulDateOffset(offsetDays) {
  const istanbulMs = Date.now() + 180 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(istanbulMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function isSundayIso(dateStr) {
  const [y, m, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).getUTCDay() === 0;
}
const VALID_DAYS = [1, 2, 3, 4].map(getIstanbulDateOffset).filter((d) => !isSundayIso(d));
const FUTURE_TUE = VALID_DAYS[0];
const FUTURE_WED = VALID_DAYS[1];
const FUTURE_SUN = [1, 2, 3, 4, 5, 6, 7].map(getIstanbulDateOffset).find(isSundayIso);

async function createAuthUser(email, claims = null) {
  const res = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123!', returnSecureToken: true }),
  });
  const data = await res.json();
  assert.ok(data.localId, `Failed to create auth user ${email}`);
  if (claims) {
    const upd = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ localId: data.localId, customAttributes: JSON.stringify(claims) }),
    });
    assert.equal(upd.status, 200);
  }
  return { uid: data.localId, email };
}

function toFsValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFsValue) } };
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = toFsValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

async function fsAdminSet(docPath, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) fields[k] = toFsValue(v);
  const res = await fetch(`${FS_BASE}/${docPath}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ fields }),
  });
  assert.equal(res.status, 200, `Admin set failed for ${docPath}: ${await res.text()}`);
}

async function getClient(email) {
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: PROJECT_ID },
    `p26_${email}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const functions = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  return { app, auth, db, functions };
}

async function assertPermDenied(fn) {
  await assert.rejects(fn, (err) => {
    const code = err?.code || '';
    return (
      code === 'permission-denied' ||
      code === 'functions/permission-denied' ||
      String(err).includes('PERMISSION_DENIED') ||
      String(err).includes('permission-denied')
    );
  });
}

let custA, custB, barberOlaya1, barberOlaya2, barberTahlia, mgrOlaya, mgrTahlia, owner;

test('Setup Phase 2.6 users, catalogs, barberServices, and cross-branch fixtures', async () => {
  custA = await createAuthUser('p26.custa@test.local');
  custB = await createAuthUser('p26.custb@test.local');
  barberOlaya1 = await createAuthUser('p26.bo1@test.local', { role: 'barber', branchId: 'Olaya Main' });
  barberOlaya2 = await createAuthUser('p26.bo2@test.local', { role: 'barber', branchId: 'Olaya Main' });
  barberTahlia = await createAuthUser('p26.bt1@test.local', { role: 'barber', branchId: 'Tahlia Branch' });
  mgrOlaya = await createAuthUser('p26.mgro@test.local', { role: 'branch_manager', branchId: 'Olaya Main' });
  mgrTahlia = await createAuthUser('p26.mgrt@test.local', { role: 'branch_manager', branchId: 'Tahlia Branch' });
  owner = await createAuthUser('p26.owner@test.local', { role: 'owner', branchId: null });

  await fsAdminSet(`users/${custA.uid}`, {
    uid: custA.uid, name: 'Customer A', phone: '0501000001', email: custA.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${custB.uid}`, {
    uid: custB.uid, name: 'Customer B', phone: '0501000002', email: custB.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${barberOlaya1.uid}`, {
    uid: barberOlaya1.uid, name: 'Tariq One', phone: '0502000001', email: barberOlaya1.email, role: 'barber', branchId: 'Olaya Main',
  });
  await fsAdminSet(`users/${barberOlaya2.uid}`, {
    uid: barberOlaya2.uid, name: 'Omar Two', phone: '0502000002', email: barberOlaya2.email, role: 'barber', branchId: 'Olaya Main',
  });
  await fsAdminSet(`users/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, name: 'Sami Tahlia', phone: '0502000003', email: barberTahlia.email, role: 'barber', branchId: 'Tahlia Branch',
  });

  // Catalog with explicit duration (30m) and legacy service WITHOUT duration (must fall back to 45m)
  await fsAdminSet('branchCatalog/Olaya Main', {
    services: [
      { id: 'svc_explicit_30', nameAr: 'قصة سريعة', nameEn: 'Quick Cut', price: 120, duration: 30 },
      { id: 'svc_legacy_no_dur', nameAr: 'خدمة قديمة', nameEn: 'Legacy Service', price: 180 },
    ],
  });

  // Populated barberServices (tests composite index barberUid + isActive, and cross-branch ignore)
  await fsAdminSet('barberServices/bsvc_olaya_vip', {
    id: 'bsvc_olaya_vip', barberUid: barberOlaya1.uid, branchId: 'Olaya Main',
    nameAr: 'باقة VIP', nameEn: 'VIP Cut', price: 220, duration: 60, isActive: true,
  });
  await fsAdminSet('barberServices/bsvc_wrong_branch', {
    id: 'bsvc_wrong_branch', barberUid: barberOlaya1.uid, branchId: 'Tahlia Branch',
    nameAr: 'فرع خاطئ', nameEn: 'Wrong Branch', price: 50, duration: 30, isActive: true,
  });

  // Cross-branch sensitive docs owned by Tahlia Branch
  await fsAdminSet('financialRecords/fin_tahlia', {
    id: 'fin_tahlia', branchId: 'Tahlia Branch', type: 'expense', amount: 1000, date: '2027-07-01',
  });
  await fsAdminSet('salaries/sal_tahlia', {
    barberUid: barberTahlia.uid, barberId: barberTahlia.uid, branchId: 'Tahlia Branch', monthlyAmount: 4000,
  });
  await fsAdminSet('bulkNotifications/notif_tahlia', {
    id: 'notif_tahlia', branchId: 'Tahlia Branch', title: 'Tahlia Promo',
  });
  await fsAdminSet('coupons/coup_tahlia', {
    id: 'coup_tahlia', code: 'TAHLIA20', branchId: 'Tahlia Branch', isActive: true, usedCount: 1, usageLimit: 1,
  });
  await fsAdminSet(`referrals/${custA.uid}`, {
    userId: custA.uid, referredUsers: [], rewardsEarned: 0,
  });
});

test('1. Cross-branch update hijack & privilege escalation holes are closed in firestore.rules', async () => {
  const mOlaya = await getClient(mgrOlaya.email);
  const cA = await getClient(custA.email);
  try {
    // Olaya manager trying to hijack Tahlia docs by setting branchId: 'Olaya Main' MUST be denied
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'financialRecords', 'fin_tahlia'), { branchId: 'Olaya Main', amount: 1 })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'salaries', 'sal_tahlia'), { branchId: 'Olaya Main', monthlyAmount: 1 })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'bulkNotifications', 'notif_tahlia'), { branchId: 'Olaya Main', title: 'Hijacked' })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'coupons', 'coup_tahlia'), { branchId: 'Olaya Main' })
    );

    // Coupon usedCount cannot exceed usageLimit
    await assertPermDenied(() =>
      updateDoc(doc(cA.db, 'coupons', 'coup_tahlia'), { usedCount: 2 })
    );

    // Manager cannot write arbitrary fields to barber's users doc
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'users', barberOlaya1.uid), { salary: 99999 })
    );
    // Manager CAN disable/enable own branch barber
    await updateDoc(doc(mOlaya.db, 'users', barberOlaya2.uid), { disabled: true });
    await updateDoc(doc(mOlaya.db, 'users', barberOlaya2.uid), { disabled: false });

    // Customer cannot self-grant referral rewards or forge paymentHistory
    await assertPermDenied(() =>
      updateDoc(doc(cA.db, 'referrals', custA.uid), { rewardsEarned: 9999 })
    );
    await assertPermDenied(() =>
      setDoc(doc(cA.db, 'paymentHistory', 'forged_1'), { userId: custA.uid, status: 'completed', amount: 500 })
    );

    // Branch manager cannot write mismatched branchId inside branchSettings
    await assertPermDenied(() =>
      setDoc(doc(mOlaya.db, 'branchSettings', 'Olaya Main'), { branchId: 'Tahlia Branch', name: 'Spoof' })
    );
  } finally {
    await Promise.all([deleteApp(mOlaya.app), deleteApp(cA.app)]);
  }
});

test('2. Direct client bookings writes are locked down; customer rating is 1-5 once on Approved only', async () => {
  const cA = await getClient(custA.email);
  const bOlaya = await getClient(barberOlaya1.email);
  const mOlaya = await getClient(mgrOlaya.email);
  try {
    // Barber & manager direct booking creation is denied (must use createStaffBooking)
    await assertPermDenied(() =>
      setDoc(doc(bOlaya.db, 'bookings', 'direct_walkin'), {
        userId: 'walk-in', branchName: 'Olaya Main', status: 'Approved', amount: 0,
      })
    );
    await assertPermDenied(() =>
      setDoc(doc(mOlaya.db, 'bookings', 'direct_mgr'), {
        userId: 'walk-in', branchName: 'Olaya Main', status: 'Approved', amount: 0,
      })
    );

    // Create a legitimate Pending booking via Cloud Function
    const createRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '9:00 AM', paymentMethod: 'transfer',
    });
    const bookingId = createRes.data.booking.id;

    // Customer direct update of date/time/rescheduleCount/paymentStatus/rating(while Pending) all denied
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bookingId), { date: FUTURE_WED, time: '10:00 AM' }));
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bookingId), { rescheduleCount: 0 }));
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bookingId), { paymentStatus: 'verified' }));
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bookingId), { rating: 5 }));

    // Barber direct update of booking denied (must use updateBookingStatus)
    await assertPermDenied(() => updateDoc(doc(bOlaya.db, 'bookings', bookingId), { status: 'Approved' }));

    // Approve via trusted Cloud Function; direct client rating update is denied (must use submitBookingReview after completion)
    await httpsCallable(bOlaya.functions, 'updateBookingStatus')({ bookingId, action: 'approve' });
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bookingId), { rating: 5 }));
    await httpsCallable(bOlaya.functions, 'updateBookingStatus')({ bookingId, action: 'complete' });
    await httpsCallable(cA.functions, 'submitBookingReview')({ bookingId, rating: 5, comment: 'Excellent!' });
    await assert.rejects(
      () => httpsCallable(cA.functions, 'submitBookingReview')({ bookingId, rating: 1 }),
      /ALREADY_RATED/
    );
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(bOlaya.app), deleteApp(mOlaya.app)]);
  }
});

test('3. 45-min legacy fallback duration, explicit duration, barberServices query, and Sunday closure', async () => {
  const cA = await getClient(custA.email);
  try {
    const createFn = httpsCallable(cA.functions, 'createBooking');

    // Legacy service with no duration falls back to 45 minutes
    const legRes = await createFn({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_legacy_no_dur'],
      date: FUTURE_TUE, time: '10:00 AM',
    });
    assert.equal(legRes.data.booking.durationMinutes, 45);
    assert.equal(legRes.data.booking.amount, 180);

    // Shared branch catalog only (Section 4.B): barberServices entries are NOT accepted as separate catalog items
    await assert.rejects(
      () => createFn({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['bsvc_olaya_vip'],
        date: FUTURE_TUE, time: '11:00 AM',
      }),
      /INVALID_SERVICE/
    );

    // Cross-branch barberServices entry is ignored -> INVALID_SERVICE
    await assert.rejects(
      () => createFn({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['bsvc_wrong_branch'],
        date: FUTURE_TUE, time: '12:00 PM',
      }),
      /INVALID_SERVICE/
    );

    // Sunday mandatory weekly closure rejected
    await assert.rejects(
      () => createFn({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_SUN, time: '10:00 AM',
      }),
      /SALON_CLOSED_SUNDAY/
    );
  } finally {
    await deleteApp(cA.app);
  }
});

test('4. 1-hour pending slot hold expires automatically and releases slot', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  try {
    const resA = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '1:00 PM',
    });
    const bookingA = resA.data.booking;
    assert.equal(typeof bookingA.holdExpiresAt, 'number');
    assert.ok(bookingA.holdExpiresAt > Date.now() + 50 * 60 * 1000);

    // Active hold blocks Customer B
    await assert.rejects(
      () => httpsCallable(cB.functions, 'createBooking')({
        barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_TUE, time: '1:00 PM',
      }),
      /SLOT_TAKEN|already-exists/
    );

    // Simulate hold expiration by updating holdExpiresAt in barberSlots to the past (admin seed)
    await fsAdminSet(`barberSlots/${barberOlaya2.uid}_${FUTURE_TUE}`, {
      barberUid: barberOlaya2.uid,
      branchId: 'Olaya Main',
      date: FUTURE_TUE,
      reservations: [
        {
          bookingId: bookingA.id,
          startMinute: bookingA.startMinute,
          endMinute: bookingA.endMinute,
          time: bookingA.time,
          holdExpiresAt: Date.now() - 1000,
        },
      ],
      updatedAt: Date.now(),
    });

    // Now Customer B CAN book 1:00 PM because expired hold is automatically pruned!
    const resB = await httpsCallable(cB.functions, 'createBooking')({
      barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '1:00 PM',
    });
    assert.equal(resB.data.booking.userId, custB.uid);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app)]);
  }
});

test('5. Walk-in createStaffBooking uses authoritative pricing, sets Approved, locks slot, enforces auth', async () => {
  const bOlaya1 = await getClient(barberOlaya1.email);
  const cA = await getClient(custA.email);
  try {
    // Customer cannot call createStaffBooking
    await assertPermDenied(() =>
      httpsCallable(cA.functions, 'createStaffBooking')({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_TUE, time: '2:00 PM', customerName: 'Fake Walkin',
      })
    );

    // Barber cannot create walk-in for another barber
    await assertPermDenied(() =>
      httpsCallable(bOlaya1.functions, 'createStaffBooking')({
        barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_TUE, time: '2:00 PM', customerName: 'Other Barber Client',
      })
    );

    // Barber creates own walk-in -> Approved, authoritative 120 SAR (ignores any forged amount)
    const walkinRes = await httpsCallable(bOlaya1.functions, 'createStaffBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '2:00 PM', customerName: 'Walk-in Khalid', customerPhone: '0551234567',
      amount: 1, // forged field must be ignored
    });
    const wb = walkinRes.data.booking;
    assert.equal(wb.status, 'Approved');
    assert.equal(wb.isWalkIn, true);
    assert.equal(wb.amount, 120);
    assert.equal(wb.holdExpiresAt, null);

    // Customer attempting to book same slot is rejected with SLOT_TAKEN
    await assert.rejects(
      () => httpsCallable(cA.functions, 'createBooking')({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_TUE, time: '2:00 PM',
      }),
      /SLOT_TAKEN|already-exists/
    );
  } finally {
    await Promise.all([deleteApp(bOlaya1.app), deleteApp(cA.app)]);
  }
});

test('6. updateBookingStatus: reject releases slot + records reason; verify_payment staff-only', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  const bOlaya1 = await getClient(barberOlaya1.email);
  const mTahlia = await getClient(mgrTahlia.email);
  try {
    const res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '3:00 PM', paymentMethod: 'transfer',
    });
    const bookingId = res.data.booking.id;
    assert.equal(res.data.booking.paymentStatus, 'unverified');

    // Customer & cross-branch manager cannot verify payment
    await assertPermDenied(() =>
      httpsCallable(cA.functions, 'updateBookingStatus')({ bookingId, action: 'verify_payment' })
    );
    await assertPermDenied(() =>
      httpsCallable(mTahlia.functions, 'updateBookingStatus')({ bookingId, action: 'verify_payment' })
    );

    // Same-branch barber CAN verify payment
    await httpsCallable(bOlaya1.functions, 'updateBookingStatus')({ bookingId, action: 'verify_payment' });
    const afterVerify = await getDoc(doc(bOlaya1.db, 'bookings', bookingId));
    assert.equal(afterVerify.data().paymentStatus, 'verified');

    // Reject with reason releases slot atomically
    await httpsCallable(bOlaya1.functions, 'updateBookingStatus')({
      bookingId, action: 'reject', reason: 'Receipt unreadable',
    });
    const afterReject = await getDoc(doc(bOlaya1.db, 'bookings', bookingId));
    assert.equal(afterReject.data().status, 'Rejected');
    assert.equal(afterReject.data().rejectionReason, 'Receipt unreadable');

    // Customer B can now book 3:00 PM
    const rebook = await httpsCallable(cB.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '3:00 PM',
    });
    assert.equal(rebook.data.booking.userId, custB.uid);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(bOlaya1.app), deleteApp(mTahlia.app)]);
  }
});

test('7. rescheduleBooking: customer 1x & >=1h, staff unlimited, staff-proposed alternative keeps slot until confirmed', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  const bOlaya1 = await getClient(barberOlaya1.email);
  try {
    const res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '4:00 PM',
    });
    const bookingId = res.data.booking.id;

    // 1. Staff proposes alternative (FUTURE_WED 4:00 PM) -> original slot (FUTURE_TUE 4:00 PM) MUST remain reserved!
    await httpsCallable(bOlaya1.functions, 'rescheduleBooking')({
      bookingId, newDate: FUTURE_WED, newTime: '4:00 PM', proposeAlternative: true, reason: 'Barber shift adjusted',
    });
    const afterPropose = await getDoc(doc(cA.db, 'bookings', bookingId));
    assert.equal(afterPropose.data().date, FUTURE_TUE);
    assert.equal(afterPropose.data().time, '4:00 PM');
    assert.equal(afterPropose.data().proposedReschedule.status, 'pending');

    // Original slot still blocks Customer B
    await assert.rejects(
      () => httpsCallable(cB.functions, 'createBooking')({
        barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_TUE, time: '4:00 PM',
      }),
      /SLOT_TAKEN|already-exists/
    );

    // 2. Customer confirms alternative -> swaps slot atomically & does NOT consume customer rescheduleCount
    await httpsCallable(cA.functions, 'rescheduleBooking')({ bookingId, confirmAlternative: true });
    const afterConfirm = await getDoc(doc(cA.db, 'bookings', bookingId));
    assert.equal(afterConfirm.data().date, FUTURE_WED);
    assert.equal(afterConfirm.data().time, '4:00 PM');
    assert.equal(afterConfirm.data().rescheduleCount, 0);

    // Original FUTURE_TUE 4:00 PM is now free -> Customer B can book it
    const rebookOld = await httpsCallable(cB.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_TUE, time: '4:00 PM',
    });
    assert.equal(rebookOld.data.booking.userId, custB.uid);

    // 3. Staff direct reschedules twice -> allowed, rescheduleCount stays 0
    await httpsCallable(bOlaya1.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '5:00 PM' });
    await httpsCallable(bOlaya1.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '5:30 PM' });
    const afterStaffResched = await getDoc(doc(cA.db, 'bookings', bookingId));
    assert.equal(afterStaffResched.data().rescheduleCount, 0);

    // 4. Customer direct reschedule once -> succeeds, rescheduleCount becomes 1
    await httpsCallable(cA.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '6:00 PM' });
    const afterCustResched = await getDoc(doc(cA.db, 'bookings', bookingId));
    assert.equal(afterCustResched.data().rescheduleCount, 1);

    // 5. Customer second direct reschedule -> denied with RESCHEDULE_LIMIT_REACHED
    await assert.rejects(
      () => httpsCallable(cA.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '6:30 PM' }),
      /RESCHEDULE_LIMIT_REACHED/
    );

    // 6. Customer reschedule < 1 hour before appointment -> denied with RESCHEDULE_TOO_LATE
    // Create a booking 30 minutes from now (in Asia/Riyadh UTC+3)
    const soonUtc = new Date(Date.now() + 30 * 60 * 1000 + 180 * 60 * 1000);
    const soonDate = `${soonUtc.getUTCFullYear()}-${String(soonUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(soonUtc.getUTCDate()).padStart(2, '0')}`;
    const soonMin = soonUtc.getUTCHours() * 60 + soonUtc.getUTCMinutes();
    await fsAdminSet('bookings/soon_booking_1', {
      id: 'soon_booking_1', userId: custA.uid, userName: 'Customer A',
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', branchName: 'Olaya Main',
      date: soonDate, time: '12:00 PM', startMinute: soonMin, endMinute: soonMin + 30,
      durationMinutes: 30, status: 'Approved', amount: 120, rescheduleCount: 0, createdAt: Date.now(),
    });
    await assert.rejects(
      () => httpsCallable(cA.functions, 'rescheduleBooking')({ bookingId: 'soon_booking_1', newDate: FUTURE_WED, newTime: '7:00 PM' }),
      /RESCHEDULE_TOO_LATE/
    );
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(bOlaya1.app)]);
  }
});

test('8. Legacy booking compatibility (no barberUid, startMinute, endMinute, serviceIds)', async () => {
  const bOlaya1 = await getClient(barberOlaya1.email);
  try {
    await fsAdminSet('bookings/legacy_p26_1', {
      id: 'legacy_p26_1', userId: custA.uid, userName: 'Customer A',
      barberId: 'Tariq One', branchName: 'Olaya Main', service: 'Royal Cut',
      date: FUTURE_TUE, time: '7:00 PM', status: 'Pending', amount: 150, createdAt: 1700000000000,
    });

    await httpsCallable(bOlaya1.functions, 'updateBookingStatus')({ bookingId: 'legacy_p26_1', action: 'approve' });
    await httpsCallable(bOlaya1.functions, 'rescheduleBooking')({
      bookingId: 'legacy_p26_1', newDate: FUTURE_WED, newTime: '7:30 PM',
    });
    await httpsCallable(bOlaya1.functions, 'cancelBooking')({
      bookingId: 'legacy_p26_1', reason: 'Legacy test cleanup',
    });

    const finalDoc = await getDoc(doc(bOlaya1.db, 'bookings', 'legacy_p26_1'));
    assert.equal(finalDoc.data().status, 'Rejected');
    assert.equal(finalDoc.data().cancellationReason, 'Legacy test cleanup');
    assert.equal(finalDoc.data().date, FUTURE_WED);
  } finally {
    await deleteApp(bOlaya1.app);
  }
});

test('9. Peer barber in same branch cannot mutate another barber booking; manager can', async () => {
  const cA = await getClient(custA.email);
  const bOlaya2 = await getClient(barberOlaya2.email);
  const mOlaya = await getClient(mgrOlaya.email);
  try {
    const res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_WED, time: '9:00 AM',
    });
    const bookingId = res.data.booking.id;

    // Peer barberOlaya2 is DENIED on barberOlaya1's booking
    await assertPermDenied(() =>
      httpsCallable(bOlaya2.functions, 'updateBookingStatus')({ bookingId, action: 'approve' })
    );
    await assertPermDenied(() =>
      httpsCallable(bOlaya2.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '9:30 AM' })
    );
    await assertPermDenied(() =>
      httpsCallable(bOlaya2.functions, 'cancelBooking')({ bookingId })
    );

    // Same-branch manager CAN approve and reschedule
    await httpsCallable(mOlaya.functions, 'updateBookingStatus')({ bookingId, action: 'approve' });
    await httpsCallable(mOlaya.functions, 'rescheduleBooking')({ bookingId, newDate: FUTURE_WED, newTime: '9:30 AM' });
    const updated = await getDoc(doc(mOlaya.db, 'bookings', bookingId));
    assert.equal(updated.data().time, '9:30 AM');
    assert.ok(typeof updated.data().rescheduledByAdminAt === 'number');
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(bOlaya2.app), deleteApp(mOlaya.app)]);
  }
});

test('10. Expired Pending hold: customer reschedule rejected (HOLD_EXPIRED), staff reschedule refreshes hold', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  const mOlaya = await getClient(mgrOlaya.email);
  try {
    await fsAdminSet('bookings/expired_hold_bk', {
      id: 'expired_hold_bk', userId: custA.uid, userName: 'Customer A',
      barberUid: barberOlaya2.uid, branchId: 'Olaya Main', branchName: 'Olaya Main',
      date: FUTURE_WED, time: '10:00 AM', startMinute: 600, endMinute: 630,
      durationMinutes: 30, status: 'Pending', holdExpiresAt: Date.now() - 5000,
      amount: 120, rescheduleCount: 0, createdAt: Date.now() - 4000000,
    });

    // Customer direct reschedule on expired hold is denied with HOLD_EXPIRED
    await assert.rejects(
      () => httpsCallable(cA.functions, 'rescheduleBooking')({
        bookingId: 'expired_hold_bk', newDate: FUTURE_WED, newTime: '11:00 AM',
      }),
      /HOLD_EXPIRED/
    );

    // Staff reschedule refreshes holdExpiresAt into the future so Customer B cannot double-book
    await httpsCallable(mOlaya.functions, 'rescheduleBooking')({
      bookingId: 'expired_hold_bk', newDate: FUTURE_WED, newTime: '11:00 AM',
    });
    const refreshed = await getDoc(doc(mOlaya.db, 'bookings', 'expired_hold_bk'));
    assert.ok(refreshed.data().holdExpiresAt > Date.now() + 50 * 60 * 1000);

    await assert.rejects(
      () => httpsCallable(cB.functions, 'createBooking')({
        barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
        date: FUTURE_WED, time: '11:00 AM',
      }),
      /SLOT_TAKEN|already-exists/
    );
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(mOlaya.app)]);
  }
});

test('11. Customer cannot cancel past or already-rated Approved bookings', async () => {
  const cA = await getClient(custA.email);
  try {
    await fsAdminSet('bookings/past_completed_bk', {
      id: 'past_completed_bk', userId: custA.uid, userName: 'Customer A',
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', branchName: 'Olaya Main',
      date: '2025-01-15', time: '10:00 AM', startMinute: 600, endMinute: 630,
      durationMinutes: 30, status: 'Approved', amount: 120, createdAt: 1700000000000,
    });
    await fsAdminSet('bookings/rated_future_bk', {
      id: 'rated_future_bk', userId: custA.uid, userName: 'Customer A',
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', branchName: 'Olaya Main',
      date: FUTURE_WED, time: '2:00 PM', startMinute: 840, endMinute: 870,
      durationMinutes: 30, status: 'Approved', rating: 5, amount: 120, createdAt: Date.now(),
    });

    await assert.rejects(
      () => httpsCallable(cA.functions, 'requestBookingCancellation')({ bookingId: 'past_completed_bk' }),
      /PAST_BOOKING/
    );
    await assert.rejects(
      () => httpsCallable(cA.functions, 'requestBookingCancellation')({ bookingId: 'rated_future_bk' }),
      /BOOKING_ALREADY_COMPLETED/
    );
  } finally {
    await deleteApp(cA.app);
  }
});

test('12. Cross-branch barberAvailability/workingHours takeover & barberServices price/duration abuse denied', async () => {
  const mOlaya = await getClient(mgrOlaya.email);
  const bOlaya1 = await getClient(barberOlaya1.email);
  const cA = await getClient(custA.email);
  try {
    // Olaya manager cannot create availability/workingHours doc for Tahlia barber
    await assertPermDenied(() =>
      setDoc(doc(mOlaya.db, 'barberAvailability', barberTahlia.uid), {
        branchId: 'Olaya Main', status: 'unavailable',
      })
    );
    await assertPermDenied(() =>
      setDoc(doc(mOlaya.db, 'workingHours', barberTahlia.uid), {
        branchId: 'Olaya Main', days: {},
      })
    );

    // Barber cannot create 0-price or sub-15-min duration service
    await assertPermDenied(() =>
      setDoc(doc(bOlaya1.db, 'barberServices', 'abuse_zero'), {
        id: 'abuse_zero', barberUid: barberOlaya1.uid, branchId: 'Olaya Main',
        price: 0, duration: 30, isActive: true,
      })
    );
    await assertPermDenied(() =>
      setDoc(doc(bOlaya1.db, 'barberServices', 'abuse_dur'), {
        id: 'abuse_dur', barberUid: barberOlaya1.uid, branchId: 'Olaya Main',
        price: 100, duration: 5, isActive: true,
      })
    );

    // Even if a barberServices doc shares an ID with branchCatalog (seeded via admin), branchCatalog price wins
    await fsAdminSet('barberServices/override_attempt', {
      id: 'svc_explicit_30', barberUid: barberOlaya1.uid, branchId: 'Olaya Main',
      nameAr: 'محاولة', nameEn: 'Override', price: 1, duration: 30, isActive: true,
    });
    const res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_explicit_30'],
      date: FUTURE_WED, time: '12:00 PM',
    });
    assert.equal(res.data.booking.amount, 120); // Authoritative branchCatalog price, NOT 1
  } finally {
    await Promise.all([deleteApp(mOlaya.app), deleteApp(bOlaya1.app), deleteApp(cA.app)]);
  }
});
