import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

admin.initializeApp();

const ALLOWED_ROLES = ['owner', 'branch_manager', 'barber', 'customer'] as const;
type CanonicalRole = (typeof ALLOWED_ROLES)[number];

interface SetUserRolePayload {
  targetUid: string;
  role: CanonicalRole;
  branchId?: string | null;
}

/**
 * Trusted server-side role assignment callable.
 * Only an authenticated `owner` (verified via Firebase Auth Custom Claims) may assign roles.
 */
export const setUserRole = onCall<SetUserRolePayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const callerRole = request.auth.token.role;
  if (callerRole !== 'owner') {
    throw new HttpsError('permission-denied', 'Only the salon owner can assign user roles.');
  }

  const { targetUid, role, branchId } = request.data || {};
  if (!targetUid || typeof targetUid !== 'string') {
    throw new HttpsError('invalid-argument', 'targetUid is required.');
  }
  if (!ALLOWED_ROLES.includes(role)) {
    throw new HttpsError('invalid-argument', `Invalid role: ${String(role)}`);
  }
  if ((role === 'branch_manager' || role === 'barber') && (!branchId || typeof branchId !== 'string')) {
    throw new HttpsError('invalid-argument', 'branchId is required for branch_manager and barber roles.');
  }

  const normalizedBranchId = role === 'branch_manager' || role === 'barber' ? branchId!.trim() : null;

  await admin.auth().setCustomUserClaims(targetUid, {
    role,
    branchId: normalizedBranchId,
  });

  await admin.firestore().doc(`users/${targetUid}`).set(
    {
      role,
      branchId: normalizedBranchId,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return {
    success: true,
    targetUid,
    role,
    branchId: normalizedBranchId,
  };
});
