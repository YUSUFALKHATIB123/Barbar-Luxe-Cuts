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
  updateDoc,
  query,
  where,
} from 'firebase/firestore';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const APPROVED_PUBLIC_KEYS = new Set([
  'uid', 'displayName', 'avatar', 'branchId', 'branchName', 'specialties', 'bio', 'isVisible', 'updatedAt',
]);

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

function fromFsDoc(json) {
  if (!json || !json.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(json.fields)) {
    if ('stringValue' in v) out[k] = v.stringValue;
    else if ('booleanValue' in v) out[k] = v.booleanValue;
    else if ('integerValue' in v) out[k] = Number(v.integerValue);
    else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
    else if ('nullValue' in v) out[k] = null;
  }
  return out;
}

async function fsAdminSet(docPath, obj) {
  const res = await fetch(`${FS_BASE}/${docPath}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify(toFsFields(obj)),
  });
  assert.equal(res.status, 200, `Admin set failed for ${docPath}: ${await res.text()}`);
}

async function fsAdminPatch(docPath, obj, fields) {
  const mask = fields.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const res = await fetch(`${FS_BASE}/${docPath}?${mask}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify(toFsFields(obj)),
  });
  assert.equal(res.status, 200, `Admin patch failed for ${docPath}: ${await res.text()}`);
}

async function fsAdminDelete(docPath) {
  const res = await fetch(`${FS_BASE}/${docPath}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner' },
  });
  assert.equal(res.status, 200, `Admin delete failed for ${docPath}: ${await res.text()}`);
}

async function fsAdminGet(docPath) {
  const res = await fetch(`${FS_BASE}/${docPath}`, {
    method: 'GET',
    headers: { Authorization: 'Bearer owner' },
  });
  if (res.status === 404) return null;
  assert.equal(res.status, 200);
  return fromFsDoc(await res.json());
}

async function waitForPublicBarber(uid, predicate, timeoutMs = 8000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fsAdminGet(`publicBarbers/${uid}`);
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for publicBarbers/${uid}. Last state: ${JSON.stringify(last)}`);
}

async function getClient(email) {
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: PROJECT_ID },
    `p222_${email}_${Math.random()}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { app, auth, db };
}

let cust, owner, mgrOlaya;
const barberUid = 'fn_barber_1';
const barberMinimalUid = 'fn_barber_minimal';
const barberDeleteUid = 'fn_barber_delete';

test('Setup auth accounts for trigger & security validation', async () => {
  cust = await createAuthUser('p222.cust@test.local');
  owner = await createAuthUser('p222.owner@test.local', { role: 'owner', branchId: null });
  mgrOlaya = await createAuthUser('p222.mgr@test.local', { role: 'branch_manager', branchId: 'Olaya Main' });
  await fsAdminSet(`users/${cust.uid}`, {
    uid: cust.uid, name: 'Test Customer', phone: '0501111111', email: cust.email, role: 'customer', avatar: '',
  });
});

test('1 & 2. Creating active barber triggers syncPublicBarberOnUserWrite with approved public fields only', async () => {
  await fsAdminSet(`users/${barberUid}`, {
    uid: barberUid,
    name: 'Tariq Original',
    phone: '0509998888',
    email: 'private.tariq@secret.local',
    role: 'barber',
    branchId: 'Olaya Main',
    avatar: 'https://example.com/a1.png',
    salary: 6500,
  });

  const pub = await waitForPublicBarber(barberUid, (d) => d && d.isVisible === true && d.displayName === 'Tariq Original');
  assert.equal(pub.uid, barberUid);
  assert.equal(pub.displayName, 'Tariq Original');
  assert.equal(pub.avatar, 'https://example.com/a1.png');
  assert.equal(pub.branchId, 'Olaya Main');
  assert.equal(pub.branchName, 'Olaya Main');
  assert.equal(pub.isVisible, true);
  assert.equal(typeof pub.updatedAt, 'number');

  // Verify zero private fields leaked
  for (const key of Object.keys(pub)) {
    assert.ok(APPROVED_PUBLIC_KEYS.has(key), `Unexpected non-public key in publicBarbers: ${key}`);
  }
  assert.equal('email' in pub, false);
  assert.equal('phone' in pub, false);
  assert.equal('role' in pub, false);
  assert.equal('salary' in pub, false);
});

test('3, 4 & 5. Updating name, avatar, and branch syncs to publicBarbers', async () => {
  await fsAdminPatch(`users/${barberUid}`, { name: 'Tariq Updated' }, ['name']);
  const afterName = await waitForPublicBarber(barberUid, (d) => d?.displayName === 'Tariq Updated');
  assert.equal(afterName.displayName, 'Tariq Updated');

  await fsAdminPatch(`users/${barberUid}`, { avatar: 'https://example.com/a2.png' }, ['avatar']);
  const afterAvatar = await waitForPublicBarber(barberUid, (d) => d?.avatar === 'https://example.com/a2.png');
  assert.equal(afterAvatar.avatar, 'https://example.com/a2.png');

  await fsAdminPatch(`users/${barberUid}`, { branchId: 'Tahlia Branch' }, ['branchId']);
  const afterBranch = await waitForPublicBarber(barberUid, (d) => d?.branchId === 'Tahlia Branch');
  assert.equal(afterBranch.branchId, 'Tahlia Branch');
  assert.equal(afterBranch.branchName, 'Tahlia Branch');
});

test('6 & 9. Disabling barber hides public profile (undiscoverable to customers) & repeated updates are idempotent', async () => {
  await fsAdminPatch(`users/${barberUid}`, { disabled: true }, ['disabled']);
  const hidden = await waitForPublicBarber(barberUid, (d) => d?.isVisible === false);
  assert.equal(hidden.isVisible, false);

  // Repeated update while disabled remains consistent
  await fsAdminPatch(`users/${barberUid}`, { name: 'Tariq Still Disabled' }, ['name']);
  await new Promise((r) => setTimeout(r, 400));
  const stillHidden = await fsAdminGet(`publicBarbers/${barberUid}`);
  assert.equal(stillHidden.isVisible, false);

  // Customer cannot discover disabled barber
  const c = await getClient(cust.email);
  try {
    const snap = await getDocs(query(collection(c.db, 'publicBarbers'), where('isVisible', '==', true)));
    assert.equal(snap.docs.some((d) => d.id === barberUid), false);
    await assert.rejects(() => getDoc(doc(c.db, 'publicBarbers', barberUid)), (e) => e?.code === 'permission-denied');
  } finally {
    await deleteApp(c.app);
  }
});

test('7. Re-enabling restores visibility, then changing role from barber hides public profile', async () => {
  await fsAdminPatch(`users/${barberUid}`, { disabled: false }, ['disabled']);
  const visible = await waitForPublicBarber(barberUid, (d) => d?.isVisible === true);
  assert.equal(visible.isVisible, true);

  await fsAdminPatch(`users/${barberUid}`, { role: 'customer' }, ['role']);
  const demoted = await waitForPublicBarber(barberUid, (d) => d?.isVisible === false);
  assert.equal(demoted.isVisible, false);
});

test('8. Deleting a barber user hides the public profile safely without crashing', async () => {
  await fsAdminSet(`users/${barberDeleteUid}`, {
    uid: barberDeleteUid, name: 'To Delete', email: 'del@test.local', role: 'barber', branchId: 'Olaya Main',
  });
  await waitForPublicBarber(barberDeleteUid, (d) => d?.isVisible === true);

  await fsAdminDelete(`users/${barberDeleteUid}`);
  const afterDel = await waitForPublicBarber(barberDeleteUid, (d) => d?.isVisible === false);
  assert.equal(afterDel.isVisible, false);
});

test('10. Missing optional fields (no avatar, no phone, empty name) do not crash syncPublicBarberOnUserWrite', async () => {
  await fsAdminSet(`users/${barberMinimalUid}`, {
    uid: barberMinimalUid, name: '', role: 'barber', branchId: 'Nakheel Mall',
  });
  const pub = await waitForPublicBarber(barberMinimalUid, (d) => d?.isVisible === true && d?.branchId === 'Nakheel Mall');
  assert.equal(pub.displayName, 'Barber');
  assert.equal(pub.avatar, '');
  assert.equal(pub.branchId, 'Nakheel Mall');
});

test('11. End-to-end security verification after trigger sync (customer, manager, owner)', async () => {
  const c = await getClient(cust.email);
  const m = await getClient(mgrOlaya.email);
  const o = await getClient(owner.email);

  try {
    // Customer reads visible synced barber (barberMinimalUid), denied on private users & writes
    const visibleSnap = await getDocs(query(collection(c.db, 'publicBarbers'), where('isVisible', '==', true)));
    assert.ok(visibleSnap.docs.some((d) => d.id === barberMinimalUid));
    await assert.rejects(() => getDoc(doc(c.db, 'users', barberMinimalUid)), (e) => e?.code === 'permission-denied');
    await assert.rejects(() => updateDoc(doc(c.db, 'publicBarbers', barberMinimalUid), { displayName: 'Hack' }), (e) => e?.code === 'permission-denied');

    // Olaya manager cannot modify Nakheel Mall synced barber
    await assert.rejects(() => updateDoc(doc(m.db, 'publicBarbers', barberMinimalUid), { bio: 'Cross-branch' }), (e) => e?.code === 'permission-denied');

    // Owner can update synced barber
    await updateDoc(doc(o.db, 'publicBarbers', barberMinimalUid), { bio: 'Owner approved', updatedAt: Date.now() });
    const updated = await getDoc(doc(o.db, 'publicBarbers', barberMinimalUid));
    assert.equal(updated.data().bio, 'Owner approved');
  } finally {
    await Promise.all([deleteApp(c.app), deleteApp(m.app), deleteApp(o.app)]);
  }
});
