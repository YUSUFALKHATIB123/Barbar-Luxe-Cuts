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
  query,
  where,
} from 'firebase/firestore';
import {
  mapBranchSettingsToPublicBranch,
  mapPublicBarberDocToPublicBarber,
  mapUserToPublicBarber,
  resolveSelectedBarberForBooking,
  buildValidatedBookingPayload,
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
    `p22_${email}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { app, auth, db };
}

let cust, activeBarber1, activeBarber2, disabledBarber, otherCust;

test('Seed live branchSettings and active/disabled barbers in emulator', async () => {
  cust = await createAuthUser('p22.cust@test.local');
  otherCust = await createAuthUser('p22.other@test.local');
  activeBarber1 = await createAuthUser('p22.b1@test.local', { role: 'barber', branchId: 'Olaya Main' });
  activeBarber2 = await createAuthUser('p22.b2@test.local', { role: 'barber', branchId: 'Tahlia Branch' });
  disabledBarber = await createAuthUser('p22.bdis@test.local', { role: 'barber', branchId: 'Olaya Main' });

  await fsAdminSet(`users/${cust.uid}`, {
    uid: cust.uid, name: 'Cust One', phone: '0501111111', email: cust.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${otherCust.uid}`, {
    uid: otherCust.uid, name: 'Private Customer', phone: '0502222222', email: otherCust.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${activeBarber1.uid}`, {
    uid: activeBarber1.uid, name: 'Tariq Active', phone: '0503333333', email: 'private-barber1@test.local',
    role: 'barber', branchId: 'Olaya Main', avatar: '',
  });
  await fsAdminSet(`users/${activeBarber2.uid}`, {
    uid: activeBarber2.uid, name: 'Sami Active', phone: '0504444444', email: 'private-barber2@test.local',
    role: 'barber', branchId: 'Tahlia Branch',
  });
  await fsAdminSet(`users/${disabledBarber.uid}`, {
    uid: disabledBarber.uid, name: 'Disabled Barber', phone: '0505555555', email: 'disabled@test.local',
    role: 'barber', branchId: 'Olaya Main', disabled: true,
  });

  await fsAdminSet(`publicBarbers/${activeBarber1.uid}`, {
    uid: activeBarber1.uid, displayName: 'Tariq Active', avatar: '',
    branchId: 'Olaya Main', branchName: 'Olaya Main', isVisible: true, updatedAt: Date.now(),
  });
  await fsAdminSet(`publicBarbers/${activeBarber2.uid}`, {
    uid: activeBarber2.uid, displayName: 'Sami Active', avatar: '',
    branchId: 'Tahlia Branch', branchName: 'Tahlia Branch', isVisible: true, updatedAt: Date.now(),
  });
  await fsAdminSet(`publicBarbers/${disabledBarber.uid}`, {
    uid: disabledBarber.uid, displayName: 'Disabled Barber', avatar: '',
    branchId: 'Olaya Main', branchName: 'Olaya Main', isVisible: false, updatedAt: Date.now(),
  });

  await fsAdminSet('branchSettings/Olaya Main', {
    branchId: 'Olaya Main', name: 'Olaya Main', nameAr: 'فرع العليا', location: 'Riyadh Olaya',
    phone: '0110000001', email: 'private-branch@test.local', images: ['https://example.com/olaya.jpg'], updatedAt: Date.now(),
  });
  await fsAdminSet('branchSettings/Tahlia Branch', {
    branchId: 'Tahlia Branch', name: 'Tahlia Branch', nameAr: 'فرع التحلية', location: 'Riyadh Tahlia',
    phone: '0110000002', email: 'private-tahlia@test.local', images: [], updatedAt: Date.now(),
  });
});

test('1. Customer reads live branches from Firestore branchSettings without private email exposure', async () => {
  const c = await getClient(cust.email);
  try {
    const snap = await getDocs(collection(c.db, 'branchSettings'));
    const publicBranches = snap.docs
      .map((d) => mapBranchSettingsToPublicBranch(d.data()))
      .filter(Boolean);

    assert.equal(publicBranches.length, 2);
    const olaya = publicBranches.find((b) => b.branchId === 'Olaya Main');
    const tahlia = publicBranches.find((b) => b.branchId === 'Tahlia Branch');
    assert.ok(olaya);
    assert.ok(tahlia);
    assert.equal('email' in olaya, false);
    assert.ok(tahlia.image.startsWith('https://'));
  } finally {
    await deleteApp(c.app);
  }
});

test('2 & 3. Customer sees active barbers only from publicBarbers, with real UIDs, safe missing-photo fallback, and branch filtering', async () => {
  const c = await getClient(cust.email);
  try {
    const snap = await getDocs(query(collection(c.db, 'publicBarbers'), where('isVisible', '==', true)));
    const activeBarbers = snap.docs
      .map((d) => mapPublicBarberDocToPublicBarber({ ...d.data(), uid: d.data().uid || d.id }))
      .filter(Boolean);

    assert.equal(activeBarbers.length, 2);
    assert.equal(activeBarbers.some((b) => b.uid === disabledBarber.uid), false);

    const sami = activeBarbers.find((b) => b.uid === activeBarber2.uid);
    assert.ok(sami);
    assert.equal(sami.branchId, 'Tahlia Branch');
    assert.equal(sami.barberUid, activeBarber2.uid);
    assert.ok(sami.img.includes(activeBarber2.uid)); // missing avatar safely defaulted
    assert.equal('email' in sami, false); // private email never present

    // Selecting barber preserves real UID and branch even under 'all' UI filter
    const selected = resolveSelectedBarberForBooking(sami);
    const payload = buildValidatedBookingPayload({
      userId: cust.uid,
      userName: 'Cust One',
      barber: selected,
      service: 'Royal Cut',
      date: '2026-12-22',
      time: '10:00 AM',
      amount: 150,
    });
    assert.equal(payload.barberUid, activeBarber2.uid);
    assert.equal(payload.branchId, 'Tahlia Branch');
    assert.equal(payload.branchName, 'Tahlia Branch');

    // Customer still cannot read private staff/customer profiles or financial records
    await assert.rejects(
      () => getDoc(doc(c.db, 'users', activeBarber1.uid)),
      (err) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => getDoc(doc(c.db, 'users', otherCust.uid)),
      (err) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () => getDocs(collection(c.db, 'financialRecords')),
      (err) => err?.code === 'permission-denied'
    );
  } finally {
    await deleteApp(c.app);
  }
});

test('4. Missing or incomplete barber profiles are filtered out safely', () => {
  assert.equal(mapUserToPublicBarber({ uid: '', name: 'No UID', phone: '', email: '', role: 'barber', branchId: 'Olaya Main' }), null);
  assert.equal(mapUserToPublicBarber({ uid: 'u1', name: 'No Branch', phone: '', email: '', role: 'barber' }), null);
  assert.equal(mapUserToPublicBarber({ uid: 'u2', name: 'All Branch', phone: '', email: '', role: 'barber', branchId: 'all' }), null);
  assert.equal(mapUserToPublicBarber({ uid: 'u3', name: 'Disabled', phone: '', email: '', role: 'barber', branchId: 'Olaya Main', disabled: true }), null);
  assert.equal(mapUserToPublicBarber({ uid: 'u4', name: 'Not Barber', phone: '', email: '', role: 'customer', branchId: 'Olaya Main' }), null);
});

test('5. Auth logout and session sign-in lifecycle still works cleanly', async () => {
  const c = await getClient(cust.email);
  try {
    assert.equal(c.auth.currentUser?.uid, cust.uid);
    await signOut(c.auth);
    assert.equal(c.auth.currentUser, null);
  } finally {
    await deleteApp(c.app);
  }
});
