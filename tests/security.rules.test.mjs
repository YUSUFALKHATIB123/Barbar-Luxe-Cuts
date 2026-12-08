import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
} from 'firebase/firestore';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes, deleteObject } from 'firebase/storage';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const STORAGE_BUCKET = `${PROJECT_ID}.appspot.com`;

async function createAuthUser(email, claims = null) {
  const res = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123!', returnSecureToken: true }),
  });
  const data = await res.json();
  assert.ok(data.localId, `Failed to create auth user ${email}: ${JSON.stringify(data)}`);

  if (claims) {
    const upd = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner',
      },
      body: JSON.stringify({
        localId: data.localId,
        customAttributes: JSON.stringify(claims),
      }),
    });
    assert.equal(upd.status, 200, `Failed to set custom claims: ${await upd.text()}`);
  }
  return { uid: data.localId, email };
}

function toFsFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) fields[k] = { nullValue: null };
    else if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') {
      fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    } else if (Array.isArray(v)) {
      fields[k] = { arrayValue: { values: v.map((item) => ({ stringValue: String(item) })) } };
    }
  }
  return { fields };
}

async function fsAdminSet(docPath, obj) {
  const res = await fetch(`${FS_BASE}/${docPath}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner',
    },
    body: JSON.stringify(toFsFields(obj)),
  });
  assert.equal(res.status, 200, `Admin seed failed for ${docPath}: ${await res.text()}`);
}

async function getClient(email = null) {
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: PROJECT_ID, storageBucket: STORAGE_BUCKET },
    `app_${email || 'anon'}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  if (email) {
    await signInWithEmailAndPassword(auth, email, 'Password123!');
  }
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const storage = getStorage(app);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
  return { app, auth, db, storage };
}

async function assertPermDenied(fn) {
  await assert.rejects(fn, (err) => {
    const code = err?.code || '';
    return code === 'permission-denied' || code === 'storage/unauthorized' || String(err).includes('PERMISSION_DENIED');
  });
}

let ownerUser;
let managerOlaya;
let barberOlaya;
let barberTahlia;
let customerA;
let customerB;
let legacyUser;
let disabledBarber;
let staleClaimUser;

test('Setup users, legacy records, and emulator fixtures', async () => {
  ownerUser = await createAuthUser('owner@luxecuts.test', { role: 'owner', branchId: null });
  managerOlaya = await createAuthUser('mgr.olaya@luxecuts.test', { role: 'branch_manager', branchId: 'Olaya Main' });
  barberOlaya = await createAuthUser('barber.olaya@luxecuts.test', { role: 'barber', branchId: 'Olaya Main' });
  barberTahlia = await createAuthUser('barber.tahlia@luxecuts.test', { role: 'barber', branchId: 'Tahlia Branch' });
  customerA = await createAuthUser('cust.a@luxecuts.test');
  customerB = await createAuthUser('cust.b@luxecuts.test');
  legacyUser = await createAuthUser('legacy@luxecuts.test');
  disabledBarber = await createAuthUser('disabled.barber@luxecuts.test', { role: 'barber', branchId: 'Olaya Main' });
  staleClaimUser = await createAuthUser('stale@luxecuts.test'); // No custom claims!

  await fsAdminSet(`users/${customerA.uid}`, {
    uid: customerA.uid, name: 'Customer A', phone: '0501111111', email: customerA.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${customerB.uid}`, {
    uid: customerB.uid, name: 'Customer B', phone: '0502222222', email: customerB.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${legacyUser.uid}`, {
    uid: legacyUser.uid, name: 'Legacy User', phone: '0503333333', email: legacyUser.email, role: 'user', avatar: '',
  });
  await fsAdminSet(`users/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, name: 'Barber Olaya', phone: '0504444444', email: barberOlaya.email, role: 'barber', branchId: 'Olaya Main',
  });
  await fsAdminSet(`users/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, name: 'Barber Tahlia', phone: '0505555555', email: barberTahlia.email, role: 'barber', branchId: 'Tahlia Branch', disabled: false,
  });
  await fsAdminSet(`users/${disabledBarber.uid}`, {
    uid: disabledBarber.uid, name: 'Disabled Barber', phone: '0506666666', email: disabledBarber.email, role: 'barber', branchId: 'Olaya Main', disabled: true,
  });
  await fsAdminSet(`users/${staleClaimUser.uid}`, {
    uid: staleClaimUser.uid, name: 'Stale Claim', phone: '0507777777', email: staleClaimUser.email, role: 'barber', branchId: 'Olaya Main',
  });

  await fsAdminSet(`publicBarbers/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, displayName: 'Barber Olaya', avatar: '', branchId: 'Olaya Main', branchName: 'Olaya Main', isVisible: true, updatedAt: 1700000000000,
  });
  await fsAdminSet(`publicBarbers/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, displayName: 'Barber Tahlia', avatar: '', branchId: 'Tahlia Branch', branchName: 'Tahlia Branch', isVisible: true, updatedAt: 1700000000000,
  });

  // Bookings (new + legacy without barberUid)
  await fsAdminSet('bookings/booking_custA_olaya', {
    id: 'booking_custA_olaya', userId: customerA.uid, userName: 'Customer A',
    barberId: 'Barber Olaya', barberUid: barberOlaya.uid, barberName: 'Barber Olaya',
    branchName: 'Olaya Main', branchId: 'Olaya Main', service: 'Royal Cut',
    date: '2026-12-10', time: '10:00 AM', status: 'Pending', amount: 150, createdAt: 1700000000000,
  });
  await fsAdminSet('bookings/booking_legacy_olaya', {
    id: 'booking_legacy_olaya', userId: legacyUser.uid, userName: 'Legacy User',
    barberId: 'Barber Olaya', branchName: 'Olaya Main', service: 'Royal Cut',
    date: '2026-12-10', time: '11:00 AM', status: 'Pending', amount: 150, createdAt: 1700000000000,
  });
  await fsAdminSet('bookings/booking_custB_tahlia', {
    id: 'booking_custB_tahlia', userId: customerB.uid, userName: 'Customer B',
    barberId: 'Barber Tahlia', barberUid: barberTahlia.uid, barberName: 'Barber Tahlia',
    branchName: 'Tahlia Branch', branchId: 'Tahlia Branch', service: 'Beard Trim',
    date: '2026-12-11', time: '11:00 AM', status: 'Pending', amount: 80, createdAt: 1700000000001,
  });

  await fsAdminSet('financialRecords/fin_olaya_1', {
    id: 'fin_olaya_1', type: 'expense', category: 'rent', amount: 5000,
    date: '2026-12-01', description: 'Olaya Rent', branchId: 'Olaya Main', createdAt: 1700000000000,
  });
  await fsAdminSet('financialRecords/fin_tahlia_1', {
    id: 'fin_tahlia_1', type: 'expense', category: 'rent', amount: 6000,
    date: '2026-12-01', description: 'Tahlia Rent', branchId: 'Tahlia Branch', createdAt: 1700000000000,
  });

  await fsAdminSet(`salaries/${barberOlaya.uid}__Olaya Main`, {
    barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Barber Olaya', monthlyAmount: 4500, branchId: 'Olaya Main',
  });
  await fsAdminSet(`salaries/${barberTahlia.uid}__Tahlia Branch`, {
    barberId: barberTahlia.uid, barberUid: barberTahlia.uid, barberName: 'Barber Tahlia', monthlyAmount: 4000, branchId: 'Tahlia Branch',
  });

  await fsAdminSet('customerNotes/note_olaya_1', {
    id: 'note_olaya_1', barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Barber Olaya',
    branchId: 'Olaya Main', userId: customerA.uid, userName: 'Customer A', note: 'Prefers low fade', createdAt: 1700000000000,
  });
  await fsAdminSet('customerNotes/note_tahlia_1', {
    id: 'note_tahlia_1', barberId: barberTahlia.uid, barberUid: barberTahlia.uid, barberName: 'Barber Tahlia',
    branchId: 'Tahlia Branch', userId: customerB.uid, userName: 'Customer B', note: 'Sensitive skin', createdAt: 1700000000000,
  });

  await fsAdminSet(`barberAvailability/${barberTahlia.uid}`, {
    barberId: barberTahlia.uid, barberUid: barberTahlia.uid, branchId: 'Tahlia Branch', status: 'available', updatedAt: 1700000000000,
  });
  await fsAdminSet(`workingHours/${barberTahlia.uid}`, {
    barberId: barberTahlia.uid, barberUid: barberTahlia.uid, branchId: 'Tahlia Branch', days: {}, updatedAt: 1700000000000,
  });
  await fsAdminSet('barberServices/bsvc_tahlia_1', {
    id: 'bsvc_tahlia_1', barberId: barberTahlia.uid, barberUid: barberTahlia.uid, branchId: 'Tahlia Branch',
    nameAr: 'قص', nameEn: 'Cut', price: 100, duration: 30, isActive: true, createdAt: 1700000000000,
  });
  await fsAdminSet('barberReports/rep_tahlia_1', {
    barberId: barberTahlia.uid, barberUid: barberTahlia.uid, branchId: 'Tahlia Branch', period: 'day', date: '2026-12-01',
    totalBookings: 1, completedBookings: 1, cancelledBookings: 0, totalRevenue: 100, averageRating: 5,
  });
  await fsAdminSet('coupons/coup_tahlia_1', {
    id: 'coup_tahlia_1', code: 'TAHLIA10', discountType: 'percentage', discountValue: 10,
    validFrom: '2026-01-01', validTo: '2027-01-01', usedCount: 0, branchId: 'Tahlia Branch', isActive: true, createdAt: 1700000000000,
  });
});

test('1. Scoped Firestore queries succeed while un-filtered collection scans fail for non-owners', async () => {
  const cA = await getClient(customerA.email);
  const bOlaya = await getClient(barberOlaya.email);
  const mOlaya = await getClient(managerOlaya.email);
  const own = await getClient(ownerUser.email);

  try {
    // Customer scoped booking query succeeds; full scan fails
    const cBookings = await getDocs(query(collection(cA.db, 'bookings'), where('userId', '==', customerA.uid)));
    assert.equal(cBookings.size, 1);
    await assertPermDenied(() => getDocs(collection(cA.db, 'bookings')));

    // Customer barber discovery reads publicBarbers (not private users)
    const barbersSnap = await getDocs(query(collection(cA.db, 'publicBarbers'), where('isVisible', '==', true)));
    assert.ok(barbersSnap.size >= 2);
    await assertPermDenied(() => getDocs(query(collection(cA.db, 'users'), where('role', '==', 'barber'))));

    // Barber scoped queries succeed (own assigned bookings only — peer barbers' bookings/PII protected); full scans fail
    const bBookings = await getDocs(
      query(collection(bOlaya.db, 'bookings'), where('branchName', '==', 'Olaya Main'), where('barberUid', '==', barberOlaya.uid))
    );
    assert.ok(bBookings.size >= 1);
    await assertPermDenied(() => getDocs(collection(bOlaya.db, 'bookings')));

    const bNotes = await getDocs(query(collection(bOlaya.db, 'customerNotes'), where('barberUid', '==', barberOlaya.uid)));
    assert.equal(bNotes.size, 1);
    await assertPermDenied(() => getDocs(collection(bOlaya.db, 'customerNotes')));

    const bSalaries = await getDocs(
      query(collection(bOlaya.db, 'salaries'), where('branchId', '==', 'Olaya Main'), where('barberUid', '==', barberOlaya.uid))
    );
    assert.equal(bSalaries.size, 1);
    await assertPermDenied(() => getDocs(collection(bOlaya.db, 'salaries')));

    // Branch manager scoped queries succeed; cross-branch & full scans fail
    const mFin = await getDocs(query(collection(mOlaya.db, 'financialRecords'), where('branchId', '==', 'Olaya Main')));
    assert.equal(mFin.size, 1);
    await assertPermDenied(() => getDocs(query(collection(mOlaya.db, 'financialRecords'), where('branchId', '==', 'Tahlia Branch'))));
    await assertPermDenied(() => getDocs(collection(mOlaya.db, 'financialRecords')));

    const mSal = await getDocs(query(collection(mOlaya.db, 'salaries'), where('branchId', '==', 'Olaya Main')));
    assert.equal(mSal.size, 1);
    await assertPermDenied(() => getDocs(query(collection(mOlaya.db, 'salaries'), where('branchId', '==', 'Tahlia Branch'))));

    // Owner full queries succeed
    const oFin = await getDocs(collection(own.db, 'financialRecords'));
    assert.ok(oFin.size >= 2);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(bOlaya.app), deleteApp(mOlaya.app), deleteApp(own.app)]);
  }
});

test('2. Branch manager cross-branch reads and writes are all denied', async () => {
  const mOlaya = await getClient(managerOlaya.email);
  try {
    // Cross-branch reads denied
    await assertPermDenied(() => getDoc(doc(mOlaya.db, 'bookings', 'booking_custB_tahlia')));
    await assertPermDenied(() => getDoc(doc(mOlaya.db, 'financialRecords', 'fin_tahlia_1')));
    await assertPermDenied(() => getDoc(doc(mOlaya.db, 'salaries', `${barberTahlia.uid}__Tahlia Branch`)));
    await assertPermDenied(() => getDoc(doc(mOlaya.db, 'barberReports', 'rep_tahlia_1')));

    // Cross-branch writes denied (including barberAvailability, workingHours, barberServices, branchSettings, coupons)
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'barberAvailability', barberTahlia.uid), { status: 'unavailable' })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'workingHours', barberTahlia.uid), { updatedAt: Date.now() })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'barberServices', 'bsvc_tahlia_1'), { price: 999 })
    );
    await assertPermDenied(() =>
      setDoc(doc(mOlaya.db, 'branchSettings', 'Tahlia Branch'), { branchId: 'Tahlia Branch', name: 'Hacked' })
    );
    await assertPermDenied(() =>
      updateDoc(doc(mOlaya.db, 'coupons', 'coup_tahlia_1'), { isActive: false })
    );

    // Own-branch writes succeed
    await setDoc(doc(mOlaya.db, 'branchSettings', 'Olaya Main'), {
      branchId: 'Olaya Main', name: 'Olaya Main', location: 'Riyadh', phone: '0500000000',
      images: [], bookingRules: { advanceBookingDays: 30, cancellationHours: 24, rescheduleLimit: 1, minBookingGap: 30 },
      operatingHours: {}, updatedAt: Date.now(),
    });
  } finally {
    await deleteApp(mOlaya.app);
  }
});

test('3. Barber UID vs display name & customer private data protection', async () => {
  const bOlaya = await getClient(barberOlaya.email);
  try {
    // Barber can write own availability, workingHours, notes, services using UID
    await setDoc(doc(bOlaya.db, 'barberAvailability', barberOlaya.uid), {
      barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Barber Olaya',
      branchId: 'Olaya Main', status: 'available', updatedAt: Date.now(),
    });
    await setDoc(doc(bOlaya.db, 'customerNotes', 'note_new_olaya'), {
      id: 'note_new_olaya', barberId: barberOlaya.uid, barberUid: barberOlaya.uid,
      branchId: 'Olaya Main', userId: customerA.uid, userName: 'Customer A', note: 'VIP', createdAt: Date.now(),
    });

    // Barber cannot impersonate another barber UID
    await assertPermDenied(() =>
      setDoc(doc(bOlaya.db, 'customerNotes', 'note_fake'), {
        id: 'note_fake', barberId: barberTahlia.uid, barberUid: barberTahlia.uid,
        branchId: 'Tahlia Branch', userId: customerB.uid, userName: 'Customer B', note: 'Spoof', createdAt: Date.now(),
      })
    );

    // Barber cannot read customer private profiles or other barbers' notes
    await assertPermDenied(() => getDoc(doc(bOlaya.db, 'users', customerA.uid)));
    await assertPermDenied(() => getDoc(doc(bOlaya.db, 'customerNotes', 'note_tahlia_1')));
  } finally {
    await deleteApp(bOlaya.app);
  }
});

test('4. Disabled user access is blocked at Firestore Rules level', async () => {
  const dis = await getClient(disabledBarber.email);
  try {
    await assertPermDenied(() => getDocs(query(collection(dis.db, 'bookings'), where('branchName', '==', 'Olaya Main'))));
    await assertPermDenied(() => getDocs(collection(dis.db, 'coupons')));
    await assertPermDenied(() => updateDoc(doc(dis.db, 'users', disabledBarber.uid), { name: 'Re-enabled?' }));
  } finally {
    await deleteApp(dis.app);
  }
});

test('5. Missing or stale Custom Claims cannot grant staff access even if Firestore role says barber', async () => {
  const stale = await getClient(staleClaimUser.email);
  try {
    await assertPermDenied(() => getDocs(query(collection(stale.db, 'bookings'), where('branchName', '==', 'Olaya Main'))));
    await assertPermDenied(() => getDocs(query(collection(stale.db, 'customerNotes'), where('barberUid', '==', staleClaimUser.uid))));
    await assertPermDenied(() => getDocs(query(collection(stale.db, 'financialRecords'), where('branchId', '==', 'Olaya Main'))));
  } finally {
    await deleteApp(stale.app);
  }
});

test('6. Unauthorized role promotion is denied for customers and branch managers', async () => {
  const cA = await getClient(customerA.email);
  const mOlaya = await getClient(managerOlaya.email);
  const newCust = await createAuthUser('selfpromo@luxecuts.test');
  const newClient = await getClient(newCust.email);

  try {
    await assertPermDenied(() =>
      setDoc(doc(newClient.db, 'users', newCust.uid), {
        uid: newCust.uid, name: 'Promo', phone: '0509999999', email: newCust.email, role: 'owner', avatar: '',
      })
    );
    await assertPermDenied(() => updateDoc(doc(cA.db, 'users', customerA.uid), { role: 'owner' }));
    await assertPermDenied(() => updateDoc(doc(mOlaya.db, 'users', barberOlaya.uid), { role: 'owner' }));
    await assertPermDenied(() => updateDoc(doc(mOlaya.db, 'users', barberOlaya.uid), { branchId: 'Tahlia Branch' }));
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(mOlaya.app), deleteApp(newClient.app)]);
  }
});

test('7. Legacy user and legacy booking compatibility', async () => {
  const leg = await getClient(legacyUser.email);
  const bOlaya = await getClient(barberOlaya.email);
  try {
    const legUserDoc = await getDoc(doc(leg.db, 'users', legacyUser.uid));
    assert.equal(legUserDoc.exists(), true);
    assert.equal(legUserDoc.data().role, 'user');

    const legBookings = await getDocs(query(collection(leg.db, 'bookings'), where('userId', '==', legacyUser.uid)));
    assert.equal(legBookings.size, 1);

    // Barber in Olaya Main can read legacy booking without barberUid
    const olayaBooking = await getDoc(doc(bOlaya.db, 'bookings', 'booking_legacy_olaya'));
    assert.equal(olayaBooking.exists(), true);
  } finally {
    await Promise.all([deleteApp(leg.app), deleteApp(bOlaya.app)]);
  }
});

test('8. Storage rules: ownership, size boundaries, content-types, and legacy receipts protection', async () => {
  const cA = await getClient(customerA.email);
  const cB = await getClient(customerB.email);
  const own = await getClient(ownerUser.email);

  const smallPng = new Uint8Array([137, 80, 78, 71]);
  const over5Mb = new Uint8Array(5 * 1024 * 1024 + 10);
  const over10Mb = new Uint8Array(10 * 1024 * 1024 + 10);

  try {
    // Own avatar & receipt succeed
    await uploadBytes(ref(cA.storage, `avatars/${customerA.uid}/ok.png`), smallPng, { contentType: 'image/png' });
    await uploadBytes(ref(cA.storage, `receipts/${customerA.uid}/ok.pdf`), smallPng, { contentType: 'application/pdf' });

    // Other user's avatar & receipt rejected
    await assertPermDenied(() =>
      uploadBytes(ref(cB.storage, `avatars/${customerA.uid}/hack.png`), smallPng, { contentType: 'image/png' })
    );
    await assertPermDenied(() => getBytes(ref(cB.storage, `receipts/${customerA.uid}/ok.pdf`)));

    // Size boundaries & content-type checks
    await assertPermDenied(() =>
      uploadBytes(ref(cA.storage, `avatars/${customerA.uid}/big.png`), over5Mb, { contentType: 'image/png' })
    );
    await assertPermDenied(() =>
      uploadBytes(ref(cA.storage, `receipts/${customerA.uid}/big.png`), over10Mb, { contentType: 'image/png' })
    );
    await assertPermDenied(() =>
      uploadBytes(ref(cA.storage, `avatars/${customerA.uid}/bad.txt`), smallPng, { contentType: 'text/plain' })
    );

    // Legacy receipts path: creation, overwrite, and deletion by clients are all rejected
    await assertPermDenied(() =>
      uploadBytes(ref(cA.storage, 'receipts/legacy_new.png'), smallPng, { contentType: 'image/png' })
    );
    await assertPermDenied(() => deleteObject(ref(cA.storage, 'receipts/legacy_new.png')));

    // Owner can read Customer A's receipt
    const downloaded = await getBytes(ref(own.storage, `receipts/${customerA.uid}/ok.pdf`));
    assert.ok(downloaded.byteLength > 0);
  } finally {
    await Promise.all([deleteApp(cA.app), deleteApp(cB.app), deleteApp(own.app)]);
  }
});
