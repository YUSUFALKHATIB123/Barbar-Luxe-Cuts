/**
 * Controlled one-time procedure to assign the initial `owner` role using Firebase Admin SDK.
 *
 * Usage (requires a local service account JSON via GOOGLE_APPLICATION_CREDENTIALS):
 *   set GOOGLE_APPLICATION_CREDENTIALS=path\to\service-account.json
 *   node scripts/set-initial-owner.mjs <OWNER_UID>
 *
 * Safety:
 * - Refuses to run if an owner already exists in `users` unless `--force` is passed.
 * - Preserves all existing fields in `users/{uid}` (merge update only).
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');

const args = process.argv.slice(2);
const targetUid = args.find((a) => !a.startsWith('--'));
const force = args.includes('--force');

if (!targetUid) {
  console.error('Usage: node scripts/set-initial-owner.mjs <OWNER_UID> [--force]');
  process.exit(1);
}

admin.initializeApp({
  projectId: 'barbar-luxe-cuts-yk-2026',
});

async function main() {
  const db = admin.firestore();
  const existingOwners = await db.collection('users').where('role', '==', 'owner').limit(1).get();
  if (!existingOwners.empty && !force) {
    console.error(`An owner already exists (${existingOwners.docs[0].id}). Pass --force to override.`);
    process.exit(1);
  }

  await admin.auth().getUser(targetUid);
  await admin.auth().setCustomUserClaims(targetUid, { role: 'owner', branchId: null });
  await db.doc(`users/${targetUid}`).set(
    {
      role: 'owner',
      branchId: null,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  console.log(`Successfully assigned 'owner' Custom Claim and profile role to UID: ${targetUid}`);
}

main().catch((err) => {
  console.error('Failed to assign initial owner:', err);
  process.exit(1);
});
