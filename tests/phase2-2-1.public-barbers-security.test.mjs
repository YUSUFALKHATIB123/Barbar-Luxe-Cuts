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
  deleteDoc,
  query,
  where,
} from 'firebase/firestore';
import { mapPublicBarberDocToPublicBarber } from '../src/utils/branchIdentity.ts';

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
    `p221_${email}_${Math.random()}`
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

let cust, owner, mgrOlaya, barberOlaya, barberTahlia, hiddenBarber;

test('Seed private users and publicBarbers projections', async () => {
  cust = await createAuthUser('p221.cust@test.local');
  owner = await createAuthUser('p221.owner@test.local', { role: 'owner', branchId: null });
  mgrOlaya = await createAuthUser('p221.mgr@test.local', { role: 'branch_manager', branchId: 'Olaya Main' });
  barberOlaya = await createAuthUser('p221.b1@test.local', { role: 'barber', branchId: 'Olaya Main' });
  barberTahlia = await createAuthUser('p221.b2@test.local', { role: 'barber', branchId: 'Tahlia Branch' });
  hiddenBarber = await createAuthUser('p221.b3@test.local', { role: 'barber', branchId: 'Olaya Main' });

  // Private staff accounts containing sensitive PII
  await fsAdminSet(`users/${cust.uid}`, {
    uid: cust.uid, name: 'Customer', phone: '0501111111', email: cust.email, role: 'customer', avatar: '',
  });
  await fsAdminSet(`users/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, name: 'Tariq Olaya', phone: '0509990001', email: 'secret.tariq@test.local',
    role: 'barber', branchId: 'Olaya Main', avatar: 'https://example.com/tariq.jpg',
  });
  await fsAdminSet(`users/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, name: 'Sami Tahlia', phone: '0509990002', email: 'secret.sami@test.local',
    role: 'barber', branchId: 'Tahlia Branch',
  });
  await fsAdminSet(`users/${hiddenBarber.uid}`, {
    uid: hiddenBarber.uid, name: 'Hidden Barber', phone: '0509990003', email: 'secret.hidden@test.local',
    role: 'barber', branchId: 'Olaya Main', disabled: true,
  });

  // Public projections (ONLY approved customer-facing fields)
  await fsAdminSet(`publicBarbers/${barberOlaya.uid}`, {
    uid: barberOlaya.uid, displayName: 'Tariq Olaya', avatar: 'https://example.com/tariq.jpg',
    branchId: 'Olaya Main', branchName: 'Olaya Main', specialties: ['Classic Cut'], bio: '10 years experience',
    isVisible: true, updatedAt: Date.now(),
  });
  await fsAdminSet(`publicBarbers/${barberTahlia.uid}`, {
    uid: barberTahlia.uid, displayName: 'Sami Tahlia', avatar: '',
    branchId: 'Tahlia Branch', branchName: 'Tahlia Branch', specialties: ['Fade'], bio: '',
    isVisible: true, updatedAt: Date.now(),
  });
  await fsAdminSet(`publicBarbers/${hiddenBarber.uid}`, {
    uid: hiddenBarber.uid, displayName: 'Hidden Barber', avatar: '',
    branchId: 'Olaya Main', branchName: 'Olaya Main', specialties: [], bio: '',
    isVisible: false, updatedAt: Date.now(),
  });
});

test('1, 6 & 7. Customers read only visible publicBarbers and receive zero private fields', async () => {
  const c = await getClient(cust.email);
  try {
    const snap = await getDocs(query(collection(c.db, 'publicBarbers'), where('isVisible', '==', true)));
    assert.equal(snap.size, 2);

    const rawDocs = snap.docs.map((d) => d.data());
    assert.equal(rawDocs.some((d) => d.uid === hiddenBarber.uid), false);

    for (const raw of rawDocs) {
      assert.equal('email' in raw, false);
      assert.equal('phone' in raw, false);
      assert.equal('role' in raw, false);
      assert.equal('disabled' in raw, false);
      assert.equal('salary' in raw, false);
      const mapped = mapPublicBarberDocToPublicBarber(raw);
      assert.ok(mapped);
      assert.equal(mapped.barberUid, raw.uid);
    }

    // Disabled/hidden barber is denied even on direct getDoc
    await assertDenied(() => getDoc(doc(c.db, 'publicBarbers', hiddenBarber.uid)));
    // Un-filtered scan of publicBarbers is denied for customers
    await assertDenied(() => getDocs(collection(c.db, 'publicBarbers')));
  } finally {
    await deleteApp(c.app);
  }
});

test('2. Customers cannot read private staff users documents (direct getDoc or role query)', async () => {
  const c = await getClient(cust.email);
  try {
    await assertDenied(() => getDoc(doc(c.db, 'users', barberOlaya.uid)));
    await assertDenied(() => getDoc(doc(c.db, 'users', barberTahlia.uid)));
    await assertDenied(() => getDocs(query(collection(c.db, 'users'), where('role', '==', 'barber'))));
  } finally {
    await deleteApp(c.app);
  }
});

test('3. Customers cannot create, update, or delete publicBarbers', async () => {
  const c = await getClient(cust.email);
  try {
    await assertDenied(() =>
      setDoc(doc(c.db, 'publicBarbers', 'fake_barber'), {
        uid: 'fake_barber', displayName: 'Fake', branchId: 'Olaya Main', branchName: 'Olaya Main',
        isVisible: true, updatedAt: Date.now(),
      })
    );
    await assertDenied(() => updateDoc(doc(c.db, 'publicBarbers', barberOlaya.uid), { displayName: 'Hacked' }));
    await assertDenied(() => deleteDoc(doc(c.db, 'publicBarbers', barberOlaya.uid)));
  } finally {
    await deleteApp(c.app);
  }
});

test('4. Branch manager can manage own-branch publicBarbers only, cannot touch another branch or inject private fields', async () => {
  const m = await getClient(mgrOlaya.email);
  try {
    // Own branch update with approved fields succeeds
    await updateDoc(doc(m.db, 'publicBarbers', barberOlaya.uid), { bio: 'Master Barber', updatedAt: Date.now() });

    // Cross-branch update denied
    await assertDenied(() => updateDoc(doc(m.db, 'publicBarbers', barberTahlia.uid), { bio: 'Hacked' }));
    await assertDenied(() =>
      setDoc(doc(m.db, 'publicBarbers', 'new_tahlia'), {
        uid: 'new_tahlia', displayName: 'Cross', branchId: 'Tahlia Branch', branchName: 'Tahlia Branch',
        isVisible: true, updatedAt: Date.now(),
      })
    );

    // Injecting private fields like email or phone is rejected by rules field allowlist
    await assertDenied(() =>
      updateDoc(doc(m.db, 'publicBarbers', barberOlaya.uid), { email: 'leak@test.local' })
    );
    await assertDenied(() =>
      updateDoc(doc(m.db, 'publicBarbers', barberOlaya.uid), { phone: '0501234567' })
    );
  } finally {
    await deleteApp(m.app);
  }
});

test('5. Owner retains authorized central management access across all branches', async () => {
  const o = await getClient(owner.email);
  try {
    const allPub = await getDocs(collection(o.db, 'publicBarbers'));
    assert.equal(allPub.size, 3);
    await updateDoc(doc(o.db, 'publicBarbers', barberTahlia.uid), { bio: 'Updated by Owner', updatedAt: Date.now() });
    const privateStaff = await getDoc(doc(o.db, 'users', barberOlaya.uid));
    assert.equal(privateStaff.exists(), true);
  } finally {
    await deleteApp(o.app);
  }
});
