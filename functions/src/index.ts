import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import {
  CUSTOMER_RESCHEDULE_MIN_LEAD_MS,
  DEFAULT_SERVICE_DURATION_MINUTES,
  PENDING_HOLD_DURATION_MS,
  SlotReservation,
  appointmentToUtcMs,
  buildRefundObligationIfPrepaid,
  findBlockingClosure,
  getIstanbulDateString,
  intervalsOverlap,
  isAppointmentInPast,
  isAssignedBarberForBooking,
  isBarberUnavailableForWindow,
  isBeyondMaxAdvanceWindow,
  isSundayDate,
  isValidBranchId,
  parseIsoDate,
  parseTimeToMinutes,
  pruneActiveReservations,
  resolveAuthoritativeBranchServices,
  resolveBranchOperatingWindow,
  validateReceiptUrl,
} from './helpers';

if (admin.apps.length === 0) {
  admin.initializeApp();
}

export {
  setBarberUnavailability,
  manageBranchClosure,
  requestBookingCancellation,
  respondToCancellationRequest,
  setBarberCustomerBlock,
  submitBookingReview,
  recordManualRefund,
  expirePendingHolds,
  escalatePendingCancellations,
  retryFailedNotifications,
  runMaintenanceSweep,
} from './operations';

const ALLOWED_ROLES = ['owner', 'branch_manager', 'barber', 'customer'] as const;
type CanonicalRole = (typeof ALLOWED_ROLES)[number];

interface SetUserRolePayload {
  targetUid: string;
  role: CanonicalRole;
  branchId?: string | null;
}

interface CreateBookingPayload {
  barberUid: string;
  branchId: string;
  serviceIds: string[];
  date: string; // YYYY-MM-DD (Europe/Istanbul)
  time: string; // e.g., "10:00 AM"
  paymentMethod?: 'salon' | 'transfer';
  receiptUrl?: string;
  couponCode?: string;
  clientRequestId?: string;
  /** Ignored for security (must never be trusted from client) */
  userId?: string;
}

interface CancelBookingPayload {
  bookingId: string;
  reason?: string;
}

interface CreateStaffBookingPayload {
  barberUid: string;
  branchId: string;
  serviceIds: string[];
  date: string; // YYYY-MM-DD
  time: string; // e.g., "10:00 AM"
  customerName: string;
  customerPhone?: string;
  paymentMethod?: 'salon' | 'transfer';
  clientRequestId?: string;
}

interface UpdateBookingStatusPayload {
  bookingId: string;
  action: 'approve' | 'reject' | 'verify_payment' | 'complete';
  reason?: string;
}

interface RescheduleBookingPayload {
  bookingId: string;
  newDate?: string;
  newTime?: string;
  proposeAlternative?: boolean;
  confirmAlternative?: boolean;
  reason?: string;
}

/**
 * Trusted server-side role and branch assignment callable.
 * Only an authenticated `owner` (verified via Firebase Auth Custom Claims) may assign roles/branches.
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
  if (!targetUid || typeof targetUid !== 'string' || !targetUid.trim()) {
    throw new HttpsError('invalid-argument', 'targetUid is required.');
  }
  if (!ALLOWED_ROLES.includes(role)) {
    throw new HttpsError('invalid-argument', `Invalid role: ${String(role)}`);
  }
  if ((role === 'branch_manager' || role === 'barber') && !isValidBranchId(branchId)) {
    throw new HttpsError(
      'invalid-argument',
      'A valid branchId (non-empty and not "all") is required for branch_manager and barber roles.'
    );
  }

  const normalizedBranchId = role === 'branch_manager' || role === 'barber' ? branchId!.trim() : null;

  // Prevent accidental self-demotion of the last owner
  if (targetUid === request.auth.uid && role !== 'owner') {
    const ownersSnap = await admin
      .firestore()
      .collection('users')
      .where('role', '==', 'owner')
      .limit(2)
      .get();
    if (ownersSnap.size <= 1) {
      throw new HttpsError('failed-precondition', 'Cannot demote the last remaining salon owner.');
    }
  }

  await admin.auth().setCustomUserClaims(targetUid, {
    role,
    branchId: normalizedBranchId,
  });

  // Revoke refresh tokens so stale claims cannot persist after role or branch reassignment
  await admin.auth().revokeRefreshTokens(targetUid);

  await admin.firestore().doc(`users/${targetUid}`).set(
    {
      role,
      branchId: normalizedBranchId,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return {
    success: true,
    targetUid,
    role,
    branchId: normalizedBranchId,
    tokenRevoked: true,
  };
});

/**
 * Trusted backend synchronization from private `users/{userId}` to public `publicBarbers/{userId}`.
 * Explicitly projects ONLY approved customer-facing fields; never copies email, private phone, role, or salary.
 */
export const syncPublicBarberOnUserWrite = onDocumentWritten('users/{userId}', async (event) => {
  const userId = event.params.userId;
  const publicRef = admin.firestore().doc(`publicBarbers/${userId}`);
  const afterData = event.data?.after?.data();

  if (
    !afterData ||
    afterData.role !== 'barber' ||
    !isValidBranchId(afterData.branchId) ||
    afterData.disabled === true
  ) {
    const existing = await publicRef.get();
    if (existing.exists && existing.data()?.isVisible !== false) {
      await publicRef.set(
        {
          isVisible: false,
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    }
    return;
  }

  const branchId = afterData.branchId.trim();
  const displayName =
    typeof afterData.name === 'string' && afterData.name.trim() ? afterData.name.trim() : 'Barber';
  const avatar = typeof afterData.avatar === 'string' ? afterData.avatar.trim() : '';
  const whatsapp =
    typeof afterData.whatsapp === 'string' && afterData.whatsapp.trim()
      ? afterData.whatsapp.trim().slice(0, 20)
      : undefined;

  await publicRef.set(
    {
      uid: userId,
      displayName,
      avatar,
      branchId,
      branchName: branchId,
      ...(whatsapp !== undefined ? { whatsapp } : {}),
      isVisible: true,
      updatedAt: Date.now(),
    },
    { merge: true }
  );
});

/**
 * Atomic, transaction-backed customer booking creation callable.
 * Enforces: Europe/Istanbul timezone, 4-day advance window, Sunday closure, branch operating hours,
 * shared branch service catalog, barber-specific customer blocking, time-bound barber unavailability,
 * owner branch closures, receipt validation, server-side coupon redemption, and 1-hour pending hold.
 */
export const createBooking = onCall<CreateBookingPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required to create a booking.');
  }

  const callerUid = request.auth.uid;
  const payload = request.data || ({} as CreateBookingPayload);

  if (payload.userId && payload.userId !== callerUid) {
    throw new HttpsError('permission-denied', 'Cannot create a booking on behalf of another user.');
  }

  const barberUid = typeof payload.barberUid === 'string' ? payload.barberUid.trim() : '';
  if (!barberUid) {
    throw new HttpsError('invalid-argument', 'INVALID_BARBER');
  }

  if (!isValidBranchId(payload.branchId)) {
    throw new HttpsError('invalid-argument', 'INVALID_BRANCH');
  }
  const requestedBranchId = payload.branchId.trim();

  if (!Array.isArray(payload.serviceIds) || payload.serviceIds.length === 0) {
    throw new HttpsError('invalid-argument', 'INVALID_SERVICE');
  }
  const uniqueServiceIds = Array.from(
    new Set(
      payload.serviceIds
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
    )
  );
  if (uniqueServiceIds.length === 0) {
    throw new HttpsError('invalid-argument', 'INVALID_SERVICE');
  }

  const dateStr = typeof payload.date === 'string' ? payload.date.trim() : '';
  const timeStr = typeof payload.time === 'string' ? payload.time.trim() : '';
  if (!parseIsoDate(dateStr)) {
    throw new HttpsError('invalid-argument', 'INVALID_DATE');
  }
  if (isSundayDate(dateStr)) {
    throw new HttpsError('failed-precondition', 'SALON_CLOSED_SUNDAY');
  }
  const nowPre = Date.now();
  if (isBeyondMaxAdvanceWindow(dateStr, nowPre)) {
    throw new HttpsError('failed-precondition', 'ADVANCE_LIMIT_EXCEEDED');
  }
  const startMinute = parseTimeToMinutes(timeStr);
  if (startMinute === null) {
    throw new HttpsError('invalid-argument', 'INVALID_TIME');
  }
  if (isAppointmentInPast(dateStr, startMinute, nowPre)) {
    throw new HttpsError('failed-precondition', 'PAST_BOOKING');
  }

  const paymentMethod = payload.paymentMethod === 'transfer' ? 'transfer' : 'salon';
  const receiptUrl = validateReceiptUrl(payload.receiptUrl, paymentMethod);
  const couponCode = typeof payload.couponCode === 'string' ? payload.couponCode.trim().toUpperCase() : '';

  const db = admin.firestore();

  // Parallel validation reads
  const [customerSnap, barberSnap, blockSnap, branchSettingsSnap, barberAvailSnap, closuresSnap] =
    await Promise.all([
      db.doc(`users/${callerUid}`).get(),
      db.doc(`users/${barberUid}`).get(),
      db.doc(`barberBlocks/${barberUid}_${callerUid}`).get(),
      db.doc(`branchSettings/${requestedBranchId}`).get(),
      db.doc(`barberAvailability/${barberUid}`).get(),
      db.collection('branchClosures').where('date', '==', dateStr).get(),
    ]);

  const customerData = customerSnap.exists ? customerSnap.data() : null;
  if (customerData?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const customerName =
    (typeof customerData?.name === 'string' && customerData.name.trim()) ||
    (typeof request.auth.token.name === 'string' && request.auth.token.name.trim()) ||
    'Customer';

  if (!barberSnap.exists) {
    throw new HttpsError('not-found', 'INVALID_BARBER');
  }
  const barberData = barberSnap.data()!;
  if (barberData.role !== 'barber' || barberData.disabled === true) {
    throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE');
  }
  if (!isValidBranchId(barberData.branchId) || barberData.branchId.trim() !== requestedBranchId) {
    throw new HttpsError('failed-precondition', 'BRANCH_MISMATCH');
  }
  const barberName = (typeof barberData.name === 'string' && barberData.name.trim()) || 'Barber';

  // Barber-specific customer block check
  if (blockSnap.exists) {
    throw new HttpsError('permission-denied', 'BARBER_BLOCKED_CUSTOMER');
  }

  // Shared fixed service catalog per branch (FINAL DECISION: Section 4.B)
  const { totalAmount: baseAmount, totalDuration, serviceNames } =
    await resolveAuthoritativeBranchServices(db, requestedBranchId, uniqueServiceIds);

  const endMinute = startMinute + totalDuration;

  // Enforce branch operating hours (Sunday already blocked)
  const opWindow = resolveBranchOperatingWindow(
    branchSettingsSnap.exists ? branchSettingsSnap.data() : null,
    dateStr
  );
  if (opWindow.closed) {
    throw new HttpsError('failed-precondition', opWindow.reason);
  }
  if (startMinute < opWindow.openMinute || endMinute > opWindow.closeMinute) {
    throw new HttpsError('invalid-argument', 'OUTSIDE_BRANCH_HOURS');
  }

  // Enforce owner-managed public holidays & exceptional closures
  const blockingClosure = findBlockingClosure(
    closuresSnap.docs,
    requestedBranchId,
    dateStr,
    startMinute,
    endMinute
  );
  if (blockingClosure) {
    throw new HttpsError('failed-precondition', 'BRANCH_CLOSED');
  }

  // Enforce time-bound barber unavailability (auto-expires & respects early return)
  const startUtcMs = appointmentToUtcMs(dateStr, startMinute)!;
  const endUtcMs = startUtcMs + totalDuration * 60 * 1000;
  if (isBarberUnavailableForWindow(barberAvailSnap.exists ? barberAvailSnap.data() : null, startUtcMs, endUtcMs, nowPre)) {
    throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE_WINDOW');
  }

  // Optional server-side coupon lookup
  let couponRef: FirebaseFirestore.DocumentReference | null = null;
  if (couponCode) {
    const cSnap = await db.collection('coupons').where('code', '==', couponCode).where('isActive', '==', true).limit(1).get();
    if (cSnap.empty) {
      throw new HttpsError('invalid-argument', 'INVALID_COUPON');
    }
    couponRef = cSnap.docs[0].ref;
  }

  const rawReqId = typeof payload.clientRequestId === 'string' ? payload.clientRequestId.trim() : '';
  const safeReqId = rawReqId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const bookingId = safeReqId ? `req_${callerUid}_${safeReqId}` : db.collection('bookings').doc().id;

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const slotDocRef = db.doc(`barberSlots/${barberUid}_${dateStr}`);

  return await db.runTransaction(async (tx) => {
    const existingBookingSnap = await tx.get(bookingRef);
    if (existingBookingSnap.exists) {
      const existingData = existingBookingSnap.data()!;
      if (existingData.userId !== callerUid) {
        throw new HttpsError('permission-denied', 'Request ID collision.');
      }
      return { booking: existingData, idempotent: true };
    }

    const now = Date.now();
    const holdExpiresAt = now + PENDING_HOLD_DURATION_MS;

    const slotSnap = await tx.get(slotDocRef);
    const couponSnap = couponRef ? await tx.get(couponRef) : null;

    const rawReservations: SlotReservation[] =
      slotSnap.exists && Array.isArray(slotSnap.data()?.reservations)
        ? (slotSnap.data()!.reservations as SlotReservation[])
        : [];
    const activeReservations = pruneActiveReservations(rawReservations, now);

    const hasConflict = activeReservations.some((r) =>
      intervalsOverlap(startMinute, endMinute, r.startMinute, r.endMinute)
    );
    if (hasConflict) {
      throw new HttpsError('already-exists', 'SLOT_TAKEN');
    }

    // Apply validated coupon atomically if provided
    let discountAmount = 0;
    if (couponRef && couponSnap) {
      if (!couponSnap.exists || couponSnap.data()?.isActive !== true) {
        throw new HttpsError('invalid-argument', 'INVALID_COUPON');
      }
      const c = couponSnap.data()!;
      if (c.branchId && c.branchId !== requestedBranchId) {
        throw new HttpsError('invalid-argument', 'COUPON_WRONG_BRANCH');
      }
      const todayIso = getIstanbulDateString(now);
      if (typeof c.validFrom === 'string' && todayIso < c.validFrom) {
        throw new HttpsError('failed-precondition', 'COUPON_NOT_ACTIVE_YET');
      }
      if (typeof c.validTo === 'string' && todayIso > c.validTo) {
        throw new HttpsError('failed-precondition', 'COUPON_EXPIRED');
      }
      const usedCount = typeof c.usedCount === 'number' ? c.usedCount : 0;
      if (typeof c.usageLimit === 'number' && usedCount >= c.usageLimit) {
        throw new HttpsError('failed-precondition', 'COUPON_LIMIT_REACHED');
      }
      if (typeof c.minAmount === 'number' && baseAmount < c.minAmount) {
        throw new HttpsError('failed-precondition', 'COUPON_MIN_AMOUNT_NOT_MET');
      }
      if (c.discountType === 'percentage') {
        discountAmount = Math.round((baseAmount * Number(c.discountValue || 0)) / 100);
        if (typeof c.maxDiscount === 'number' && discountAmount > c.maxDiscount) {
          discountAmount = c.maxDiscount;
        }
      } else {
        discountAmount = Number(c.discountValue || 0);
      }
      discountAmount = Math.max(0, Math.min(baseAmount, discountAmount));
      tx.update(couponRef, { usedCount: usedCount + 1 });
    }

    const finalAmount = Math.max(0, baseAmount - discountAmount);

    const newBooking = {
      id: bookingId,
      userId: callerUid,
      userName: customerName,
      barberId: barberName,
      barberUid,
      barberName,
      branchId: requestedBranchId,
      branchName: requestedBranchId,
      service: serviceNames.join(' + '),
      serviceIds: uniqueServiceIds,
      date: dateStr,
      time: timeStr,
      startMinute,
      endMinute,
      startUtcMs,
      endUtcMs,
      durationMinutes: totalDuration,
      status: 'Pending' as const,
      holdExpiresAt,
      paymentMethod,
      paymentStatus: 'unverified' as const,
      receiptUrl,
      amount: finalAmount,
      ...(discountAmount > 0 ? { originalAmount: baseAmount, discountAmount, couponCode } : {}),
      rescheduleCount: 0,
      createdAt: now,
      ...(safeReqId ? { clientRequestId: safeReqId } : {}),
    };

    const nextReservations: SlotReservation[] = [
      ...activeReservations,
      {
        bookingId,
        startMinute,
        endMinute,
        time: timeStr,
        holdExpiresAt,
      },
    ];

    tx.set(bookingRef, newBooking);
    tx.set(
      slotDocRef,
      {
        barberUid,
        branchId: requestedBranchId,
        date: dateStr,
        reservations: nextReservations,
        updatedAt: now,
      },
      { merge: true }
    );

    return { booking: newBooking, idempotent: false };
  });
});

/**
 * Trusted staff/owner booking cancellation and atomic slot release.
 * Customers MUST use `requestBookingCancellation` (30-minute barber-first escalation workflow).
 * If booking was prepaid, creates a manual refund obligation (`status: 'due'`), never an automatic refund.
 */
export const cancelBooking = onCall<CancelBookingPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const bookingId = typeof request.data?.bookingId === 'string' ? request.data.bookingId.trim() : '';
  if (!bookingId) {
    throw new HttpsError('invalid-argument', 'bookingId is required.');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;

  const db = admin.firestore();
  const callerUserSnap = await db.doc(`users/${callerUid}`).get();
  if (callerUserSnap.exists && callerUserSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const callerName =
    callerUserSnap.exists && typeof callerUserSnap.data()?.name === 'string'
      ? callerUserSnap.data()!.name.trim()
      : '';

  const bookingRef = db.doc(`bookings/${bookingId}`);

  return await db.runTransaction(async (tx) => {
    const bookingSnap = await tx.get(bookingRef);
    if (!bookingSnap.exists) {
      throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    }

    const booking = bookingSnap.data()!;
    const bookingBranch = booking.branchId || booking.branchName;
    const isOwner = callerRole === 'owner';
    const isBranchManager =
      (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === bookingBranch;
    const isAssignedBarber = isAssignedBarberForBooking(
      callerRole,
      callerBranch,
      callerUid,
      callerName,
      booking,
      bookingBranch
    );
    const isStaff = isOwner || isBranchManager || isAssignedBarber;
    const isCustomerOwner = booking.userId === callerUid;

    if (!isStaff) {
      if (isCustomerOwner) {
        throw new HttpsError(
          'failed-precondition',
          'USE_CANCELLATION_REQUEST'
        );
      }
      throw new HttpsError('permission-denied', 'Not authorized to cancel this booking.');
    }

    const barberUid = typeof booking.barberUid === 'string' ? booking.barberUid : '';
    const dateStr = typeof booking.date === 'string' ? booking.date : '';
    const now = Date.now();

    const slotDocRef = barberUid && dateStr ? db.doc(`barberSlots/${barberUid}_${dateStr}`) : null;
    const slotSnap = slotDocRef ? await tx.get(slotDocRef) : null;

    const alreadyCancelled = booking.status === 'Rejected';
    if (booking.status === 'Completed') {
      throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_COMPLETED');
    }
    const rawReason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 500) : '';

    if (!alreadyCancelled) {
      const refundObs = buildRefundObligationIfPrepaid(
        db,
        bookingId,
        booking,
        rawReason || 'Cancelled by staff',
        now
      );
      tx.update(bookingRef, {
        status: 'Rejected',
        holdExpiresAt: null,
        cancelledAt: now,
        cancelledBy: callerUid,
        ...(rawReason ? { cancellationReason: rawReason } : {}),
        ...(refundObs ? { refundStatus: 'due', refundDueAmount: refundObs.refundDoc.amountDue } : {}),
      });
      if (refundObs) {
        tx.set(refundObs.refundRef, refundObs.refundDoc, { merge: true });
      }
    }

    if (slotDocRef && slotSnap && slotSnap.exists) {
      const currentRes: SlotReservation[] = Array.isArray(slotSnap.data()?.reservations)
        ? (slotSnap.data()!.reservations as SlotReservation[])
        : [];
      const filtered = currentRes.filter((r) => r.bookingId !== bookingId);
      if (filtered.length !== currentRes.length) {
        tx.update(slotDocRef, {
          reservations: filtered,
          updatedAt: now,
        });
      }
    }

    return {
      ok: true,
      bookingId,
      alreadyCancelled,
    };
  });
});

/**
 * Trusted server-side walk-in / staff-created booking callable.
 * Enforces: shared branch catalog pricing, 4-day advance window, Sunday closure,
 * branch operating hours, barber unavailability, branch closures, and atomic `barberSlots`.
 */
export const createStaffBooking = onCall<CreateStaffBookingPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;
  const payload = request.data || ({} as CreateStaffBookingPayload);

  const barberUid = typeof payload.barberUid === 'string' ? payload.barberUid.trim() : '';
  if (!barberUid) {
    throw new HttpsError('invalid-argument', 'INVALID_BARBER');
  }
  if (!isValidBranchId(payload.branchId)) {
    throw new HttpsError('invalid-argument', 'INVALID_BRANCH');
  }
  const requestedBranchId = payload.branchId.trim();

  const isOwner = callerRole === 'owner';
  const isBranchManager =
    (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === requestedBranchId;
  const isSelfBarber =
    callerRole === 'barber' && callerBranch === requestedBranchId && barberUid === callerUid;

  if (!isOwner && !isBranchManager && !isSelfBarber) {
    throw new HttpsError('permission-denied', 'Not authorized to create a walk-in booking for this barber/branch.');
  }

  const customerName = typeof payload.customerName === 'string' ? payload.customerName.trim().slice(0, 100) : '';
  if (!customerName) {
    throw new HttpsError('invalid-argument', 'INVALID_CUSTOMER_NAME');
  }
  const customerPhone = typeof payload.customerPhone === 'string' ? payload.customerPhone.trim().slice(0, 20) : '';

  if (!Array.isArray(payload.serviceIds) || payload.serviceIds.length === 0) {
    throw new HttpsError('invalid-argument', 'INVALID_SERVICE');
  }
  const uniqueServiceIds = Array.from(
    new Set(
      payload.serviceIds
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
    )
  );
  if (uniqueServiceIds.length === 0) {
    throw new HttpsError('invalid-argument', 'INVALID_SERVICE');
  }

  const dateStr = typeof payload.date === 'string' ? payload.date.trim() : '';
  const timeStr = typeof payload.time === 'string' ? payload.time.trim() : '';
  if (!parseIsoDate(dateStr)) {
    throw new HttpsError('invalid-argument', 'INVALID_DATE');
  }
  if (isSundayDate(dateStr)) {
    throw new HttpsError('failed-precondition', 'SALON_CLOSED_SUNDAY');
  }
  const nowPre = Date.now();
  if (isBeyondMaxAdvanceWindow(dateStr, nowPre)) {
    throw new HttpsError('failed-precondition', 'ADVANCE_LIMIT_EXCEEDED');
  }
  const startMinute = parseTimeToMinutes(timeStr);
  if (startMinute === null) {
    throw new HttpsError('invalid-argument', 'INVALID_TIME');
  }
  if (isAppointmentInPast(dateStr, startMinute, nowPre)) {
    throw new HttpsError('failed-precondition', 'PAST_BOOKING');
  }

  const db = admin.firestore();

  const [callerSnap, barberSnap, branchSettingsSnap, barberAvailSnap, closuresSnap] = await Promise.all([
    db.doc(`users/${callerUid}`).get(),
    db.doc(`users/${barberUid}`).get(),
    db.doc(`branchSettings/${requestedBranchId}`).get(),
    db.doc(`barberAvailability/${barberUid}`).get(),
    db.collection('branchClosures').where('date', '==', dateStr).get(),
  ]);

  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }

  if (!barberSnap.exists) {
    throw new HttpsError('not-found', 'INVALID_BARBER');
  }
  const barberData = barberSnap.data()!;
  if (barberData.role !== 'barber' || barberData.disabled === true) {
    throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE');
  }
  if (!isValidBranchId(barberData.branchId) || barberData.branchId.trim() !== requestedBranchId) {
    throw new HttpsError('failed-precondition', 'BRANCH_MISMATCH');
  }
  const barberName = (typeof barberData.name === 'string' && barberData.name.trim()) || 'Barber';

  const { totalAmount, totalDuration, serviceNames } = await resolveAuthoritativeBranchServices(
    db,
    requestedBranchId,
    uniqueServiceIds
  );

  const endMinute = startMinute + totalDuration;

  const opWindow = resolveBranchOperatingWindow(
    branchSettingsSnap.exists ? branchSettingsSnap.data() : null,
    dateStr
  );
  if (opWindow.closed) {
    throw new HttpsError('failed-precondition', opWindow.reason);
  }
  if (startMinute < opWindow.openMinute || endMinute > opWindow.closeMinute) {
    throw new HttpsError('invalid-argument', 'OUTSIDE_BRANCH_HOURS');
  }

  const blockingClosure = findBlockingClosure(
    closuresSnap.docs,
    requestedBranchId,
    dateStr,
    startMinute,
    endMinute
  );
  if (blockingClosure) {
    throw new HttpsError('failed-precondition', 'BRANCH_CLOSED');
  }

  const startUtcMs = appointmentToUtcMs(dateStr, startMinute)!;
  const endUtcMs = startUtcMs + totalDuration * 60 * 1000;
  if (isBarberUnavailableForWindow(barberAvailSnap.exists ? barberAvailSnap.data() : null, startUtcMs, endUtcMs, nowPre)) {
    throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE_WINDOW');
  }

  const paymentMethod = payload.paymentMethod === 'transfer' ? 'transfer' : 'salon';
  const rawReqId = typeof payload.clientRequestId === 'string' ? payload.clientRequestId.trim() : '';
  const safeReqId = rawReqId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const bookingId = safeReqId ? `staffreq_${callerUid}_${safeReqId}` : db.collection('bookings').doc().id;

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const slotDocRef = db.doc(`barberSlots/${barberUid}_${dateStr}`);

  return await db.runTransaction(async (tx) => {
    const existingBookingSnap = await tx.get(bookingRef);
    if (existingBookingSnap.exists) {
      const existingData = existingBookingSnap.data()!;
      if (existingData.createdByStaffUid !== callerUid) {
        throw new HttpsError('permission-denied', 'Request ID collision.');
      }
      return { booking: existingData, idempotent: true };
    }

    const now = Date.now();
    const slotSnap = await tx.get(slotDocRef);
    const rawReservations: SlotReservation[] =
      slotSnap.exists && Array.isArray(slotSnap.data()?.reservations)
        ? (slotSnap.data()!.reservations as SlotReservation[])
        : [];
    const activeReservations = pruneActiveReservations(rawReservations, now);

    const hasConflict = activeReservations.some((r) =>
      intervalsOverlap(startMinute, endMinute, r.startMinute, r.endMinute)
    );
    if (hasConflict) {
      throw new HttpsError('already-exists', 'SLOT_TAKEN');
    }

    const newBooking = {
      id: bookingId,
      userId: 'walk-in',
      userName: customerName,
      userPhone: customerPhone,
      customerPhone,
      barberId: barberName,
      barberUid,
      barberName,
      branchId: requestedBranchId,
      branchName: requestedBranchId,
      service: serviceNames.join(' + '),
      serviceIds: uniqueServiceIds,
      date: dateStr,
      time: timeStr,
      startMinute,
      endMinute,
      startUtcMs,
      endUtcMs,
      durationMinutes: totalDuration,
      status: 'Approved' as const,
      holdExpiresAt: null,
      paymentMethod,
      paymentStatus: paymentMethod === 'transfer' ? ('unverified' as const) : ('verified' as const),
      amount: totalAmount,
      rescheduleCount: 0,
      isWalkIn: true,
      createdByStaffUid: callerUid,
      createdByStaffRole: callerRole,
      createdAt: now,
      ...(safeReqId ? { clientRequestId: safeReqId } : {}),
    };

    const nextReservations: SlotReservation[] = [
      ...activeReservations,
      {
        bookingId,
        startMinute,
        endMinute,
        time: timeStr,
        holdExpiresAt: null,
      },
    ];

    tx.set(bookingRef, newBooking);
    tx.set(
      slotDocRef,
      {
        barberUid,
        branchId: requestedBranchId,
        date: dateStr,
        reservations: nextReservations,
        updatedAt: now,
      },
      { merge: true }
    );

    return { booking: newBooking, idempotent: false };
  });
});

/**
 * Trusted server-side booking status, completion, and payment verification callable.
 * Supports `approve`, `reject` (releases slot + creates refund obligation if prepaid),
 * `verify_payment`, and `complete`.
 */
export const updateBookingStatus = onCall<UpdateBookingStatusPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const bookingId = typeof request.data?.bookingId === 'string' ? request.data.bookingId.trim() : '';
  const action = request.data?.action;
  if (!bookingId) {
    throw new HttpsError('invalid-argument', 'bookingId is required.');
  }
  if (action !== 'approve' && action !== 'reject' && action !== 'verify_payment' && action !== 'complete') {
    throw new HttpsError('invalid-argument', 'INVALID_ACTION');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;
  const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 500) : '';

  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const callerName =
    callerSnap.exists && typeof callerSnap.data()?.name === 'string' ? callerSnap.data()!.name.trim() : '';

  const bookingRef = db.doc(`bookings/${bookingId}`);

  return await db.runTransaction(async (tx) => {
    const bookingSnap = await tx.get(bookingRef);
    if (!bookingSnap.exists) {
      throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    }

    const booking = bookingSnap.data()!;
    const bookingBranch = booking.branchId || booking.branchName;
    const isOwner = callerRole === 'owner';
    const isBranchManager =
      (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === bookingBranch;
    const isAssignedBarber = isAssignedBarberForBooking(
      callerRole,
      callerBranch,
      callerUid,
      callerName,
      booking,
      bookingBranch
    );

    if (!isOwner && !isBranchManager && !isAssignedBarber) {
      throw new HttpsError('permission-denied', 'Only authorized branch staff or owner may update booking status.');
    }

    const barberUid = typeof booking.barberUid === 'string' ? booking.barberUid : '';
    const dateStr = typeof booking.date === 'string' ? booking.date : '';
    const slotDocRef = barberUid && dateStr ? db.doc(`barberSlots/${barberUid}_${dateStr}`) : null;
    const slotSnap = slotDocRef ? await tx.get(slotDocRef) : null;
    const now = Date.now();

    if (action === 'verify_payment') {
      if (booking.status === 'Rejected') {
        throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_REJECTED');
      }
      tx.update(bookingRef, {
        paymentStatus: 'verified',
        paymentVerifiedAt: now,
        paymentVerifiedBy: callerUid,
      });
      return { ok: true, bookingId, action, paymentStatus: 'verified' };
    }

    if (action === 'complete') {
      if (booking.status !== 'Approved' && booking.status !== 'Completed') {
        throw new HttpsError('failed-precondition', 'BOOKING_MUST_BE_APPROVED_TO_COMPLETE');
      }
      tx.update(bookingRef, {
        status: 'Completed',
        completedAt: now,
        completedBy: callerUid,
      });
      return { ok: true, bookingId, action, status: 'Completed' };
    }

    if (action === 'approve') {
      if (booking.status === 'Rejected') {
        throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_REJECTED');
      }
      if (booking.status === 'Completed') {
        throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_COMPLETED');
      }

      if (slotDocRef && typeof booking.startMinute === 'number' && typeof booking.endMinute === 'number') {
        const rawReservations: SlotReservation[] =
          slotSnap && slotSnap.exists && Array.isArray(slotSnap.data()?.reservations)
            ? (slotSnap.data()!.reservations as SlotReservation[])
            : [];
        const activeOthers = pruneActiveReservations(rawReservations, now).filter((r) => r.bookingId !== bookingId);
        const hasConflict = activeOthers.some((r) =>
          intervalsOverlap(booking.startMinute, booking.endMinute, r.startMinute, r.endMinute)
        );
        if (hasConflict) {
          throw new HttpsError('already-exists', 'SLOT_TAKEN');
        }

        const nextReservations: SlotReservation[] = [
          ...activeOthers,
          {
            bookingId,
            startMinute: booking.startMinute,
            endMinute: booking.endMinute,
            time: typeof booking.time === 'string' ? booking.time : '',
            holdExpiresAt: null,
          },
        ];
        tx.set(
          slotDocRef,
          {
            barberUid,
            branchId: bookingBranch,
            date: dateStr,
            reservations: nextReservations,
            updatedAt: now,
          },
          { merge: true }
        );
      }

      tx.update(bookingRef, {
        status: 'Approved',
        holdExpiresAt: null,
        approvedAt: now,
        approvedBy: callerUid,
      });
      return { ok: true, bookingId, action, status: 'Approved' };
    }

    // action === 'reject'
    if (booking.status === 'Completed') {
      throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_COMPLETED');
    }
    const refundObs = buildRefundObligationIfPrepaid(db, bookingId, booking, reason || 'Rejected by staff', now);
    tx.update(bookingRef, {
      status: 'Rejected',
      holdExpiresAt: null,
      rejectionReason: reason || 'Rejected by staff',
      rejectedAt: now,
      rejectedBy: callerUid,
      ...(refundObs ? { refundStatus: 'due', refundDueAmount: refundObs.refundDoc.amountDue } : {}),
    });
    if (refundObs) {
      tx.set(refundObs.refundRef, refundObs.refundDoc, { merge: true });
    }

    if (slotDocRef && slotSnap && slotSnap.exists) {
      const rawReservations: SlotReservation[] = Array.isArray(slotSnap.data()?.reservations)
        ? (slotSnap.data()!.reservations as SlotReservation[])
        : [];
      const filtered = rawReservations.filter((r) => r.bookingId !== bookingId);
      if (filtered.length !== rawReservations.length) {
        tx.update(slotDocRef, {
          reservations: filtered,
          updatedAt: now,
        });
      }
    }

    return { ok: true, bookingId, action, status: 'Rejected' };
  });
});

/**
 * Trusted server-side booking rescheduling callable.
 * Enforces: 4-day advance window, Sunday closure, branch operating hours, barber unavailability,
 * owner branch closures, active barber check, customer 1x & >=1h limits, unlimited staff reschedules,
 * and staff-proposed alternatives retaining original slot until customer confirms.
 */
export const rescheduleBooking = onCall<RescheduleBookingPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const payload = request.data || ({} as RescheduleBookingPayload);
  const bookingId = typeof payload.bookingId === 'string' ? payload.bookingId.trim() : '';
  if (!bookingId) {
    throw new HttpsError('invalid-argument', 'bookingId is required.');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;
  const proposeAlternative = payload.proposeAlternative === true;
  const confirmAlternative = payload.confirmAlternative === true;
  const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 500) : '';

  if (proposeAlternative && confirmAlternative) {
    throw new HttpsError('invalid-argument', 'Cannot both propose and confirm an alternative simultaneously.');
  }

  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const callerName =
    callerSnap.exists && typeof callerSnap.data()?.name === 'string' ? callerSnap.data()!.name.trim() : '';

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const preBookingSnap = await bookingRef.get();
  if (!preBookingSnap.exists) {
    throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
  }
  const preBooking = preBookingSnap.data()!;
  const preBranch = preBooking.branchId || preBooking.branchName;
  const preBarberUid = typeof preBooking.barberUid === 'string' ? preBooking.barberUid : '';

  // Determine target date for pre-transaction branch settings / closures / barber checks
  const targetDateForChecks = confirmAlternative
    ? typeof preBooking.proposedReschedule?.date === 'string'
      ? preBooking.proposedReschedule.date.trim()
      : ''
    : typeof payload.newDate === 'string'
      ? payload.newDate.trim()
      : '';

  const [barberSnap, branchSettingsSnap, barberAvailSnap, closuresSnap, blockSnap] = await Promise.all([
    preBarberUid ? db.doc(`users/${preBarberUid}`).get() : Promise.resolve(null),
    preBranch ? db.doc(`branchSettings/${preBranch}`).get() : Promise.resolve(null),
    preBarberUid ? db.doc(`barberAvailability/${preBarberUid}`).get() : Promise.resolve(null),
    targetDateForChecks ? db.collection('branchClosures').where('date', '==', targetDateForChecks).get() : Promise.resolve(null),
    preBarberUid && preBooking.userId === callerUid ? db.doc(`barberBlocks/${preBarberUid}_${callerUid}`).get() : Promise.resolve(null),
  ]);

  if (barberSnap) {
    if (!barberSnap.exists || barberSnap.data()?.role !== 'barber' || barberSnap.data()?.disabled === true) {
      throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE');
    }
    if (barberSnap.data()?.branchId !== preBranch) {
      throw new HttpsError('failed-precondition', 'BRANCH_MISMATCH');
    }
  }

  return await db.runTransaction(async (tx) => {
    const bookingSnap = await tx.get(bookingRef);
    if (!bookingSnap.exists) {
      throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    }

    const booking = bookingSnap.data()!;
    if (booking.status === 'Rejected' || booking.status === 'Completed') {
      throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_CLOSED');
    }

    const bookingBranch = booking.branchId || booking.branchName;
    const isOwner = callerRole === 'owner';
    const isBranchManager =
      (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === bookingBranch;
    const isAssignedBarber = isAssignedBarberForBooking(
      callerRole,
      callerBranch,
      callerUid,
      callerName,
      booking,
      bookingBranch
    );
    const isStaff = isOwner || isBranchManager || isAssignedBarber;
    const isCustomerOwner = booking.userId === callerUid;

    if (!isStaff && !isCustomerOwner) {
      throw new HttpsError('permission-denied', 'Not authorized to reschedule this booking.');
    }

    const now = Date.now();
    const barberUid = typeof booking.barberUid === 'string' ? booking.barberUid : '';
    const oldDate = typeof booking.date === 'string' ? booking.date : '';
    const durationMinutes =
      typeof booking.durationMinutes === 'number' && booking.durationMinutes > 0
        ? Math.round(booking.durationMinutes)
        : DEFAULT_SERVICE_DURATION_MINUTES;

    const validateTargetSlot = (tDate: string, tTime: string): { startMinute: number; endMinute: number; startUtcMs: number; endUtcMs: number } => {
      if (!parseIsoDate(tDate)) throw new HttpsError('invalid-argument', 'INVALID_DATE');
      if (isSundayDate(tDate)) throw new HttpsError('failed-precondition', 'SALON_CLOSED_SUNDAY');
      if (isBeyondMaxAdvanceWindow(tDate, now)) throw new HttpsError('failed-precondition', 'ADVANCE_LIMIT_EXCEEDED');
      const sMin = parseTimeToMinutes(tTime);
      if (sMin === null) throw new HttpsError('invalid-argument', 'INVALID_TIME');
      const eMin = sMin + durationMinutes;
      const opWin = resolveBranchOperatingWindow(
        branchSettingsSnap && branchSettingsSnap.exists ? branchSettingsSnap.data() : null,
        tDate
      );
      if (opWin.closed) throw new HttpsError('failed-precondition', opWin.reason);
      if (sMin < opWin.openMinute || eMin > opWin.closeMinute) {
        throw new HttpsError('invalid-argument', 'OUTSIDE_BRANCH_HOURS');
      }
      if (isAppointmentInPast(tDate, sMin, now)) throw new HttpsError('failed-precondition', 'PAST_BOOKING');
      if (closuresSnap && findBlockingClosure(closuresSnap.docs, bookingBranch, tDate, sMin, eMin)) {
        throw new HttpsError('failed-precondition', 'BRANCH_CLOSED');
      }
      const sUtc = appointmentToUtcMs(tDate, sMin)!;
      const eUtc = sUtc + durationMinutes * 60 * 1000;
      if (isBarberUnavailableForWindow(barberAvailSnap && barberAvailSnap.exists ? barberAvailSnap.data() : null, sUtc, eUtc, now)) {
        throw new HttpsError('failed-precondition', 'BARBER_UNAVAILABLE_WINDOW');
      }
      return { startMinute: sMin, endMinute: eMin, startUtcMs: sUtc, endUtcMs: eUtc };
    };

    // Mode A: Customer (or owner) confirming a staff-proposed alternative
    if (confirmAlternative) {
      if (!isCustomerOwner && !isOwner) {
        throw new HttpsError('permission-denied', 'Only the booking customer or owner can confirm an alternative time.');
      }
      if (booking.rating !== undefined && booking.rating !== null) {
        throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_COMPLETED');
      }
      const origStartMin = typeof booking.startMinute === 'number' ? booking.startMinute : parseTimeToMinutes(booking.time || '');
      if (oldDate && origStartMin !== null && isAppointmentInPast(oldDate, origStartMin, now)) {
        throw new HttpsError('failed-precondition', 'PAST_BOOKING');
      }
      const proposed = booking.proposedReschedule;
      if (!proposed || proposed.status !== 'pending') {
        throw new HttpsError('failed-precondition', 'NO_PENDING_PROPOSAL');
      }

      const targetDate = typeof proposed.date === 'string' ? proposed.date.trim() : '';
      const targetTime = typeof proposed.time === 'string' ? proposed.time.trim() : '';
      const { startMinute: targetStartMinute, endMinute: targetEndMinute, startUtcMs, endUtcMs } =
        validateTargetSlot(targetDate, targetTime);

      const sameDay = oldDate === targetDate;
      const oldSlotRef = barberUid && oldDate ? db.doc(`barberSlots/${barberUid}_${oldDate}`) : null;
      const newSlotRef = barberUid ? db.doc(`barberSlots/${barberUid}_${targetDate}`) : null;

      const oldSlotSnap = oldSlotRef ? await tx.get(oldSlotRef) : null;
      const newSlotSnap = newSlotRef && !sameDay ? await tx.get(newSlotRef) : oldSlotSnap;

      const holdExpiresAt =
        booking.status === 'Pending'
          ? typeof booking.holdExpiresAt === 'number' && booking.holdExpiresAt > now
            ? booking.holdExpiresAt
            : now + PENDING_HOLD_DURATION_MS
          : null;

      if (newSlotRef) {
        const rawTargetRes: SlotReservation[] =
          newSlotSnap && newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.reservations)
            ? (newSlotSnap.data()!.reservations as SlotReservation[])
            : [];
        const activeTargetOthers = pruneActiveReservations(rawTargetRes, now).filter(
          (r) => r.bookingId !== bookingId
        );
        const hasConflict = activeTargetOthers.some((r) =>
          intervalsOverlap(targetStartMinute, targetEndMinute, r.startMinute, r.endMinute)
        );
        if (hasConflict) {
          throw new HttpsError('already-exists', 'SLOT_TAKEN');
        }

        if (oldSlotRef && !sameDay && oldSlotSnap && oldSlotSnap.exists) {
          const oldRes: SlotReservation[] = Array.isArray(oldSlotSnap.data()?.reservations)
            ? (oldSlotSnap.data()!.reservations as SlotReservation[])
            : [];
          tx.update(oldSlotRef, {
            reservations: oldRes.filter((r) => r.bookingId !== bookingId),
            updatedAt: now,
          });
        }

        tx.set(
          newSlotRef,
          {
            barberUid,
            branchId: bookingBranch,
            date: targetDate,
            reservations: [
              ...activeTargetOthers,
              {
                bookingId,
                startMinute: targetStartMinute,
                endMinute: targetEndMinute,
                time: targetTime,
                holdExpiresAt,
              },
            ],
            updatedAt: now,
          },
          { merge: true }
        );
      }

      tx.update(bookingRef, {
        date: targetDate,
        time: targetTime,
        startMinute: targetStartMinute,
        endMinute: targetEndMinute,
        startUtcMs,
        endUtcMs,
        holdExpiresAt,
        proposedReschedule: {
          ...proposed,
          status: 'accepted',
          confirmedAt: now,
        },
        lastRescheduledAt: now,
        lastRescheduledBy: callerUid,
      });

      return { ok: true, bookingId, mode: 'confirmed_alternative', date: targetDate, time: targetTime };
    }

    const newDate = typeof payload.newDate === 'string' ? payload.newDate.trim() : '';
    const newTime = typeof payload.newTime === 'string' ? payload.newTime.trim() : '';
    const { startMinute: newStartMinute, endMinute: newEndMinute, startUtcMs, endUtcMs } =
      validateTargetSlot(newDate, newTime);

    // Mode B: Staff proposing an alternative time (original booking & slot remain untouched!)
    if (proposeAlternative) {
      if (!isStaff) {
        throw new HttpsError('permission-denied', 'Only staff or owner can propose an alternative time.');
      }

      if (barberUid) {
        const targetSlotRef = db.doc(`barberSlots/${barberUid}_${newDate}`);
        const targetSlotSnap = await tx.get(targetSlotRef);
        const rawTargetRes: SlotReservation[] =
          targetSlotSnap.exists && Array.isArray(targetSlotSnap.data()?.reservations)
            ? (targetSlotSnap.data()!.reservations as SlotReservation[])
            : [];
        const activeTargetOthers = pruneActiveReservations(rawTargetRes, now).filter(
          (r) => r.bookingId !== bookingId
        );
        const hasConflict = activeTargetOthers.some((r) =>
          intervalsOverlap(newStartMinute, newEndMinute, r.startMinute, r.endMinute)
        );
        if (hasConflict) {
          throw new HttpsError('already-exists', 'SLOT_TAKEN');
        }
      }

      const proposedReschedule = {
        date: newDate,
        time: newTime,
        startMinute: newStartMinute,
        endMinute: newEndMinute,
        proposedBy: callerUid,
        proposedAt: now,
        reason,
        status: 'pending' as const,
      };

      tx.update(bookingRef, { proposedReschedule });
      return { ok: true, bookingId, mode: 'proposed_alternative', proposedReschedule };
    }

    // Mode C: Direct reschedule
    const isCustomerDirectReschedule = !isStaff && isCustomerOwner;
    const isHoldExpired =
      booking.status === 'Pending' &&
      typeof booking.holdExpiresAt === 'number' &&
      booking.holdExpiresAt <= now;

    if (isCustomerDirectReschedule) {
      if (blockSnap && blockSnap.exists) {
        throw new HttpsError('permission-denied', 'BARBER_BLOCKED_CUSTOMER');
      }
      if (isHoldExpired) {
        throw new HttpsError('failed-precondition', 'HOLD_EXPIRED');
      }
      const currentRescheduleCount =
        typeof booking.rescheduleCount === 'number' && Number.isFinite(booking.rescheduleCount)
          ? booking.rescheduleCount
          : 0;
      if (currentRescheduleCount >= 1) {
        throw new HttpsError('failed-precondition', 'RESCHEDULE_LIMIT_REACHED');
      }

      const currentStartMinute =
        typeof booking.startMinute === 'number'
          ? booking.startMinute
          : parseTimeToMinutes(typeof booking.time === 'string' ? booking.time : '');
      const currentSlotUtcMs =
        oldDate && currentStartMinute !== null ? appointmentToUtcMs(oldDate, currentStartMinute) : null;
      if (currentSlotUtcMs === null) {
        throw new HttpsError('failed-precondition', 'INVALID_DATE');
      }
      if (currentSlotUtcMs - now < CUSTOMER_RESCHEDULE_MIN_LEAD_MS) {
        throw new HttpsError('failed-precondition', 'RESCHEDULE_TOO_LATE');
      }
    }

    const sameDay = oldDate === newDate;
    const oldSlotRef = barberUid && oldDate ? db.doc(`barberSlots/${barberUid}_${oldDate}`) : null;
    const newSlotRef = barberUid ? db.doc(`barberSlots/${barberUid}_${newDate}`) : null;

    const oldSlotSnap = oldSlotRef ? await tx.get(oldSlotRef) : null;
    const newSlotSnap = newSlotRef && !sameDay ? await tx.get(newSlotRef) : oldSlotSnap;

    const holdExpiresAt =
      booking.status === 'Pending'
        ? typeof booking.holdExpiresAt === 'number' && booking.holdExpiresAt > now
          ? booking.holdExpiresAt
          : now + PENDING_HOLD_DURATION_MS
        : null;

    if (newSlotRef) {
      const rawTargetRes: SlotReservation[] =
        newSlotSnap && newSlotSnap.exists && Array.isArray(newSlotSnap.data()?.reservations)
          ? (newSlotSnap.data()!.reservations as SlotReservation[])
          : [];
      const activeTargetOthers = pruneActiveReservations(rawTargetRes, now).filter(
        (r) => r.bookingId !== bookingId
      );
      const hasConflict = activeTargetOthers.some((r) =>
        intervalsOverlap(newStartMinute, newEndMinute, r.startMinute, r.endMinute)
      );
      if (hasConflict) {
        throw new HttpsError('already-exists', 'SLOT_TAKEN');
      }

      if (oldSlotRef && !sameDay && oldSlotSnap && oldSlotSnap.exists) {
        const oldRes: SlotReservation[] = Array.isArray(oldSlotSnap.data()?.reservations)
          ? (oldSlotSnap.data()!.reservations as SlotReservation[])
          : [];
        tx.update(oldSlotRef, {
          reservations: oldRes.filter((r) => r.bookingId !== bookingId),
          updatedAt: now,
        });
      }

      tx.set(
        newSlotRef,
        {
          barberUid,
          branchId: bookingBranch,
          date: newDate,
          reservations: [
            ...activeTargetOthers,
            {
              bookingId,
              startMinute: newStartMinute,
              endMinute: newEndMinute,
              time: newTime,
              holdExpiresAt,
            },
          ],
          updatedAt: now,
        },
        { merge: true }
      );
    }

    const nextRescheduleCount = isCustomerDirectReschedule
      ? (typeof booking.rescheduleCount === 'number' ? booking.rescheduleCount : 0) + 1
      : typeof booking.rescheduleCount === 'number'
        ? booking.rescheduleCount
        : 0;

    tx.update(bookingRef, {
      date: newDate,
      time: newTime,
      startMinute: newStartMinute,
      endMinute: newEndMinute,
      startUtcMs,
      endUtcMs,
      holdExpiresAt,
      rescheduleCount: nextRescheduleCount,
      proposedReschedule: FieldValue.delete(),
      lastRescheduledAt: now,
      lastRescheduledBy: callerUid,
      ...(!isCustomerDirectReschedule ? { rescheduledByAdminAt: now } : {}),
    });

    return {
      ok: true,
      bookingId,
      mode: isCustomerDirectReschedule ? 'customer_reschedule' : 'staff_reschedule',
      date: newDate,
      time: newTime,
      rescheduleCount: nextRescheduleCount,
    };
  });
});
