import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes } from 'firebase/storage';

const PROJECT_ID = 'barbar-luxe-cuts-yk-2026';
const AUTH_BASE = 'http://127.0.0.1:9099';
const FS_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const STORAGE_BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE_BASE = `http://127.0.0.1:9199/v0/b/${STORAGE_BUCKET}/o`;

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
    assert.equal(upd.status, 200, `Failed to set custom claims in Auth Emulator: ${await upd.text()}`);

    const refRes = await fetch(`${AUTH_BASE}/securetoken.googleapis.com/v1/token?key=fake-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: data.refreshToken,
      }),
    });
    const refData = await refRes.json();
    assert.ok(refData.id_token, 'Failed to refresh token after setting claims');
    return { uid: data.localId, email, idToken: refData.id_token };
  }

  return { uid: data.localId, email, idToken: data.idToken };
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

async function fsGet(docPath, idToken = null) {
  const headers = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  return fetch(`${FS_BASE}/${docPath}`, { method: 'GET', headers });
}

async function fsCreate(collection, docId, obj, idToken = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  return fetch(`${FS_BASE}/${collection}?documentId=${encodeURIComponent(docId)}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(toFsFields(obj)),
  });
}

async function fsPatch(docPath, obj, updateMaskFields, idToken = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const mask = updateMaskFields.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  return fetch(`${FS_BASE}/${docPath}?${mask}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(toFsFields(obj)),
  });
}

async function getStorageClient(email) {
  const app = initializeApp({ apiKey: 'fake-key', projectId: PROJECT_ID, storageBucket: STORAGE_BUCKET }, `app_${email}_${Math.random()}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_BASE, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, 'Password123!');
  const storage = getStorage(app);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
  return { app, storage };
}

async function storageUploadSdk(storage, objectPath, bytes, contentType) {
  const r = ref(storage, objectPath);
  await uploadBytes(r, bytes, { contentType });
}

async function storageGetSdk(storage, objectPath) {
  const r = ref(storage, objectPath);
  return getBytes(r);
}

let ownerUser;
let managerOlaya;
let barberOlaya;
let customerA;
let customerB;
let legacyUser;

test('Setup users and seed baseline records in emulators', async () => {
  ownerUser = await createAuthUser('owner@luxecuts.test', { role: 'owner', branchId: null });
  managerOlaya = await createAuthUser('mgr.olaya@luxecuts.test', { role: 'branch_manager', branchId: 'Olaya Main' });
  barberOlaya = await createAuthUser('barber.olaya@luxecuts.test', { role: 'barber', branchId: 'Olaya Main' });
  customerA = await createAuthUser('cust.a@luxecuts.test');
  customerB = await createAuthUser('cust.b@luxecuts.test');
  legacyUser = await createAuthUser('legacy@luxecuts.test');

  // Seed existing records (simulating pre-existing Firestore records)
  await fsAdminSet(`users/${customerA.uid}`, {
    uid: customerA.uid,
    name: 'Customer A',
    phone: '0501111111',
    email: customerA.email,
    role: 'customer',
    avatar: '',
  });
  await fsAdminSet(`users/${customerB.uid}`, {
    uid: customerB.uid,
    name: 'Customer B',
    phone: '0502222222',
    email: customerB.email,
    role: 'customer',
    avatar: '',
  });
  await fsAdminSet(`users/${legacyUser.uid}`, {
    uid: legacyUser.uid,
    name: 'Legacy User',
    phone: '0503333333',
    email: legacyUser.email,
    role: 'user',
    avatar: '',
  });
  await fsAdminSet(`users/${barberOlaya.uid}`, {
    uid: barberOlaya.uid,
    name: 'Barber Olaya',
    phone: '0504444444',
    email: barberOlaya.email,
    role: 'barber',
    branchId: 'Olaya Main',
    disabled: false,
  });

  await fsAdminSet('bookings/booking_custA_olaya', {
    id: 'booking_custA_olaya',
    userId: customerA.uid,
    userName: 'Customer A',
    barberId: barberOlaya.uid,
    branchName: 'Olaya Main',
    service: 'Royal Cut',
    date: '2026-12-10',
    time: '10:00 AM',
    status: 'Pending',
    amount: 150,
    createdAt: 1700000000000,
  });
  await fsAdminSet('bookings/booking_custB_tahlia', {
    id: 'booking_custB_tahlia',
    userId: customerB.uid,
    userName: 'Customer B',
    barberId: 'other_barber',
    branchName: 'Tahlia Branch',
    service: 'Beard Trim',
    date: '2026-12-11',
    time: '11:00 AM',
    status: 'Pending',
    amount: 80,
    createdAt: 1700000000001,
  });

  await fsAdminSet('financialRecords/fin_olaya_1', {
    id: 'fin_olaya_1',
    type: 'expense',
    category: 'rent',
    amount: 5000,
    date: '2026-12-01',
    description: 'Olaya Rent',
    branchId: 'Olaya Main',
    createdAt: 1700000000000,
  });
  await fsAdminSet('financialRecords/fin_tahlia_1', {
    id: 'fin_tahlia_1',
    type: 'expense',
    category: 'rent',
    amount: 6000,
    date: '2026-12-01',
    description: 'Tahlia Rent',
    branchId: 'Tahlia Branch',
    createdAt: 1700000000000,
  });
  await fsAdminSet('salaries/sal_tahlia_1', {
    barberId: 'other_barber',
    barberName: 'Other Barber',
    monthlyAmount: 4000,
    branchId: 'Tahlia Branch',
  });
  await fsAdminSet('customerNotes/note_1', {
    id: 'note_1',
    barberId: barberOlaya.uid,
    userId: customerA.uid,
    userName: 'Customer A',
    note: 'Prefers low fade',
    createdAt: 1700000000000,
  });
});

test('1. Unauthenticated users cannot read or write protected data', async () => {
  assert.equal((await fsGet(`users/${customerA.uid}`)).status, 403);
  assert.equal((await fsGet('bookings/booking_custA_olaya')).status, 403);
  assert.equal((await fsGet('financialRecords/fin_olaya_1')).status, 403);
  assert.equal((await fsGet('salaries/sal_tahlia_1')).status, 403);
  assert.equal((await fsGet('customerNotes/note_1')).status, 403);
  assert.equal(
    (await fsCreate('bookings', 'unauth_b1', { userId: 'x', status: 'Pending', amount: 10 })).status,
    403
  );
});

test('2. Customer cannot read another customer private profile or bookings', async () => {
  assert.equal((await fsGet(`users/${customerB.uid}`, customerA.idToken)).status, 403);
  assert.equal((await fsGet('bookings/booking_custB_tahlia', customerA.idToken)).status, 403);
  // Own profile and booking succeed
  assert.equal((await fsGet(`users/${customerA.uid}`, customerA.idToken)).status, 200);
  assert.equal((await fsGet('bookings/booking_custA_olaya', customerA.idToken)).status, 200);
});

test('3. Customer cannot assign themselves the owner role', async () => {
  const newCust = await createAuthUser('attacker@luxecuts.test');
  const res = await fsCreate(
    'users',
    newCust.uid,
    {
      uid: newCust.uid,
      name: 'Attacker',
      phone: '0509999999',
      email: newCust.email,
      role: 'owner',
      avatar: '',
    },
    newCust.idToken
  );
  assert.equal(res.status, 403);
});

test('4. Barber cannot access unauthorized branches or financial records', async () => {
  // Allowed in Olaya Main
  assert.equal((await fsGet('bookings/booking_custA_olaya', barberOlaya.idToken)).status, 200);
  // Denied in Tahlia Branch
  assert.equal((await fsGet('bookings/booking_custB_tahlia', barberOlaya.idToken)).status, 403);
  assert.equal((await fsGet('salaries/sal_tahlia_1', barberOlaya.idToken)).status, 403);
  assert.equal((await fsGet('financialRecords/fin_olaya_1', barberOlaya.idToken)).status, 403);
});

test('5. Branch manager cannot access another branch restricted data', async () => {
  // Allowed in Olaya Main
  assert.equal((await fsGet('bookings/booking_custA_olaya', managerOlaya.idToken)).status, 200);
  assert.equal((await fsGet('financialRecords/fin_olaya_1', managerOlaya.idToken)).status, 200);
  // Denied in Tahlia Branch
  assert.equal((await fsGet('bookings/booking_custB_tahlia', managerOlaya.idToken)).status, 403);
  assert.equal((await fsGet('financialRecords/fin_tahlia_1', managerOlaya.idToken)).status, 403);
  assert.equal((await fsGet('salaries/sal_tahlia_1', managerOlaya.idToken)).status, 403);
});

test('6. Owner can access authorized business-wide data across all branches', async () => {
  assert.equal((await fsGet(`users/${customerA.uid}`, ownerUser.idToken)).status, 200);
  assert.equal((await fsGet('bookings/booking_custA_olaya', ownerUser.idToken)).status, 200);
  assert.equal((await fsGet('bookings/booking_custB_tahlia', ownerUser.idToken)).status, 200);
  assert.equal((await fsGet('financialRecords/fin_olaya_1', ownerUser.idToken)).status, 200);
  assert.equal((await fsGet('financialRecords/fin_tahlia_1', ownerUser.idToken)).status, 200);
  assert.equal((await fsGet('salaries/sal_tahlia_1', ownerUser.idToken)).status, 200);
});

test('7. Users cannot modify their own privileged permissions', async () => {
  const resRole = await fsPatch(
    `users/${customerA.uid}`,
    { role: 'owner' },
    ['role'],
    customerA.idToken
  );
  assert.equal(resRole.status, 403);

  const resBranch = await fsPatch(
    `users/${customerA.uid}`,
    { branchId: 'Olaya Main' },
    ['branchId'],
    customerA.idToken
  );
  assert.equal(resBranch.status, 403);

  // Permitted field update succeeds
  const resName = await fsPatch(
    `users/${customerA.uid}`,
    { name: 'Customer A Updated' },
    ['name'],
    customerA.idToken
  );
  assert.equal(resName.status, 200);
});

test('8. Storage ownership, content type, and size restrictions work correctly', async () => {
  const smallImg = new Uint8Array([137, 80, 78, 71]);
  const clientA = await getStorageClient(customerA.email);
  const clientB = await getStorageClient(customerB.email);
  const clientOwner = await getStorageClient(ownerUser.email);

  try {
    // Customer A can upload own avatar & receipt
    await storageUploadSdk(clientA.storage, `avatars/${customerA.uid}/avatar.png`, smallImg, 'image/png');
    await storageUploadSdk(clientA.storage, `receipts/${customerA.uid}/r1.png`, smallImg, 'image/png');

    // Customer B cannot overwrite Customer A's avatar or receipt, nor read Customer A's receipt
    await assert.rejects(
      () => storageUploadSdk(clientB.storage, `avatars/${customerA.uid}/hack.png`, smallImg, 'image/png'),
      (err) => err?.code === 'storage/unauthorized'
    );
    await assert.rejects(
      () => storageUploadSdk(clientB.storage, `receipts/${customerA.uid}/hack.png`, smallImg, 'image/png'),
      (err) => err?.code === 'storage/unauthorized'
    );
    await assert.rejects(
      () => storageGetSdk(clientB.storage, `receipts/${customerA.uid}/r1.png`),
      (err) => err?.code === 'storage/unauthorized'
    );

    // Non-image avatar upload is rejected
    await assert.rejects(
      () => storageUploadSdk(clientA.storage, `avatars/${customerA.uid}/bad.txt`, new Uint8Array([1, 2, 3]), 'text/plain'),
      (err) => err?.code === 'storage/unauthorized'
    );

    // Owner can read Customer A's receipt
    const bytes = await storageGetSdk(clientOwner.storage, `receipts/${customerA.uid}/r1.png`);
    assert.ok(bytes.byteLength > 0);
  } finally {
    await Promise.all([deleteApp(clientA.app), deleteApp(clientB.app), deleteApp(clientOwner.app)]);
  }
});

test('9. New Google-authenticated customer can complete initial profile flow without permission error', async () => {
  const brandNewUser = await createAuthUser('newgoogle@luxecuts.test');

  // Step 1: Initial profile lookup returns 404 (not found), NOT 403 permission-denied
  const lookupRes = await fsGet(`users/${brandNewUser.uid}`, brandNewUser.idToken);
  assert.equal(lookupRes.status, 404);

  // Step 2: Create profile using strict allowlist
  const createRes = await fsCreate(
    'users',
    brandNewUser.uid,
    {
      uid: brandNewUser.uid,
      name: 'New Google Customer',
      phone: '0507777777',
      email: brandNewUser.email,
      role: 'customer',
      avatar: 'https://example.com/avatar.png',
    },
    brandNewUser.idToken
  );
  assert.equal(createRes.status, 200);

  // Step 3: Subsequent profile read succeeds
  const readBack = await fsGet(`users/${brandNewUser.uid}`, brandNewUser.idToken);
  assert.equal(readBack.status, 200);
});

test('10. Existing legacy user and booking records remain intact and accessible', async () => {
  const legacyProfile = await fsGet(`users/${legacyUser.uid}`, legacyUser.idToken);
  assert.equal(legacyProfile.status, 200);
  const body = await legacyProfile.json();
  assert.equal(body.fields.role.stringValue, 'user');

  const existingBooking = await fsGet('bookings/booking_custA_olaya', customerA.idToken);
  assert.equal(existingBooking.status, 200);
});
