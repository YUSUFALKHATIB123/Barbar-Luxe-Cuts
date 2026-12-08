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
  query,
  where,
} from 'firebase/firestore';
import {
  BRANCH_OPTIONS,
  isValidBranchId,
  resolveSelectedBarberForBooking,
  buildValidatedBookingPayload,
  resolveBarberBranch,
  resolveManagerBranch,
} from '../src/utils/branchIdentity.ts';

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
    const upd = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ localId: data.localId, customAttributes: JSON.stringify(claims) }),
    });
    assert.equal(upd.status, 200);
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
    `p21_${email}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { app, auth, db };
}

test('1. Selecting All branches preserves the barber real branch across Olaya, Tahlia, and Nakheel', () => {
  const barbers = [
    { id: '1', uid: 'uid_olaya', name: 'Marcus V.', branchName: 'Olaya Main' },
    { id: '2', uid: 'uid_tahlia', name: 'Daniel B.', branchName: 'Tahlia Branch' },
    { id: '3', uid: 'uid_nakheel', name: 'Laith M.', branchName: 'Nakheel Mall' },
  ];

  for (const b of barbers) {
    // Even if UI filter is 'all', resolveSelectedBarberForBooking preserves b.branchName
    const selected = resolveSelectedBarberForBooking(b);
    assert.equal(selected.branchName, b.branchName);
    assert.equal(selected.branchId, b.branchName);
    assert.notEqual(selected.branchName, 'all');
  }
});

test('2. Booking payload validation never allows branchName="all" or empty branch', () => {
  assert.equal(isValidBranchId('all'), false);
  assert.equal(isValidBranchId('ALL'), false);
  assert.equal(isValidBranchId(''), false);
  assert.equal(isValidBranchId('Olaya Main'), true);

  assert.throws(
    () =>
      buildValidatedBookingPayload({
        userId: 'cust_1',
        userName: 'Customer',
        barber: { uid: 'barber_1', name: 'Daniel B.', branchName: 'all' },
        service: 'Royal Cut',
        date: '2026-12-20',
        time: '10:00 AM',
        amount: 150,
      }),
    /INVALID_BRANCH/
  );

  assert.throws(
    () =>
      buildValidatedBookingPayload({
        userId: 'cust_1',
        userName: 'Customer',
        barber: { uid: 'barber_1', name: 'Daniel B.', branchName: '' },
        service: 'Royal Cut',
        date: '2026-12-20',
        time: '10:00 AM',
        amount: 150,
      }),
    /INVALID_BRANCH/
  );
});

test('3 & 4. Barbers assigned to Tahlia Branch and Nakheel Mall resolve and query their exact branches (never Olaya Main)', async () => {
  assert.equal(resolveBarberBranch({ branchId: 'Tahlia Branch' }), 'Tahlia Branch');
  assert.equal(resolveBarberBranch({ branchId: 'Nakheel Mall' }), 'Nakheel Mall');
  assert.equal(resolveBarberBranch({ branchId: undefined }), null);
  assert.equal(resolveBarberBranch({ branchId: 'all' }), null);

  const barberTahlia = await createAuthUser('p21.barber.tahlia@test.local', {
    role: 'barber',
    branchId: 'Tahlia Branch',
  });
  const barberNakheel = await createAuthUser('p21.barber.nakheel@test.local', {
    role: 'barber',
    branchId: 'Nakheel Mall',
  });
  const cust = await createAuthUser('p21.cust@test.local');

  await fsAdminSet(`users/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, name: 'Daniel B.', phone: '0501111111', email: barberTahlia.email,
    role: 'barber', branchId: 'Tahlia Branch',
  });
  await fsAdminSet(`users/${barberNakheel.uid}`, {
    uid: barberNakheel.uid, name: 'Laith M.', phone: '0502222222', email: barberNakheel.email,
    role: 'barber', branchId: 'Nakheel Mall',
  });
  await fsAdminSet(`users/${cust.uid}`, {
    uid: cust.uid, name: 'Test Customer', phone: '0503333333', email: cust.email, role: 'customer', avatar: '',
  });

  // 7. Create validated bookings with barberUid, barberName, branchId, branchName
  const tahliaPayload = buildValidatedBookingPayload({
    id: 'p21_b_tahlia',
    userId: cust.uid,
    userName: 'Test Customer',
    barber: { uid: barberTahlia.uid, name: 'Daniel B.', branchName: 'Tahlia Branch' },
    service: 'Royal Cut',
    date: '2026-12-21',
    time: '10:00 AM',
    amount: 150,
  });
  const nakheelPayload = buildValidatedBookingPayload({
    id: 'p21_b_nakheel',
    userId: cust.uid,
    userName: 'Test Customer',
    barber: { uid: barberNakheel.uid, name: 'Laith M.', branchName: 'Nakheel Mall' },
    service: 'Beard Trim',
    date: '2026-12-21',
    time: '11:00 AM',
    amount: 80,
  });

  assert.equal(tahliaPayload.barberUid, barberTahlia.uid);
  assert.equal(tahliaPayload.barberName, 'Daniel B.');
  assert.equal(tahliaPayload.branchId, 'Tahlia Branch');
  assert.equal(tahliaPayload.branchName, 'Tahlia Branch');

  const cClient = await getClient(cust.email);
  const tClient = await getClient(barberTahlia.email);
  const nClient = await getClient(barberNakheel.email);

  try {
    await fsAdminSet(`bookings/${tahliaPayload.id}`, tahliaPayload);
    await fsAdminSet(`bookings/${nakheelPayload.id}`, nakheelPayload);

    // Tahlia barber queries Tahlia Branch -> succeeds; Olaya Main -> denied
    const tBranch = resolveBarberBranch({ branchId: 'Tahlia Branch' });
    const tSnap = await getDocs(
      query(collection(tClient.db, 'bookings'), where('branchName', '==', tBranch), where('barberUid', '==', barberTahlia.uid))
    );
    const tDoc = tSnap.docs.find((d) => d.id === tahliaPayload.id);
    assert.ok(tDoc, 'Expected Tahlia booking in Tahlia Branch query');
    assert.equal(tDoc.data().barberUid, barberTahlia.uid);
    await assert.rejects(
      () => getDocs(query(collection(tClient.db, 'bookings'), where('branchName', '==', 'Olaya Main'))),
      (err) => err?.code === 'permission-denied'
    );

    // Nakheel barber queries Nakheel Mall -> succeeds; Olaya Main -> denied
    const nBranch = resolveBarberBranch({ branchId: 'Nakheel Mall' });
    const nSnap = await getDocs(
      query(collection(nClient.db, 'bookings'), where('branchName', '==', nBranch), where('barberUid', '==', barberNakheel.uid))
    );
    const nDoc = nSnap.docs.find((d) => d.id === nakheelPayload.id);
    assert.ok(nDoc, 'Expected Nakheel booking in Nakheel Mall query');
    assert.equal(nDoc.data().barberUid, barberNakheel.uid);
    await assert.rejects(
      () => getDocs(query(collection(nClient.db, 'bookings'), where('branchName', '==', 'Olaya Main'))),
      (err) => err?.code === 'permission-denied'
    );
  } finally {
    await Promise.all([deleteApp(cClient.app), deleteApp(tClient.app), deleteApp(nClient.app)]);
  }
});

test('5 & 6. Branch manager cannot switch to another branch; Owner can switch between all branches', async () => {
  // Pure resolver checks
  assert.equal(
    resolveManagerBranch({ role: 'branch_manager', branchId: 'Olaya Main' }, 'Tahlia Branch'),
    'Olaya Main'
  );
  assert.equal(resolveManagerBranch({ role: 'branch_manager', branchId: undefined }, 'Olaya Main'), null);
  for (const b of BRANCH_OPTIONS) {
    assert.equal(resolveManagerBranch({ role: 'owner', branchId: undefined }, b), b);
  }

  // Emulator authorization checks
  const mgr = await createAuthUser('p21.mgr.olaya@test.local', { role: 'branch_manager', branchId: 'Olaya Main' });
  const owner = await createAuthUser('p21.owner@test.local', { role: 'owner', branchId: null });

  const mClient = await getClient(mgr.email);
  const oClient = await getClient(owner.email);

  try {
    // Manager locked to Olaya Main; switching to Tahlia or Nakheel denied by Firestore Rules
    await assert.rejects(
      () => getDocs(query(collection(mClient.db, 'bookings'), where('branchName', '==', 'Tahlia Branch'))),
      (err) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => getDocs(query(collection(mClient.db, 'bookings'), where('branchName', '==', 'Nakheel Mall'))),
      (err) => err?.code === 'permission-denied'
    );

    // Owner can query Olaya Main, Tahlia Branch, and Nakheel Mall
    for (const branch of BRANCH_OPTIONS) {
      const resolved = resolveManagerBranch({ role: 'owner' }, branch);
      assert.equal(resolved, branch);
      const snap = await getDocs(query(collection(oClient.db, 'bookings'), where('branchName', '==', resolved)));
      assert.ok(snap.size >= 0);
    }
    const storedTahlia = await getDoc(doc(oClient.db, 'bookings', 'p21_b_tahlia'));
    assert.equal(storedTahlia.data().branchId, 'Tahlia Branch');
    assert.equal(storedTahlia.data().branchName, 'Tahlia Branch');
    assert.ok(storedTahlia.data().barberUid);
  } finally {
    await Promise.all([deleteApp(mClient.app), deleteApp(oClient.app)]);
  }
});
