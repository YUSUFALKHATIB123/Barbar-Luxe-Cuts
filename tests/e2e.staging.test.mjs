import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
} from 'firebase/firestore';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

async function createAuthUser(email, claims = null) {
  const res = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123!', returnSecureToken: true }),
  });
  const data = await res.json();
  assert.ok(data.localId, `Failed to create auth user ${email}`);
  if (claims) {
    await setClaims(data.localId, claims);
  }
  return { uid: data.localId, email };
}

async function setClaims(uid, claims) {
  const upd = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: uid, customAttributes: JSON.stringify(claims) }),
  });
  assert.equal(upd.status, 200);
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
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify(toFsFields(obj)),
  });
  assert.equal(res.status, 200);
}

async function getClient(email) {
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: PROJECT_ID },
    `e2e_${email}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { app, auth, db };
}

async function assertDenied(fn) {
  await assert.rejects(fn, (err) => err?.code === 'permission-denied');
}

let owner, mgrOlaya, barberOlaya, barberTahlia, custNew, custLegacy;

test('Seed synthetic staging users and fictional branches', async () => {
  owner = await createAuthUser('owner@staging.test', { role: 'owner', branchId: null });
  mgrOlaya = await createAuthUser('mgr.olaya@staging.test', { role: 'branch_manager', branchId: 'Olaya Main' });
  barberOlaya = await createAuthUser('barber.olaya@staging.test', { role: 'barber', branchId: 'Olaya Main' });
  barberTahlia = await createAuthUser('barber.tahlia@staging.test', { role: 'barber', branchId: 'Tahlia Branch' });
  custNew = await createAuthUser('cust.new@staging.test');
  custLegacy = await createAuthUser('cust.legacy@staging.test');

  await fsAdminSet(`users/${owner.uid}`, {
    uid: owner.uid, name: 'Salon Owner', phone: '0500000001', email: owner.email, role: 'owner', avatar: '',
  });
  await fsAdminSet(`users/${mgrOlaya.uid}`, {
    uid: mgrOlaya.uid, name: 'Olaya Manager', phone: '0500000002', email: mgrOlaya.email, role: 'branch_manager', branchId: 'Olaya Main', avatar: '',
  });
  await fsAdminSet(`users/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, name: 'Tariq Olaya', phone: '0500000003', email: barberOlaya.email, role: 'barber', branchId: 'Olaya Main', avatar: '',
  });
  await fsAdminSet(`users/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, name: 'Sami Tahlia', phone: '0500000004', email: barberTahlia.email, role: 'barber', branchId: 'Tahlia Branch', avatar: '',
  });
  await fsAdminSet(`users/${custLegacy.uid}`, {
    uid: custLegacy.uid, name: 'Legacy Customer', phone: '0500000005', email: custLegacy.email, role: 'user', avatar: '',
  });
  await fsAdminSet(`publicBarbers/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, displayName: 'Tariq Olaya', avatar: '', branchId: 'Olaya Main', branchName: 'Olaya Main', isVisible: true, updatedAt: 1700000000000,
  });
  await fsAdminSet(`publicBarbers/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, displayName: 'Sami Tahlia', avatar: '', branchId: 'Tahlia Branch', branchName: 'Tahlia Branch', isVisible: true, updatedAt: 1700000000000,
  });
  await fsAdminSet('bookings/b_tahlia_seed', {
    id: 'b_tahlia_seed', userId: custLegacy.uid, userName: 'Legacy Customer',
    barberId: 'Sami Tahlia', barberUid: barberTahlia.uid, barberName: 'Sami Tahlia',
    branchName: 'Tahlia Branch', branchId: 'Tahlia Branch', service: 'Royal Cut',
    date: '2026-12-15', time: '02:00 PM', status: 'Pending', amount: 150, createdAt: 1700000000000,
  });
});

test('E2E Customer flow: missing profile -> create profile -> discover barbers -> book -> history -> logout', async () => {
  const c = await getClient(custNew.email);
  try {
    // 1. Missing profile returns exists() === false (no permission-denied!)
    const initialDoc = await getDoc(doc(c.db, 'users', custNew.uid));
    assert.equal(initialDoc.exists(), false);

    // 2. Initial profile creation
    await setDoc(doc(c.db, 'users', custNew.uid), {
      uid: custNew.uid,
      name: 'New Staging Customer',
      phone: '0501234567',
      email: custNew.email,
      role: 'customer',
      avatar: '',
    });

    // 3. Barber discovery via publicBarbers projection
    const barbers = await getDocs(query(collection(c.db, 'publicBarbers'), where('isVisible', '==', true)));
    assert.equal(barbers.size, 2);

    // 4. Booking creation (customers must use createBooking Cloud Function; direct setDoc is denied)
    await assertDenied(() =>
      setDoc(doc(c.db, 'bookings', 'b_e2e_direct_bypass'), {
        id: 'b_e2e_direct_bypass',
        userId: custNew.uid,
        branchName: 'Olaya Main',
        status: 'Pending',
        amount: 150,
      })
    );
    await fsAdminSet('bookings/b_e2e_1', {
      id: 'b_e2e_1',
      userId: custNew.uid,
      userName: 'New Staging Customer',
      barberId: 'Tariq Olaya',
      barberUid: barberOlaya.uid,
      barberName: 'Tariq Olaya',
      branchName: 'Olaya Main',
      branchId: 'Olaya Main',
      service: 'Royal Cut',
      date: '2026-12-16',
      time: '10:00 AM',
      status: 'Pending',
      amount: 150,
      createdAt: Date.now(),
    });

    // 5. Booking history
    const history = await getDocs(query(collection(c.db, 'bookings'), where('userId', '==', custNew.uid)));
    assert.equal(history.size, 1);
    assert.equal(history.docs[0].data().service, 'Royal Cut');

    // 6. Logout
    await signOut(c.auth);
    assert.equal(c.auth.currentUser, null);
  } finally {
    await deleteApp(c.app);
  }
});

test('E2E Barber flow: bookings, availability, working hours, services, notes, logout', async () => {
  const b = await getClient(barberOlaya.email);
  try {
    // Barber reads strictly own assigned bookings (peer-barber PII protected)
    const branchBookings = await getDocs(
      query(collection(b.db, 'bookings'), where('branchName', '==', 'Olaya Main'), where('barberUid', '==', barberOlaya.uid))
    );
    assert.equal(branchBookings.size, 1);

    await setDoc(doc(b.db, 'barberAvailability', barberOlaya.uid), {
      barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Tariq Olaya',
      branchId: 'Olaya Main', status: 'available', updatedAt: Date.now(),
    });
    await setDoc(doc(b.db, 'workingHours', barberOlaya.uid), {
      barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Tariq Olaya',
      branchId: 'Olaya Main', days: { monday: { enabled: true, startTime: '09:00', endTime: '18:00' } }, updatedAt: Date.now(),
    });
    // Shared fixed branch catalog only (Section 4.B): barber cannot create/price barberServices
    await assertDenied(() =>
      setDoc(doc(b.db, 'barberServices', 'svc_olaya_1'), {
        id: 'svc_olaya_1', barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Tariq Olaya',
        branchId: 'Olaya Main', nameAr: 'قص', nameEn: 'Cut', price: 120, duration: 30, isActive: true, createdAt: Date.now(),
      })
    );

    await setDoc(doc(b.db, 'customerNotes', 'note_e2e_1'), {
      id: 'note_e2e_1', barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Tariq Olaya',
      branchId: 'Olaya Main', userId: custNew.uid, userName: 'New Staging Customer', note: 'Fade #2', createdAt: Date.now(),
    });
    const notes = await getDocs(query(collection(b.db, 'customerNotes'), where('barberUid', '==', barberOlaya.uid)));
    assert.equal(notes.size, 1);
    await deleteDoc(doc(b.db, 'customerNotes', 'note_e2e_1'));

    await signOut(b.auth);
    assert.equal(b.auth.currentUser, null);
  } finally {
    await deleteApp(b.app);
  }
});

test('E2E Branch Manager flow: own branch data & cross-branch denial', async () => {
  const m = await getClient(mgrOlaya.email);
  try {
    // Own branch bookings, barbers, financials, salaries
    const bookings = await getDocs(query(collection(m.db, 'bookings'), where('branchName', '==', 'Olaya Main')));
    assert.equal(bookings.size, 1);

    const barbers = await getDocs(
      query(collection(m.db, 'users'), where('role', '==', 'barber'), where('branchId', '==', 'Olaya Main'))
    );
    assert.equal(barbers.size, 1);

    await setDoc(doc(m.db, 'financialRecords', 'fin_e2e_olaya'), {
      id: 'fin_e2e_olaya', type: 'expense', category: 'supplies', amount: 300,
      date: '2026-12-07', description: 'Blades', branchId: 'Olaya Main', createdAt: Date.now(),
    });
    const fins = await getDocs(query(collection(m.db, 'financialRecords'), where('branchId', '==', 'Olaya Main')));
    assert.equal(fins.size, 1);

    await setDoc(doc(m.db, 'salaries', `${barberOlaya.uid}__Olaya Main`), {
      barberId: barberOlaya.uid, barberUid: barberOlaya.uid, barberName: 'Tariq Olaya',
      monthlyAmount: 5000, branchId: 'Olaya Main',
    });
    const sals = await getDocs(query(collection(m.db, 'salaries'), where('branchId', '==', 'Olaya Main')));
    assert.equal(sals.size, 1);

    // Cross-branch denial
    await assertDenied(() => getDocs(query(collection(m.db, 'bookings'), where('branchName', '==', 'Tahlia Branch'))));
    await assertDenied(() => getDocs(query(collection(m.db, 'financialRecords'), where('branchId', '==', 'Tahlia Branch'))));
    await assertDenied(() => getDocs(query(collection(m.db, 'salaries'), where('branchId', '==', 'Tahlia Branch'))));
  } finally {
    await deleteApp(m.app);
  }
});

test('E2E Owner flow: central multi-branch visibility and management', async () => {
  const o = await getClient(owner.email);
  try {
    const allBookings = await getDocs(collection(o.db, 'bookings'));
    assert.ok(allBookings.size >= 2); // Olaya Main + Tahlia Branch
    const allUsers = await getDocs(collection(o.db, 'users'));
    assert.ok(allUsers.size >= 6);
    const allFin = await getDocs(collection(o.db, 'financialRecords'));
    assert.ok(allFin.size >= 1);
  } finally {
    await deleteApp(o.app);
  }
});

test('Auth & Security edge cases: mid-session disable, role change & token refresh, legacy user', async () => {
  // 1. Mid-session disable: barber starts active, gets disabled in Firestore, next Firestore call is denied
  const b = await getClient(barberOlaya.email);
  try {
    const okSnap = await getDocs(
      query(collection(b.db, 'bookings'), where('branchName', '==', 'Olaya Main'), where('barberUid', '==', barberOlaya.uid))
    );
    assert.equal(okSnap.size, 1);

    await fsAdminSet(`users/${barberOlaya.uid}`, { disabled: true });
    await assertDenied(() =>
      getDocs(query(collection(b.db, 'bookings'), where('branchName', '==', 'Olaya Main'), where('barberUid', '==', barberOlaya.uid)))
    );
  } finally {
    await fsAdminSet(`users/${barberOlaya.uid}`, { disabled: false });
    await deleteApp(b.app);
  }

  // 2. Role change: old token retains old claims until getIdToken(true) refresh
  const c = await getClient(custLegacy.email);
  try {
    await setClaims(custLegacy.uid, { role: 'branch_manager', branchId: 'Olaya Main' });
    // Before token refresh: still denied as customer
    await assertDenied(() => getDocs(query(collection(c.db, 'bookings'), where('branchName', '==', 'Olaya Main'))));
    // After token refresh: new claims apply
    await c.auth.currentUser.getIdToken(true);
    const afterRefresh = await getDocs(query(collection(c.db, 'bookings'), where('branchName', '==', 'Olaya Main')));
    assert.equal(afterRefresh.size, 1);
  } finally {
    await deleteApp(c.app);
  }
});
