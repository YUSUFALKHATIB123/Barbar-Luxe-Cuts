import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

// Compute dynamic Europe/Istanbul dates within the 4-day advance window!
function getIstanbulDateOffset(offsetDays) {
  const istanbulMs = Date.now() + 180 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(istanbulMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function isSundayIso(dateStr) {
  const [y, m, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).getUTCDay() === 0;
}
function getWeekdayKey(dateStr) {
  const keys = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const [y, m, day] = dateStr.split('-').map(Number);
  return keys[new Date(Date.UTC(y, m - 1, day)).getUTCDay()];
}

const VALID_DAYS = [1, 2, 3, 4].map(getIstanbulDateOffset).filter((d) => !isSundayIso(d));
const DAY_1 = VALID_DAYS[0];
const DAY_2 = VALID_DAYS[1];
const DAY_3 = VALID_DAYS[2];
const BEYOND_4_DAYS = [5, 6, 7].map(getIstanbulDateOffset).find((d) => !isSundayIso(d));
const NEXT_SUNDAY = [1, 2, 3, 4, 5, 6, 7].map(getIstanbulDateOffset).find(isSundayIso);

async function createAuthUser(email, claims = null) {
  const res = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123!', returnSecureToken: true }),
  });
  const data = await res.json();
  assert.ok(data.localId);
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
  const app = initializeApp({ apiKey: 'fake-key', projectId: PROJECT_ID }, `p3_${email}_${Math.random()}`);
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
    return code === 'permission-denied' || code === 'functions/permission-denied' || String(err).includes('PERMISSION_DENIED');
  });
}

let custA, custB, barber1, barber2, mgrBranch1, owner;

test('Setup Phase 3 users, shared branch catalog, operatingHours, and coupons', async () => {
  custA = await createAuthUser('p3.custa@test.local');
  custB = await createAuthUser('p3.custb@test.local');
  barber1 = await createAuthUser('p3.b1@test.local', { role: 'barber', branchId: 'Istanbul Main' });
  barber2 = await createAuthUser('p3.b2@test.local', { role: 'barber', branchId: 'Istanbul Main' });
  mgrBranch1 = await createAuthUser('p3.mgr1@test.local', { role: 'branch_manager', branchId: 'Istanbul Main' });
  owner = await createAuthUser('p3.owner@test.local', { role: 'owner', branchId: null });

  await fsAdminSet(`users/${custA.uid}`, { uid: custA.uid, name: 'Ahmet', phone: '05321112233', email: custA.email, role: 'customer', avatar: '' });
  await fsAdminSet(`users/${custB.uid}`, { uid: custB.uid, name: 'Mehmet', phone: '05321112244', email: custB.email, role: 'customer', avatar: '' });
  await fsAdminSet(`users/${barber1.uid}`, { uid: barber1.uid, name: 'Kemal', phone: '05322223344', whatsapp: '905322223344', email: barber1.email, role: 'barber', branchId: 'Istanbul Main' });
  await fsAdminSet(`users/${barber2.uid}`, { uid: barber2.uid, name: 'Emre', phone: '05322223355', email: barber2.email, role: 'barber', branchId: 'Istanbul Main' });
  await fsAdminSet(`users/${mgrBranch1.uid}`, { uid: mgrBranch1.uid, name: 'Branch Mgr', phone: '05323334455', email: mgrBranch1.email, role: 'branch_manager', branchId: 'Istanbul Main' });

  await fsAdminSet(`publicBarbers/${barber1.uid}`, {
    uid: barber1.uid, displayName: 'Kemal', avatar: '', branchId: 'Istanbul Main', branchName: 'Istanbul Main', isVisible: true, averageRating: 0, ratingCount: 0, updatedAt: Date.now(),
  });

  // Shared fixed service catalog per branch
  await fsAdminSet('branchCatalog/Istanbul Main', {
    services: [
      { id: 'svc_cut', nameAr: 'قصة شعر', nameEn: 'Haircut', price: 300, duration: 30 },
      { id: 'svc_beard', nameAr: 'لحية', nameEn: 'Beard Trim', price: 150, duration: 30 },
    ],
  });

  // Configurable operating hours: DAY_1 is 10:00 - 18:00; Sunday is forced closed even if set closed:false
  const day1Key = getWeekdayKey(DAY_1);
  await fsAdminSet('branchSettings/Istanbul Main', {
    branchId: 'Istanbul Main',
    name: 'Istanbul Main',
    operatingHours: {
      [day1Key]: { start: '10:00', end: '18:00', closed: false },
      sunday: { start: '09:00', end: '22:00', closed: false }, // MUST still be rejected by backend!
    },
  });

  // Active coupon for server-side redemption
  await fsAdminSet('coupons/coup_tr10', {
    id: 'coup_tr10', code: 'TR10', discountType: 'percentage', discountValue: 10,
    validFrom: '2025-01-01', validTo: '2030-01-01', usedCount: 0, usageLimit: 5,
    branchId: 'Istanbul Main', isActive: true,
  });
});

test('1. 4-day advance limit, Sunday closure (no override), branch operatingHours & receipt validation', async () => {
  const cA = await getClient(custA.email);
  try {
    const createFn = httpsCallable(cA.functions, 'createBooking');

    // > 4 days rejected
    await assert.rejects(
      () => createFn({ barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: BEYOND_4_DAYS, time: '11:00 AM' }),
      /ADVANCE_LIMIT_EXCEEDED/
    );

    // Sunday rejected even though branchSettings.operatingHours.sunday.closed == false
    if (NEXT_SUNDAY) {
      await assert.rejects(
        () => createFn({ barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: NEXT_SUNDAY, time: '11:00 AM' }),
        /SALON_CLOSED_SUNDAY/
      );
    }

    // Outside configured branch hours (10:00-18:00 on DAY_1) -> 9:00 AM and 6:00 PM rejected
    await assert.rejects(
      () => createFn({ barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_1, time: '9:00 AM' }),
      /OUTSIDE_BRANCH_HOURS/
    );
    await assert.rejects(
      () => createFn({ barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_1, time: '6:00 PM' }),
      /OUTSIDE_BRANCH_HOURS/
    );

    // blob: receiptUrl rejected
    await assert.rejects(
      () => createFn({
        barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'],
        date: DAY_1, time: '10:00 AM', paymentMethod: 'transfer', receiptUrl: 'blob:http://localhost/fake',
      }),
      /INVALID_RECEIPT_URL/
    );

    // Valid booking with server-side coupon TR10 (10% off 300 = 270) & valid https receiptUrl succeeds!
    const okRes = await createFn({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'],
      date: DAY_1, time: '10:00 AM', paymentMethod: 'transfer',
      receiptUrl: 'https://firebasestorage.googleapis.com/v0/b/barbar-luxe-cuts-yk-2026.appspot.com/o/receipt.jpg',
      couponCode: 'TR10',
    });
    assert.equal(okRes.data.booking.amount, 270);
    assert.equal(okRes.data.booking.discountAmount, 30);
  } finally {
    await deleteApp(cA.app);
  }
});

test('2. Security: shared catalog (barberServices locked), peer-barber booking read denied, coupons/barberReports locked', async () => {
  const b1 = await getClient(barber1.email);
  const b2 = await getClient(barber2.email);
  const cA = await getClient(custA.email);
  try {
    // Barber cannot write barberServices (shared fixed branch catalog only)
    await assertPermDenied(() =>
      setDoc(doc(b1.db, 'barberServices', 'b1_custom'), {
        id: 'b1_custom', barberUid: barber1.uid, branchId: 'Istanbul Main', price: 100, isActive: true,
      })
    );

    // Customer cannot directly increment coupon usedCount
    await assertPermDenied(() => updateDoc(doc(cA.db, 'coupons', 'coup_tr10'), { usedCount: 2 }));

    // Barber cannot write barberReports with another branchId
    await assertPermDenied(() =>
      setDoc(doc(b1.db, 'barberReports', 'rep_spoof'), {
        barberUid: barber1.uid, branchId: 'Other Branch', totalRevenue: 0,
      })
    );

    // Barber 1 can list own bookings; Barber 2 cannot list Barber 1's bookings
    const b1Own = await getDocs(query(collection(b1.db, 'bookings'), where('branchName', '==', 'Istanbul Main'), where('barberUid', '==', barber1.uid)));
    assert.ok(b1Own.size >= 1);
    await assertPermDenied(() =>
      getDocs(query(collection(b2.db, 'bookings'), where('branchName', '==', 'Istanbul Main'), where('barberUid', '==', barber1.uid)))
    );
  } finally {
    await Promise.all([deleteApp(b1.app), deleteApp(b2.app), deleteApp(cA.app)]);
  }
});

test('3. Time-bound barber unavailability, conflict detection (no silent cancel), and early return', async () => {
  const b1 = await getClient(barber1.email);
  const cB = await getClient(custB.email);
  try {
    // Set unavailability covering DAY_1 10:00 AM - 12:00 PM (overlaps Customer A's 10:00 AM booking!)
    const [y, m, d] = DAY_1.split('-').map(Number);
    const fromUtc = Date.UTC(y, m - 1, d, 10, 0) - 180 * 60 * 1000;
    const untilUtc = Date.UTC(y, m - 1, d, 12, 0) - 180 * 60 * 1000;

    const unavailRes = await httpsCallable(b1.functions, 'setBarberUnavailability')({
      startUtcMs: fromUtc, endUtcMs: untilUtc, reason: 'Personal errand',
    });
    assert.equal(unavailRes.data.ok, true);
    assert.ok(unavailRes.data.conflicts.length >= 1, 'Must detect conflicting booking without silently cancelling it');

    // New booking at 11:00 AM on DAY_1 is blocked
    await assert.rejects(
      () => httpsCallable(cB.functions, 'createBooking')({
        barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_1, time: '11:00 AM',
      }),
      /BARBER_UNAVAILABLE_WINDOW/
    );

    // Barber returns early -> 11:00 AM is immediately bookable again!
    await httpsCallable(b1.functions, 'setBarberUnavailability')({ returnEarly: true });
    const bookRes = await httpsCallable(cB.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_1, time: '11:00 AM',
    });
    assert.equal(bookRes.data.booking.time, '11:00 AM');
  } finally {
    await Promise.all([deleteApp(b1.app), deleteApp(cB.app)]);
  }
});

test('4. Owner exceptional closure cancels affected prepaid booking, creates refund due, handles notif failure, and manual refund', async () => {
  const cA = await getClient(custA.email);
  const own = await getClient(owner.email);
  try {
    // Create a prepaid booking on DAY_2 at 2:00 PM
    const bRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'],
      date: DAY_2, time: '2:00 PM', paymentMethod: 'transfer',
      receiptUrl: 'https://firebasestorage.googleapis.com/v0/b/barbar-luxe-cuts-yk-2026.appspot.com/o/r2.jpg',
    });
    const bkId = bRes.data.booking.id;

    // Owner creates partial-day closure 1:00 PM - 3:00 PM with simulated notification failure
    const clRes = await httpsCallable(own.functions, 'manageBranchClosure')({
      action: 'create', branchIds: ['Istanbul Main'], date: DAY_2, isFullDay: false,
      startTime: '13:00', endTime: '15:00', title: 'Power Maintenance', reason: 'Utility work',
      type: 'exceptional', simulateNotificationFailure: true,
    });
    assert.equal(clRes.data.cancelledCount, 1);
    assert.equal(clRes.data.refundsCreated, 1);
    assert.equal(clRes.data.notificationsFailed, 1);

    // Booking is still cancelled (notif failure did NOT reverse cancellation) and refund is 'due' (NOT 'refunded')
    const bkAfter = await getDoc(doc(own.db, 'bookings', bkId));
    assert.equal(bkAfter.data().status, 'Rejected');
    assert.equal(bkAfter.data().refundStatus, 'due');

    const refundDoc = await getDoc(doc(own.db, 'refunds', `refund_${bkId}`));
    assert.equal(refundDoc.exists(), true);
    assert.equal(refundDoc.data().status, 'due');
    assert.equal(refundDoc.data().amountDue, 300);

    // New booking in closed window blocked
    await assert.rejects(
      () => httpsCallable(cA.functions, 'createBooking')({
        barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_2, time: '2:00 PM',
      }),
      /BRANCH_CLOSED/
    );

    // Owner records manual refund
    await httpsCallable(own.functions, 'recordManualRefund')({
      refundId: `refund_${bkId}`, amount: 300, date: DAY_1, method: 'bank_transfer', reference: 'TR-REF-001',
    });
    const refundAfter = await getDoc(doc(own.db, 'refunds', `refund_${bkId}`));
    assert.equal(refundAfter.data().status, 'refunded');
    assert.equal(refundAfter.data().amountRefunded, 300);

    // Owner deletes closure -> slot becomes bookable again, cancelled booking stays Rejected
    await httpsCallable(own.functions, 'manageBranchClosure')({ action: 'delete', closureId: clRes.data.closureId });
    const rebook = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_2, time: '2:00 PM',
    });
    assert.equal(rebook.data.booking.time, '2:00 PM');
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(own.app)]);
  }
});

test('5. Customer cancellation request -> 30-min escalation to manager -> approval + notification retry sweep', async () => {
  const cA = await getClient(custA.email);
  const mgr = await getClient(mgrBranch1.email);
  const own = await getClient(owner.email);
  try {
    const bRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_2, time: '4:00 PM',
    });
    const bkId = bRes.data.booking.id;

    // Customer direct cancelBooking is rejected with USE_CANCELLATION_REQUEST
    await assert.rejects(
      () => httpsCallable(cA.functions, 'cancelBooking')({ bookingId: bkId }),
      /USE_CANCELLATION_REQUEST/
    );

    // Customer submits cancellation request -> pending_barber, slot stays reserved
    const reqRes = await httpsCallable(cA.functions, 'requestBookingCancellation')({
      bookingId: bkId, reason: 'Schedule conflict',
    });
    assert.equal(reqRes.data.cancellationRequest.status, 'pending_barber');

    // Branch manager CANNOT respond before 30-minute escalation
    await assertPermDenied(() =>
      httpsCallable(mgr.functions, 'respondToCancellationRequest')({ bookingId: bkId, decision: 'approve' })
    );

    // Simulate 31 minutes passing via owner maintenance sweep -> escalates to pending_manager & retries failed notifications
    const sweepRes = await httpsCallable(own.functions, 'runMaintenanceSweep')({
      nowOverrideMs: Date.now() + 31 * 60 * 1000,
    });
    assert.ok(sweepRes.data.escalatedCancellations >= 1);
    assert.ok(sweepRes.data.retriedNotifications >= 1);

    const afterEscalation = await getDoc(doc(mgr.db, 'bookings', bkId));
    assert.equal(afterEscalation.data().cancellationRequest.status, 'pending_manager');

    // Now branch manager CAN approve -> booking becomes Rejected & slot is released!
    await httpsCallable(mgr.functions, 'respondToCancellationRequest')({
      bookingId: bkId, decision: 'approve', reason: 'Manager approved after escalation',
    });
    const afterApprove = await getDoc(doc(mgr.db, 'bookings', bkId));
    assert.equal(afterApprove.data().status, 'Rejected');
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(mgr.app), deleteApp(own.app)]);
  }
});

test('6. Barber-specific customer blocking (blocks only that barber; other barbers remain bookable)', async () => {
  const b1 = await getClient(barber1.email);
  const cA = await getClient(custA.email);
  try {
    await httpsCallable(b1.functions, 'setBarberCustomerBlock')({
      customerUid: custA.uid, blocked: true, reason: 'Repeated misses',
    });

    // Customer A blocked with barber1
    await assert.rejects(
      () => httpsCallable(cA.functions, 'createBooking')({
        barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_3, time: '11:00 AM',
      }),
      /BARBER_BLOCKED_CUSTOMER/
    );

    // Customer A CAN still book barber2 in the same branch!
    const b2Res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber2.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_3, time: '11:00 AM',
    });
    assert.equal(b2Res.data.booking.barberUid, barber2.uid);

    // Barber 1 unblocks Customer A -> Customer A can book barber1 again
    await httpsCallable(b1.functions, 'setBarberCustomerBlock')({ customerUid: custA.uid, blocked: false });
    const b1Res = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_3, time: '12:00 PM',
    });
    assert.equal(b1Res.data.booking.barberUid, barber1.uid);
  } finally {
    await Promise.all([deleteApp(b1.app), deleteApp(cA.app)]);
  }
});

test('7. Post-completion ratings via submitBookingReview & publicBarbers aggregation', async () => {
  const cA = await getClient(custA.email);
  const b1 = await getClient(barber1.email);
  try {
    const bRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'], date: DAY_3, time: '1:00 PM',
    });
    const bkId = bRes.data.booking.id;

    // Approve booking (still future, NOT completed)
    await httpsCallable(b1.functions, 'updateBookingStatus')({ bookingId: bkId, action: 'approve' });

    // Direct client Firestore rating update is DENIED
    await assertPermDenied(() => updateDoc(doc(cA.db, 'bookings', bkId), { rating: 5 }));

    // submitBookingReview on future non-completed Approved booking is REJECTED
    await assert.rejects(
      () => httpsCallable(cA.functions, 'submitBookingReview')({ bookingId: bkId, rating: 5, comment: 'Too early' }),
      /SERVICE_NOT_COMPLETED/
    );

    // Barber marks booking Completed -> customer review succeeds & aggregates into publicBarbers + barberReviews!
    await httpsCallable(b1.functions, 'updateBookingStatus')({ bookingId: bkId, action: 'complete' });
    await httpsCallable(cA.functions, 'submitBookingReview')({ bookingId: bkId, rating: 4, comment: 'Great haircut!' });

    const reviewDoc = await getDoc(doc(cA.db, 'barberReviews', bkId));
    assert.equal(reviewDoc.exists(), true);
    assert.equal(reviewDoc.data().rating, 4);
    assert.equal(reviewDoc.data().comment, 'Great haircut!');

    const pubBarber = await getDoc(doc(cA.db, 'publicBarbers', barber1.uid));
    assert.equal(pubBarber.data().ratingCount, 1);
    assert.equal(pubBarber.data().averageRating, 4);

    // Duplicate review denied
    await assert.rejects(
      () => httpsCallable(cA.functions, 'submitBookingReview')({ bookingId: bkId, rating: 5 }),
      /ALREADY_RATED/
    );
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(b1.app)]);
  }
});

test('8. Round 1 security & lifecycle regression: favorites hijack denied, unpaid walk-in cancel creates NO refund', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  const b1 = await getClient(barber1.email);
  const own = await getClient(owner.email);
  try {
    // Customer A creates a favorite; Customer B trying to overwrite/hijack it MUST be denied
    await setDoc(doc(cA.db, 'favorites', `${custA.uid}__${barber1.uid}`), {
      userId: custA.uid, barberId: barber1.uid, createdAt: Date.now(),
    });
    await assertPermDenied(() =>
      updateDoc(doc(cB.db, 'favorites', `${custA.uid}__${barber1.uid}`), { userId: custB.uid })
    );

    // Unpaid pay-at-salon walk-in booking cancelled by staff MUST NOT create a refund obligation
    const wRes = await httpsCallable(b1.functions, 'createStaffBooking')({
      barberUid: barber1.uid, branchId: 'Istanbul Main', serviceIds: ['svc_cut'],
      date: DAY_3, time: '3:00 PM', customerName: 'Walk-in Ali', paymentMethod: 'salon',
    });
    const wId = wRes.data.booking.id;
    await httpsCallable(b1.functions, 'cancelBooking')({ bookingId: wId, reason: 'Client left' });
    const refundSnap = await getDoc(doc(own.db, 'refunds', `refund_${wId}`));
    assert.equal(refundSnap.exists(), false, 'Unpaid pay-at-salon walk-in must never create a refund obligation');
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(b1.app), deleteApp(own.app)]);
  }
});
