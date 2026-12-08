import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc } from 'firebase/firestore';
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
const FUTURE_DATE = [1, 2, 3, 4].map(getIstanbulDateOffset).find((d) => !isSundayIso(d));
const PAST_DATE = '2020-01-10';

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

async function getClient(email = null) {
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: PROJECT_ID },
    `p23_${email || 'anon'}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  if (email) {
    await signInWithEmailAndPassword(auth, email, 'Password123!');
  }
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const functions = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  return { app, auth, db, functions };
}

let custA, custB, barberOlaya1, barberOlaya2, barberTahlia, disabledBarber, mgrOlaya, mgrTahlia, owner;

test('Seed users, barbers, and authoritative service catalogs', async () => {
  custA = await createAuthUser('p23.custa@test.local');
  custB = await createAuthUser('p23.custb@test.local');
  barberOlaya1 = await createAuthUser('p23.bo1@test.local', { role: 'barber', branchId: 'Olaya Main' });
  barberOlaya2 = await createAuthUser('p23.bo2@test.local', { role: 'barber', branchId: 'Olaya Main' });
  barberTahlia = await createAuthUser('p23.bt1@test.local', { role: 'barber', branchId: 'Tahlia Branch' });
  disabledBarber = await createAuthUser('p23.bdis@test.local', { role: 'barber', branchId: 'Olaya Main' });
  mgrOlaya = await createAuthUser('p23.mgro@test.local', { role: 'branch_manager', branchId: 'Olaya Main' });
  mgrTahlia = await createAuthUser('p23.mgrt@test.local', { role: 'branch_manager', branchId: 'Tahlia Branch' });
  owner = await createAuthUser('p23.owner@test.local', { role: 'owner', branchId: null });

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
  await fsAdminSet(`users/${disabledBarber.uid}`, {
    uid: disabledBarber.uid, name: 'Disabled Barber', phone: '0502000004', email: disabledBarber.email, role: 'barber', branchId: 'Olaya Main', disabled: true,
  });

  // Authoritative branch catalogs (svc_30 = 30m / 150 SAR, svc_60 = 60m / 250 SAR)
  await fsAdminSet('branchCatalog/Olaya Main', {
    services: [
      { id: 'svc_30', nameAr: 'قصة شعر', nameEn: 'Royal Cut', price: 150, duration: 30 },
      { id: 'svc_60', nameAr: 'باقة ملكية', nameEn: 'Royal Package', price: 250, duration: 60 },
    ],
  });
  await fsAdminSet('branchCatalog/Tahlia Branch', {
    services: [
      { id: 'svc_30', nameAr: 'قصة شعر', nameEn: 'Royal Cut', price: 160, duration: 30 },
    ],
  });
});

test('1. Successful booking computes authoritative price/duration and writes non-PII barberSlots', async () => {
  const cA = await getClient(custA.email);
  try {
    const createBooking = httpsCallable(cA.functions, 'createBooking');
    const res = await createBooking({
      barberUid: barberOlaya1.uid,
      branchId: 'Olaya Main',
      serviceIds: ['svc_30'],
      date: FUTURE_DATE,
      time: '9:00 AM',
      paymentMethod: 'salon',
    });

    const b = res.data.booking;
    assert.equal(b.userId, custA.uid);
    assert.equal(b.barberUid, barberOlaya1.uid);
    assert.equal(b.branchId, 'Olaya Main');
    assert.equal(b.amount, 150);
    assert.equal(b.durationMinutes, 30);
    assert.equal(b.status, 'Pending');
    assert.equal(b.paymentStatus, 'unverified');

    // Verify barberSlots projection is readable by Customer B with ZERO PII
    const cB = await getClient(custB.email);
    try {
      const slotSnap = await getDoc(doc(cB.db, 'barberSlots', `${barberOlaya1.uid}_${FUTURE_DATE}`));
      assert.equal(slotSnap.exists(), true);
      const slotData = slotSnap.data();
      assert.equal(slotData.reservations.length, 1);
      assert.equal('userName' in slotData.reservations[0], false);
      assert.equal('userId' in slotData.reservations[0], false);
    } finally {
      await deleteApp(cB.app);
    }
  } finally {
    await deleteApp(cA.app);
  }
});

test('2. Two simultaneous requests for the exact same slot: strictly 1 succeeds, 1 fails with SLOT_TAKEN', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  try {
    const fnA = httpsCallable(cA.functions, 'createBooking');
    const fnB = httpsCallable(cB.functions, 'createBooking');

    const [r1, r2] = await Promise.allSettled([
      fnA({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '10:00 AM' }),
      fnB({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '10:00 AM' }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, `Expected exactly 1 winner, got ${fulfilled.length}`);
    assert.equal(rejected.length, 1, `Expected exactly 1 rejection, got ${rejected.length}`);
    assert.match(String(rejected[0].reason?.message || rejected[0].reason?.code), /SLOT_TAKEN|already-exists/);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app)]);
  }
});

test('3. Overlapping appointments (60-minute booking blocks 30-minute overlap, allows adjacent)', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  try {
    const fnA = httpsCallable(cA.functions, 'createBooking');
    const fnB = httpsCallable(cB.functions, 'createBooking');

    // Reserve 12:00 PM - 1:00 PM (60 min)
    await fnA({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_60'], date: FUTURE_DATE, time: '12:00 PM' });

    // 12:30 PM overlaps -> rejected
    await assert.rejects(
      () => fnB({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '12:30 PM' }),
      /SLOT_TAKEN|already-exists/
    );

    // 11:30 AM with 60-min service (11:30 - 12:30) overlaps -> rejected
    await assert.rejects(
      () => fnB({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_60'], date: FUTURE_DATE, time: '11:30 AM' }),
      /SLOT_TAKEN|already-exists/
    );

    // 1:00 PM adjacent -> succeeds
    const adj = await fnB({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '1:00 PM' });
    assert.equal(adj.data.booking.time, '1:00 PM');
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app)]);
  }
});

test('4 & 5. Different barbers and different branches can book the exact same time slot', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  try {
    const fnA = httpsCallable(cA.functions, 'createBooking');
    const fnB = httpsCallable(cB.functions, 'createBooking');

    // Same branch (Olaya Main), different barber (barberOlaya2) at 10:00 AM -> succeeds
    const rOlaya2 = await fnA({ barberUid: barberOlaya2.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '10:00 AM' });
    assert.equal(rOlaya2.data.booking.barberUid, barberOlaya2.uid);

    // Different branch (Tahlia Branch) at 10:00 AM -> succeeds with Tahlia price (160)
    const rTahlia = await fnB({ barberUid: barberTahlia.uid, branchId: 'Tahlia Branch', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '10:00 AM' });
    assert.equal(rTahlia.data.booking.branchId, 'Tahlia Branch');
    assert.equal(rTahlia.data.booking.amount, 160);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app)]);
  }
});

test('6, 7 & 8. Invalid barber, disabled barber, and invalid/past appointments are rejected', async () => {
  const cA = await getClient(custA.email);
  try {
    const fn = httpsCallable(cA.functions, 'createBooking');

    // 6. Invalid barber
    await assert.rejects(
      () => fn({ barberUid: 'no_such_barber', branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '2:00 PM' }),
      /INVALID_BARBER|not-found/
    );

    // 7. Disabled barber
    await assert.rejects(
      () => fn({ barberUid: disabledBarber.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '2:00 PM' }),
      /BARBER_UNAVAILABLE|failed-precondition/
    );

    // 8. Past date & invalid time
    await assert.rejects(
      () => fn({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: PAST_DATE, time: '2:00 PM' }),
      /PAST_BOOKING|failed-precondition/
    );
    await assert.rejects(
      () => fn({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '99:99 PM' }),
      /INVALID_TIME|invalid-argument/
    );
  } finally {
    await deleteApp(cA.app);
  }
});

test('9 & 10. Unauthorized booking attempts, direct Firestore bypass, and booking for another user are denied', async () => {
  const anon = await getClient(null);
  const cA = await getClient(custA.email);
  try {
    // 9a. Unauthenticated callable rejected
    const anonFn = httpsCallable(anon.functions, 'createBooking');
    await assert.rejects(
      () => anonFn({ barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '3:00 PM' }),
      /unauthenticated|Authentication is required/i
    );

    // 9b. Direct client Firestore create on bookings & barberSlots denied by rules
    await assert.rejects(
      () => setDoc(doc(cA.db, 'bookings', 'bypass_1'), { userId: custA.uid, status: 'Pending', amount: 1, branchName: 'Olaya Main' }),
      (e) => e?.code === 'permission-denied'
    );
    await assert.rejects(
      () => setDoc(doc(cA.db, 'barberSlots', `${barberOlaya1.uid}_${FUTURE_DATE}`), { reservations: [] }),
      (e) => e?.code === 'permission-denied'
    );

    // 10. Customer A attempting to book on behalf of Customer B rejected
    const fnA = httpsCallable(cA.functions, 'createBooking');
    await assert.rejects(
      () => fnA({ userId: custB.uid, barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '3:00 PM' }),
      /permission-denied|behalf of another user/i
    );
  } finally {
    await Promise.all([deleteApp(anon.app), deleteApp(cA.app)]);
  }
});

test('11. Duplicate request with same clientRequestId is idempotent (no duplicate slot or error)', async () => {
  const cA = await getClient(custA.email);
  try {
    const fn = httpsCallable(cA.functions, 'createBooking');
    const reqPayload = {
      barberUid: barberOlaya1.uid,
      branchId: 'Olaya Main',
      serviceIds: ['svc_30'],
      date: FUTURE_DATE,
      time: '4:00 PM',
      clientRequestId: 'retry-key-123',
    };
    const first = await fn(reqPayload);
    const second = await fn(reqPayload);

    assert.equal(first.data.idempotent, false);
    assert.equal(second.data.idempotent, true);
    assert.equal(first.data.booking.id, second.data.booking.id);
  } finally {
    await deleteApp(cA.app);
  }
});

test('12, 13 & 14. Cancellation releases slot, repeated cancellation is safe, and branch isolation is enforced', async () => {
  const cA = await getClient(custA.email);
  const cB = await getClient(custB.email);
  const mOlaya = await getClient(mgrOlaya.email);
  const mTahlia = await getClient(mgrTahlia.email);

  try {
    // Create a booking at 5:00 PM for Olaya Main and 5:00 PM for Tahlia Branch
    const bOlayaRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '5:00 PM',
    });
    const bTahliaRes = await httpsCallable(cA.functions, 'createBooking')({
      barberUid: barberTahlia.uid, branchId: 'Tahlia Branch', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '5:00 PM',
    });
    const olayaBookingId = bOlayaRes.data.booking.id;
    const tahliaBookingId = bTahliaRes.data.booking.id;

    // 14. Cross-user & cross-branch cancellation denied
    await assert.rejects(
      () => httpsCallable(cB.functions, 'cancelBooking')({ bookingId: olayaBookingId }),
      /permission-denied|Not authorized/i
    );
    await assert.rejects(
      () => httpsCallable(mOlaya.functions, 'cancelBooking')({ bookingId: tahliaBookingId }),
      /permission-denied|Not authorized/i
    );

    // 12. Olaya branch manager cancels Olaya booking -> history preserved as Rejected & slot released
    // (Customers now use requestBookingCancellation per Phase 3 Section 4.H)
    const cancel1 = await httpsCallable(mOlaya.functions, 'cancelBooking')({ bookingId: olayaBookingId });
    assert.equal(cancel1.data.ok, true);
    assert.equal(cancel1.data.alreadyCancelled, false);

    const cancelledDoc = await getDoc(doc(cA.db, 'bookings', olayaBookingId));
    assert.equal(cancelledDoc.exists(), true);
    assert.equal(cancelledDoc.data().status, 'Rejected');

    // 13. Repeated cancellation is safe & idempotent
    const cancel2 = await httpsCallable(mOlaya.functions, 'cancelBooking')({ bookingId: olayaBookingId });
    assert.equal(cancel2.data.ok, true);
    assert.equal(cancel2.data.alreadyCancelled, true);

    // Slot 5:00 PM is now released -> Customer B can successfully book it!
    const rebook = await httpsCallable(cB.functions, 'createBooking')({
      barberUid: barberOlaya1.uid, branchId: 'Olaya Main', serviceIds: ['svc_30'], date: FUTURE_DATE, time: '5:00 PM',
    });
    assert.equal(rebook.data.booking.userId, custB.uid);

    // Tahlia branch manager CAN cancel Tahlia booking
    const mgrCancel = await httpsCallable(mTahlia.functions, 'cancelBooking')({ bookingId: tahliaBookingId });
    assert.equal(mgrCancel.data.ok, true);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(mOlaya.app), deleteApp(mTahlia.app)]);
  }
});
