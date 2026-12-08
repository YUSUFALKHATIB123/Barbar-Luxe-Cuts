import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  CANCELLATION_ESCALATION_MS,
  DEFAULT_SERVICE_DURATION_MINUTES,
  SlotReservation,
  appointmentToUtcMs,
  buildRefundObligationIfPrepaid,
  createPersistentNotification,
  intervalsOverlap,
  isAssignedBarberForBooking,
  isValidBranchId,
  parseIsoDate,
  parseTimeToMinutes,
} from './helpers';

interface SetBarberUnavailabilityPayload {
  returnEarly?: boolean;
  startUtcMs?: number;
  endUtcMs?: number;
  reason?: string;
}

interface ManageBranchClosurePayload {
  action: 'create' | 'update' | 'delete';
  closureId?: string;
  branchIds?: string[];
  date?: string; // YYYY-MM-DD
  isFullDay?: boolean;
  startTime?: string; // "09:00" or "9:00 AM"
  endTime?: string;
  title?: string;
  reason?: string;
  type?: 'holiday' | 'exceptional';
  simulateNotificationFailure?: boolean;
}

interface RequestCancellationPayload {
  bookingId: string;
  reason?: string;
}

interface RespondCancellationPayload {
  bookingId: string;
  decision: 'approve' | 'reject';
  reason?: string;
}

interface SetBarberCustomerBlockPayload {
  customerUid: string;
  barberUid?: string; // Optional for manager/owner; defaults to callerUid for barber
  blocked: boolean;
  reason?: string;
}

interface SubmitBookingReviewPayload {
  bookingId: string;
  rating: number;
  comment?: string;
}

interface RecordManualRefundPayload {
  refundId: string;
  amount: number;
  date: string; // YYYY-MM-DD
  method: string; // e.g. 'bank_transfer', 'cash'
  reference?: string;
  notes?: string;
}

/**
 * Barber sets a temporary time-bound unavailable period OR manually returns early.
 * - No manager approval required.
 * - Detects conflicting active bookings without silently cancelling or deleting them.
 */
export const setBarberUnavailability = onCall<SetBarberUnavailabilityPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;

  if (callerRole !== 'barber' || !isValidBranchId(callerBranch)) {
    throw new HttpsError('permission-denied', 'Only an active assigned barber can manage their own availability.');
  }

  const db = admin.firestore();
  const userSnap = await db.doc(`users/${callerUid}`).get();
  if (!userSnap.exists || userSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const barberName = (typeof userSnap.data()?.name === 'string' && userSnap.data()!.name.trim()) || 'Barber';
  const availRef = db.doc(`barberAvailability/${callerUid}`);
  const now = Date.now();
  const payload = request.data || {};

  if (payload.returnEarly === true) {
    await availRef.set(
      {
        barberId: callerUid,
        barberUid: callerUid,
        barberName,
        branchId: callerBranch,
        status: 'available',
        returnedEarlyAt: now,
        unavailableFrom: null,
        unavailableUntil: null,
        updatedAt: now,
      },
      { merge: true }
    );
    return { ok: true, status: 'available', returnedEarlyAt: now, conflicts: [] };
  }

  const startUtcMs = typeof payload.startUtcMs === 'number' && Number.isFinite(payload.startUtcMs)
    ? Math.round(payload.startUtcMs)
    : now;
  const endUtcMs = typeof payload.endUtcMs === 'number' && Number.isFinite(payload.endUtcMs)
    ? Math.round(payload.endUtcMs)
    : 0;
  const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 300) : '';

  if (endUtcMs <= startUtcMs || endUtcMs <= now) {
    throw new HttpsError('invalid-argument', 'INVALID_UNAVAILABILITY_WINDOW');
  }
  // Sanity cap: max 30 days
  if (endUtcMs - startUtcMs > 30 * 24 * 60 * 60 * 1000) {
    throw new HttpsError('invalid-argument', 'UNAVAILABILITY_WINDOW_TOO_LONG');
  }

  // Detect conflicting active bookings for this barber (do NOT silently cancel or delete them!)
  const bookingsSnap = await db
    .collection('bookings')
    .where('branchName', '==', callerBranch)
    .where('barberUid', '==', callerUid)
    .get();

  const conflicts: Array<{ bookingId: string; userName: string; date: string; time: string; status: string }> = [];
  for (const bDoc of bookingsSnap.docs) {
    const b = bDoc.data();
    if (b.status !== 'Pending' && b.status !== 'Approved') continue;
    const bStartMin = typeof b.startMinute === 'number' ? b.startMinute : parseTimeToMinutes(b.time || '');
    const bDur = typeof b.durationMinutes === 'number' && b.durationMinutes > 0 ? b.durationMinutes : DEFAULT_SERVICE_DURATION_MINUTES;
    if (bStartMin === null || typeof b.date !== 'string') continue;
    const bStartUtc = appointmentToUtcMs(b.date, bStartMin);
    if (bStartUtc === null) continue;
    const bEndUtc = bStartUtc + bDur * 60 * 1000;
    if (intervalsOverlap(startUtcMs, endUtcMs, bStartUtc, bEndUtc)) {
      conflicts.push({
        bookingId: bDoc.id,
        userName: typeof b.userName === 'string' ? b.userName : '',
        date: b.date,
        time: typeof b.time === 'string' ? b.time : '',
        status: b.status,
      });
    }
  }

  await availRef.set(
    {
      barberId: callerUid,
      barberUid: callerUid,
      barberName,
      branchId: callerBranch,
      status: 'unavailable',
      unavailableFrom: startUtcMs,
      unavailableUntil: endUtcMs,
      returnedEarlyAt: null,
      reason,
      updatedAt: now,
    },
    { merge: true }
  );

  return {
    ok: true,
    status: 'unavailable',
    unavailableFrom: startUtcMs,
    unavailableUntil: endUtcMs,
    conflicts,
  };
});

/**
 * Owner-managed official holidays and exceptional full-day / partial-day branch closures.
 * - Create: cancels overlapping bookings, releases slots, creates refund obligations for prepaid bookings,
 *   and enqueues persistent customer notifications (notification failure never reverses cancellation).
 * - Update / Delete: reopens slots without restoring previously cancelled bookings and without notifying customers.
 */
export const manageBranchClosure = onCall<ManageBranchClosurePayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }
  if (request.auth.token.role !== 'owner') {
    throw new HttpsError('permission-denied', 'Only the salon owner can manage holidays and branch closures.');
  }

  const db = admin.firestore();
  const callerUid = request.auth.uid;
  const payload = request.data || ({} as ManageBranchClosurePayload);
  const action = payload.action;
  const now = Date.now();

  if (action === 'delete') {
    const closureId = typeof payload.closureId === 'string' ? payload.closureId.trim() : '';
    if (!closureId) throw new HttpsError('invalid-argument', 'closureId is required.');
    await db.doc(`branchClosures/${closureId}`).delete();
    // Reopening does NOT restore cancelled bookings and does NOT send customer notifications
    return { ok: true, action: 'delete', closureId, cancelledCount: 0 };
  }

  const branchIds = Array.isArray(payload.branchIds)
    ? Array.from(new Set(payload.branchIds.filter((b): b is string => isValidBranchId(b)).map((b) => b.trim())))
    : [];
  if (branchIds.length === 0) {
    throw new HttpsError('invalid-argument', 'At least one valid branchId is required.');
  }

  const dateStr = typeof payload.date === 'string' ? payload.date.trim() : '';
  if (!parseIsoDate(dateStr)) {
    throw new HttpsError('invalid-argument', 'INVALID_DATE');
  }

  const isFullDay = payload.isFullDay !== false;
  let startMinute: number | null = null;
  let endMinute: number | null = null;
  if (!isFullDay) {
    startMinute = parseTimeToMinutes(typeof payload.startTime === 'string' ? payload.startTime : '');
    endMinute = parseTimeToMinutes(typeof payload.endTime === 'string' ? payload.endTime : '');
    if (startMinute === null || endMinute === null || startMinute >= endMinute) {
      throw new HttpsError('invalid-argument', 'INVALID_CLOSURE_TIME_RANGE');
    }
  }

  const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim().slice(0, 120) : 'Branch Closure';
  const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 500) : title;
  const closureType = payload.type === 'holiday' ? 'holiday' : 'exceptional';

  let closureId: string;
  if (action === 'update') {
    closureId = typeof payload.closureId === 'string' ? payload.closureId.trim() : '';
    if (!closureId) throw new HttpsError('invalid-argument', 'closureId is required.');
    const closureRef = db.doc(`branchClosures/${closureId}`);
    const existing = await closureRef.get();
    if (!existing.exists) throw new HttpsError('not-found', 'CLOSURE_NOT_FOUND');

    await closureRef.set(
      {
        id: closureId,
        branchIds,
        date: dateStr,
        isFullDay,
        startTime: isFullDay ? null : payload.startTime,
        endTime: isFullDay ? null : payload.endTime,
        startMinute,
        endMinute,
        title,
        reason,
        type: closureType,
        updatedAt: now,
        updatedBy: callerUid,
      },
      { merge: true }
    );
  } else if (action === 'create') {
    const closureRef = db.collection('branchClosures').doc();
    closureId = closureRef.id;
    await closureRef.set({
      id: closureId,
      branchIds,
      date: dateStr,
      isFullDay,
      startTime: isFullDay ? null : payload.startTime,
      endTime: isFullDay ? null : payload.endTime,
      startMinute,
      endMinute,
      title,
      reason,
      type: closureType,
      createdAt: now,
      createdBy: callerUid,
      updatedAt: now,
    });
  } else {
    throw new HttpsError('invalid-argument', 'INVALID_ACTION');
  }

  // Cancel all overlapping active bookings across selected branches (both on create AND if update expanded closure)
  // Previously cancelled bookings are never restored and reopened windows never trigger customer notifications.
  const affectedBookings: Array<{ id: string; data: FirebaseFirestore.DocumentData }> = [];
  for (const bId of branchIds) {
    const snap = await db.collection('bookings').where('branchName', '==', bId).where('date', '==', dateStr).get();
    for (const d of snap.docs) {
      const b = d.data();
      if (b.status !== 'Pending' && b.status !== 'Approved') continue;
      if (!isFullDay && startMinute !== null && endMinute !== null) {
        const bStart = typeof b.startMinute === 'number' ? b.startMinute : parseTimeToMinutes(b.time || '');
        const bDur = typeof b.durationMinutes === 'number' && b.durationMinutes > 0 ? b.durationMinutes : DEFAULT_SERVICE_DURATION_MINUTES;
        if (bStart === null) continue;
        if (!intervalsOverlap(startMinute, endMinute, bStart, bStart + bDur)) continue;
      }
      affectedBookings.push({ id: d.id, data: b });
    }
  }

  let cancelledCount = 0;
  let refundsCreated = 0;
  let notificationsSent = 0;
  let notificationsFailed = 0;

  for (const item of affectedBookings) {
    const bookingRef = db.doc(`bookings/${item.id}`);
    const b = item.data;
    const barberUid = typeof b.barberUid === 'string' ? b.barberUid : '';
    const slotRef = barberUid ? db.doc(`barberSlots/${barberUid}_${dateStr}`) : null;

    const txRes = await db.runTransaction(async (tx) => {
      const bSnap = await tx.get(bookingRef);
      if (!bSnap.exists) return { cancelled: false, refundCreated: false };
      const cur = bSnap.data()!;
      if (cur.status !== 'Pending' && cur.status !== 'Approved') return { cancelled: false, refundCreated: false };

      const slotSnap = slotRef ? await tx.get(slotRef) : null;
      const refundObs = buildRefundObligationIfPrepaid(db, item.id, cur, `Branch closure: ${reason}`, now);

      tx.update(bookingRef, {
        status: 'Rejected',
        holdExpiresAt: null,
        rejectionReason: `Branch closure: ${reason}`,
        cancelledByClosureId: closureId,
        cancelledAt: now,
        cancelledBy: callerUid,
        ...(refundObs ? { refundStatus: 'due', refundDueAmount: refundObs.refundDoc.amountDue } : {}),
      });

      if (refundObs) {
        tx.set(refundObs.refundRef, refundObs.refundDoc, { merge: true });
      }

      if (slotRef && slotSnap && slotSnap.exists) {
        const currentRes: SlotReservation[] = Array.isArray(slotSnap.data()?.reservations)
          ? (slotSnap.data()!.reservations as SlotReservation[])
          : [];
        const filtered = currentRes.filter((r) => r.bookingId !== item.id);
        if (filtered.length !== currentRes.length) {
          tx.update(slotRef, { reservations: filtered, updatedAt: now });
        }
      }

      return { cancelled: true, refundCreated: Boolean(refundObs) };
    });

    if (txRes.cancelled) {
      cancelledCount++;
      if (txRes.refundCreated) refundsCreated++;

      // Notify customer — notification failure MUST NOT reverse booking cancellation
      if (typeof b.userId === 'string' && b.userId && b.userId !== 'walk-in') {
        try {
          const notifRes = await createPersistentNotification(db, {
            recipientUid: b.userId,
            recipientRole: 'customer',
            branchId: b.branchId || b.branchName || '',
            bookingId: item.id,
            type: 'branch_closure_cancellation',
            title: `Appointment Cancelled: ${title}`,
            message: `Your appointment on ${dateStr} at ${b.time || ''} was cancelled due to: ${reason}.`,
            simulateFailure: payload.simulateNotificationFailure === true,
          });
          if (notifRes.status === 'sent') notificationsSent++;
          else notificationsFailed++;
        } catch {
          notificationsFailed++;
        }
      }
    }
  }

  return {
    ok: true,
    action,
    closureId,
    cancelledCount,
    refundsCreated,
    notificationsSent,
    notificationsFailed,
  };
});

/**
 * Customer submits a cancellation request (NOT an immediate cancellation).
 * - Goes to the assigned barber first (`pending_barber`).
 * - Escalates to branch manager after 30 minutes (`escalateAt = now + 30m`).
 * - Original booking & slot remain reserved while pending.
 */
export const requestBookingCancellation = onCall<RequestCancellationPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const bookingId = typeof request.data?.bookingId === 'string' ? request.data.bookingId.trim() : '';
  const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 500) : '';
  if (!bookingId) throw new HttpsError('invalid-argument', 'bookingId is required.');

  const callerUid = request.auth.uid;
  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const now = Date.now();
  const escalateAt = now + CANCELLATION_ESCALATION_MS;

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(bookingRef);
    if (!snap.exists) throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    const b = snap.data()!;

    if (b.userId !== callerUid) {
      throw new HttpsError('permission-denied', 'Only the booking customer can submit a cancellation request.');
    }
    if (b.status === 'Rejected' || b.status === 'Completed') {
      throw new HttpsError('failed-precondition', 'BOOKING_CANNOT_BE_CANCELLED');
    }
    if (b.rating !== undefined && b.rating !== null) {
      throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_COMPLETED');
    }
    const startMin = typeof b.startMinute === 'number' ? b.startMinute : parseTimeToMinutes(b.time || '');
    if (typeof b.date === 'string' && startMin !== null) {
      const startUtc = appointmentToUtcMs(b.date, startMin);
      if (startUtc !== null && startUtc <= now) {
        throw new HttpsError('failed-precondition', 'PAST_BOOKING');
      }
    }
    if (
      b.cancellationRequest &&
      (b.cancellationRequest.status === 'pending_barber' || b.cancellationRequest.status === 'pending_manager')
    ) {
      return { ok: true, alreadyPending: true, cancellationRequest: b.cancellationRequest, booking: b };
    }

    const cancellationRequest = {
      status: 'pending_barber' as const,
      requestedAt: now,
      requestedBy: callerUid,
      escalateAt,
      reason: reason || 'Customer requested cancellation',
    };

    tx.update(bookingRef, { cancellationRequest });
    return { ok: true, alreadyPending: false, cancellationRequest, booking: b };
  });

  // Notify assigned barber (best-effort persistent notification)
  if (!result.alreadyPending && typeof result.booking.barberUid === 'string' && result.booking.barberUid) {
    try {
      await createPersistentNotification(db, {
        recipientUid: result.booking.barberUid,
        recipientRole: 'barber',
        branchId: result.booking.branchId || result.booking.branchName || '',
        bookingId,
        type: 'cancellation_request',
        title: 'New Cancellation Request',
        message: `${result.booking.userName || 'A customer'} requested to cancel their booking on ${result.booking.date} at ${result.booking.time}.`,
      });
    } catch {
      // Do not fail request creation if notification fails
    }
  }

  return {
    ok: true,
    bookingId,
    alreadyPending: result.alreadyPending,
    cancellationRequest: result.cancellationRequest,
  };
});

/**
 * Assigned barber (while pending_barber) or branch manager/owner (after escalation or override)
 * approves or rejects a pending customer cancellation request.
 */
export const respondToCancellationRequest = onCall<RespondCancellationPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const bookingId = typeof request.data?.bookingId === 'string' ? request.data.bookingId.trim() : '';
  const decision = request.data?.decision;
  const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim().slice(0, 500) : '';
  if (!bookingId) throw new HttpsError('invalid-argument', 'bookingId is required.');
  if (decision !== 'approve' && decision !== 'reject') {
    throw new HttpsError('invalid-argument', 'INVALID_DECISION');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;

  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }
  const callerName = callerSnap.exists && typeof callerSnap.data()?.name === 'string' ? callerSnap.data()!.name.trim() : '';

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const now = Date.now();

  const txResult = await db.runTransaction(async (tx) => {
    const snap = await tx.get(bookingRef);
    if (!snap.exists) throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    const b = snap.data()!;
    if (b.status === 'Completed' || b.status === 'Rejected') {
      throw new HttpsError('failed-precondition', 'BOOKING_ALREADY_CLOSED');
    }
    const req = b.cancellationRequest;
    if (!req || (req.status !== 'pending_barber' && req.status !== 'pending_manager')) {
      throw new HttpsError('failed-precondition', 'NO_PENDING_CANCELLATION_REQUEST');
    }

    const bookingBranch = b.branchId || b.branchName;
    const isOwner = callerRole === 'owner';
    const isBranchManager = (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === bookingBranch;
    const isAssignedBarber = isAssignedBarberForBooking(callerRole, callerBranch, callerUid, callerName, b, bookingBranch);

    const isEscalated = req.status === 'pending_manager' || (typeof req.escalateAt === 'number' && now >= req.escalateAt);

    if (req.status === 'pending_barber' && !isEscalated) {
      if (!isAssignedBarber && !isOwner) {
        throw new HttpsError('permission-denied', 'Cancellation request must be handled by the assigned barber first until 30-minute escalation.');
      }
    } else {
      if (!isOwner && !isBranchManager && !isAssignedBarber) {
        throw new HttpsError('permission-denied', 'Not authorized to respond to this cancellation request.');
      }
    }

    const barberUid = typeof b.barberUid === 'string' ? b.barberUid : '';
    const dateStr = typeof b.date === 'string' ? b.date : '';
    const slotRef = barberUid && dateStr ? db.doc(`barberSlots/${barberUid}_${dateStr}`) : null;
    const slotSnap = decision === 'approve' && slotRef ? await tx.get(slotRef) : null;

    if (decision === 'reject') {
      tx.update(bookingRef, {
        cancellationRequest: {
          ...req,
          status: 'rejected',
          respondedAt: now,
          respondedBy: callerUid,
          decisionReason: reason || 'Cancellation request declined',
        },
      });
      return { decision: 'reject' as const, booking: b, refundCreated: false };
    }

    // Approve cancellation: release slot + create refund obligation if prepaid
    const refundObs = buildRefundObligationIfPrepaid(db, bookingId, b, reason || req.reason || 'Approved cancellation', now);
    tx.update(bookingRef, {
      status: 'Rejected',
      holdExpiresAt: null,
      cancelledAt: now,
      cancelledBy: callerUid,
      cancellationReason: reason || req.reason || 'Approved cancellation request',
      cancellationRequest: {
        ...req,
        status: 'approved',
        respondedAt: now,
        respondedBy: callerUid,
        decisionReason: reason || 'Approved',
      },
      ...(refundObs ? { refundStatus: 'due', refundDueAmount: refundObs.refundDoc.amountDue } : {}),
    });

    if (refundObs) {
      tx.set(refundObs.refundRef, refundObs.refundDoc, { merge: true });
    }

    if (slotRef && slotSnap && slotSnap.exists) {
      const currentRes: SlotReservation[] = Array.isArray(slotSnap.data()?.reservations)
        ? (slotSnap.data()!.reservations as SlotReservation[])
        : [];
      const filtered = currentRes.filter((r) => r.bookingId !== bookingId);
      if (filtered.length !== currentRes.length) {
        tx.update(slotRef, { reservations: filtered, updatedAt: now });
      }
    }

    return { decision: 'approve' as const, booking: b, refundCreated: Boolean(refundObs) };
  });

  if (typeof txResult.booking.userId === 'string' && txResult.booking.userId && txResult.booking.userId !== 'walk-in') {
    try {
      await createPersistentNotification(db, {
        recipientUid: txResult.booking.userId,
        recipientRole: 'customer',
        branchId: txResult.booking.branchId || txResult.booking.branchName || '',
        bookingId,
        type: txResult.decision === 'approve' ? 'cancellation_approved' : 'cancellation_rejected',
        title: txResult.decision === 'approve' ? 'Cancellation Approved' : 'Cancellation Declined',
        message:
          txResult.decision === 'approve'
            ? `Your cancellation request for ${txResult.booking.date} at ${txResult.booking.time} was approved.`
            : `Your cancellation request for ${txResult.booking.date} at ${txResult.booking.time} was declined.${reason ? ` Reason: ${reason}` : ''}`,
      });
    } catch {
      // Never reverse cancellation on notification error
    }
  }

  return { ok: true, bookingId, decision: txResult.decision, refundCreated: txResult.refundCreated };
});

/**
 * Barber-specific customer blocking (NOT salon-wide).
 * Does not modify historical bookings or delete customer data.
 */
export const setBarberCustomerBlock = onCall<SetBarberCustomerBlockPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const callerUid = request.auth.uid;
  const callerRole = typeof request.auth.token.role === 'string' ? request.auth.token.role : null;
  const callerBranch = typeof request.auth.token.branchId === 'string' ? request.auth.token.branchId : null;
  const payload = request.data || ({} as SetBarberCustomerBlockPayload);

  const customerUid = typeof payload.customerUid === 'string' ? payload.customerUid.trim() : '';
  if (!customerUid || customerUid === 'walk-in') {
    throw new HttpsError('invalid-argument', 'Valid customerUid is required.');
  }

  const targetBarberUid =
    callerRole === 'barber'
      ? callerUid
      : typeof payload.barberUid === 'string' && payload.barberUid.trim()
        ? payload.barberUid.trim()
        : '';

  if (!targetBarberUid) {
    throw new HttpsError('invalid-argument', 'barberUid is required.');
  }

  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }

  const barberSnap = await db.doc(`users/${targetBarberUid}`).get();
  if (!barberSnap.exists || barberSnap.data()?.role !== 'barber') {
    throw new HttpsError('not-found', 'INVALID_BARBER');
  }
  const barberBranch = barberSnap.data()!.branchId;
  const isOwner = callerRole === 'owner';
  const isBranchManager = (callerRole === 'branch_manager' || callerRole === 'admin') && callerBranch === barberBranch;
  const isSelfBarber = callerRole === 'barber' && callerUid === targetBarberUid && callerBranch === barberBranch;

  if (!isOwner && !isBranchManager && !isSelfBarber) {
    throw new HttpsError('permission-denied', 'Not authorized to manage customer blocks for this barber.');
  }

  const blockRef = db.doc(`barberBlocks/${targetBarberUid}_${customerUid}`);
  const now = Date.now();

  if (payload.blocked === false) {
    await blockRef.delete();
    return { ok: true, blocked: false, barberUid: targetBarberUid, customerUid };
  }

  const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 300) : '';
  await blockRef.set({
    id: `${targetBarberUid}_${customerUid}`,
    barberUid: targetBarberUid,
    customerUid,
    branchId: barberBranch,
    reason,
    createdAt: now,
    createdBy: callerUid,
  });

  return { ok: true, blocked: true, barberUid: targetBarberUid, customerUid };
});

/**
 * Post-completion customer review submission (1-5 stars + optional written comment).
 * - Enforces completion eligibility on the backend (status === 'Completed' OR Approved with endUtcMs <= now).
 * - Atomically writes non-PII `barberReviews/{bookingId}` and updates `publicBarbers/{barberUid}` averageRating/ratingCount.
 */
export const submitBookingReview = onCall<SubmitBookingReviewPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }

  const callerUid = request.auth.uid;
  const bookingId = typeof request.data?.bookingId === 'string' ? request.data.bookingId.trim() : '';
  const rating = request.data?.rating;
  const comment = typeof request.data?.comment === 'string' ? request.data.comment.trim().slice(0, 1000) : '';

  if (!bookingId) throw new HttpsError('invalid-argument', 'bookingId is required.');
  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new HttpsError('invalid-argument', 'INVALID_RATING');
  }

  const db = admin.firestore();
  const callerSnap = await db.doc(`users/${callerUid}`).get();
  if (callerSnap.exists && callerSnap.data()?.disabled === true) {
    throw new HttpsError('permission-denied', 'ACCOUNT_DISABLED');
  }

  const bookingRef = db.doc(`bookings/${bookingId}`);
  const reviewRef = db.doc(`barberReviews/${bookingId}`);
  const now = Date.now();

  return await db.runTransaction(async (tx) => {
    const bSnap = await tx.get(bookingRef);
    if (!bSnap.exists) throw new HttpsError('not-found', 'BOOKING_NOT_FOUND');
    const b = bSnap.data()!;

    if (b.userId !== callerUid) {
      throw new HttpsError('permission-denied', 'Only the booking customer can rate this appointment.');
    }
    if (b.rating !== undefined && b.rating !== null) {
      throw new HttpsError('already-exists', 'ALREADY_RATED');
    }

    // Eligibility: must be explicitly Completed, OR Approved and service end time has elapsed
    const isCompletedStatus = b.status === 'Completed';
    let hasElapsed = false;
    if (b.status === 'Approved') {
      const startMin = typeof b.startMinute === 'number' ? b.startMinute : parseTimeToMinutes(b.time || '');
      const dur = typeof b.durationMinutes === 'number' && b.durationMinutes > 0 ? b.durationMinutes : DEFAULT_SERVICE_DURATION_MINUTES;
      if (typeof b.date === 'string' && startMin !== null) {
        const startUtc = appointmentToUtcMs(b.date, startMin);
        if (startUtc !== null) {
          hasElapsed = startUtc + dur * 60 * 1000 <= now;
        }
      }
    }

    if (!isCompletedStatus && !hasElapsed) {
      throw new HttpsError('failed-precondition', 'SERVICE_NOT_COMPLETED');
    }

    const barberUid = typeof b.barberUid === 'string' ? b.barberUid.trim() : '';
    const publicBarberRef = barberUid ? db.doc(`publicBarbers/${barberUid}`) : null;
    const publicBarberSnap = publicBarberRef ? await tx.get(publicBarberRef) : null;

    tx.update(bookingRef, {
      rating,
      ratingComment: comment,
      ratedAt: now,
    });

    if (barberUid) {
      tx.set(reviewRef, {
        id: bookingId,
        bookingId,
        barberUid,
        branchId: b.branchId || b.branchName || '',
        customerDisplayName: typeof b.userName === 'string' && b.userName.trim() ? b.userName.trim() : 'Customer',
        rating,
        comment,
        service: typeof b.service === 'string' ? b.service : '',
        createdAt: now,
      });

      if (publicBarberRef && publicBarberSnap && publicBarberSnap.exists) {
        const prevCount = typeof publicBarberSnap.data()?.ratingCount === 'number' ? publicBarberSnap.data()!.ratingCount : 0;
        const prevAvg = typeof publicBarberSnap.data()?.averageRating === 'number' ? publicBarberSnap.data()!.averageRating : 0;
        const nextCount = prevCount + 1;
        const nextAvg = Math.round(((prevAvg * prevCount + rating) / nextCount) * 100) / 100;
        tx.set(
          publicBarberRef,
          {
            averageRating: nextAvg,
            ratingCount: nextCount,
            updatedAt: now,
          },
          { merge: true }
        );
      }
    }

    return { ok: true, bookingId, rating, comment };
  });
});

/**
 * Owner records a manual out-of-band refund (amount, date, method, reference).
 */
export const recordManualRefund = onCall<RecordManualRefundPayload>(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication is required.');
  }
  if (request.auth.token.role !== 'owner') {
    throw new HttpsError('permission-denied', 'Only the salon owner can record manual refunds.');
  }

  const payload = request.data || ({} as RecordManualRefundPayload);
  const refundId = typeof payload.refundId === 'string' ? payload.refundId.trim() : '';
  const amount = payload.amount;
  const dateStr = typeof payload.date === 'string' ? payload.date.trim() : '';
  const method = typeof payload.method === 'string' ? payload.method.trim().slice(0, 60) : '';
  const reference = typeof payload.reference === 'string' ? payload.reference.trim().slice(0, 120) : '';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 500) : '';

  if (!refundId) throw new HttpsError('invalid-argument', 'refundId is required.');
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new HttpsError('invalid-argument', 'INVALID_REFUND_AMOUNT');
  }
  if (!parseIsoDate(dateStr)) throw new HttpsError('invalid-argument', 'INVALID_DATE');
  if (!method) throw new HttpsError('invalid-argument', 'REFUND_METHOD_REQUIRED');

  const db = admin.firestore();
  const refundRef = db.doc(`refunds/${refundId}`);
  const now = Date.now();
  const callerUid = request.auth.uid;

  return await db.runTransaction(async (tx) => {
    const rSnap = await tx.get(refundRef);
    if (!rSnap.exists) throw new HttpsError('not-found', 'REFUND_NOT_FOUND');
    const r = rSnap.data()!;

    const bookingId = typeof r.bookingId === 'string' ? r.bookingId : '';
    const bookingRef = bookingId ? db.doc(`bookings/${bookingId}`) : null;
    const bSnap = bookingRef ? await tx.get(bookingRef) : null;

    tx.update(refundRef, {
      status: 'refunded',
      amountRefunded: amount,
      refundedDate: dateStr,
      refundMethod: method,
      refundReference: reference,
      notes,
      refundedAt: now,
      refundedBy: callerUid,
      updatedAt: now,
    });

    if (bookingRef && bSnap && bSnap.exists) {
      tx.update(bookingRef, {
        refundStatus: 'refunded',
        refundedAmount: amount,
        refundedDate: dateStr,
        refundMethod: method,
        refundedAt: now,
      });
    }

    return { ok: true, refundId, status: 'refunded', amountRefunded: amount };
  });
});

// ============================================================================
// Maintenance & Scheduled Sweeps (Hold Expiry, 30-Min Escalation, Retries)
// ============================================================================

export async function runPendingHoldExpirySweep(db: admin.firestore.Firestore, now = Date.now()): Promise<number> {
  const snap = await db
    .collection('bookings')
    .where('status', '==', 'Pending')
    .where('holdExpiresAt', '<=', now)
    .limit(100)
    .get();

  let expiredCount = 0;
  for (const d of snap.docs) {
    const b = d.data();
    const bookingRef = d.ref;
    const barberUid = typeof b.barberUid === 'string' ? b.barberUid : '';
    const dateStr = typeof b.date === 'string' ? b.date : '';
    const slotRef = barberUid && dateStr ? db.doc(`barberSlots/${barberUid}_${dateStr}`) : null;

    const didExpire = await db.runTransaction(async (tx) => {
      const curSnap = await tx.get(bookingRef);
      if (!curSnap.exists) return false;
      const cur = curSnap.data()!;
      if (cur.status !== 'Pending' || typeof cur.holdExpiresAt !== 'number' || cur.holdExpiresAt > now) {
        return false;
      }
      const slotSnap = slotRef ? await tx.get(slotRef) : null;
      tx.update(bookingRef, {
        status: 'Rejected',
        holdExpiresAt: null,
        rejectionReason: 'HOLD_EXPIRED',
        expiredAt: now,
      });
      if (slotRef && slotSnap && slotSnap.exists) {
        const currentRes: SlotReservation[] = Array.isArray(slotSnap.data()?.reservations)
          ? (slotSnap.data()!.reservations as SlotReservation[])
          : [];
        const filtered = currentRes.filter((r) => r.bookingId !== d.id);
        if (filtered.length !== currentRes.length) {
          tx.update(slotRef, { reservations: filtered, updatedAt: now });
        }
      }
      return true;
    });
    if (didExpire) expiredCount++;
  }
  return expiredCount;
}

export async function runCancellationEscalationSweep(db: admin.firestore.Firestore, now = Date.now()): Promise<number> {
  const snap = await db
    .collection('bookings')
    .where('cancellationRequest.status', '==', 'pending_barber')
    .limit(100)
    .get();

  let escalatedCount = 0;
  for (const d of snap.docs) {
    const b = d.data();
    const req = b.cancellationRequest;
    if (!req || typeof req.escalateAt !== 'number' || req.escalateAt > now) continue;

    const didEscalate = await db.runTransaction(async (tx) => {
      const curSnap = await tx.get(d.ref);
      if (!curSnap.exists) return false;
      const cur = curSnap.data()!;
      if (cur.status === 'Completed' || cur.status === 'Rejected') return false;
      const curReq = cur.cancellationRequest;
      if (!curReq || curReq.status !== 'pending_barber' || typeof curReq.escalateAt !== 'number' || curReq.escalateAt > now) {
        return false;
      }
      tx.update(d.ref, {
        'cancellationRequest.status': 'pending_manager',
        'cancellationRequest.escalatedAt': now,
      });
      return true;
    });
    if (!didEscalate) continue;
    escalatedCount++;

    // Notify branch manager(s) for this branch
    const branchId = b.branchId || b.branchName || '';
    if (branchId) {
      const mgrsSnap = await db
        .collection('users')
        .where('role', '==', 'branch_manager')
        .where('branchId', '==', branchId)
        .get();
      for (const m of mgrsSnap.docs) {
        try {
          await createPersistentNotification(db, {
            recipientUid: m.id,
            recipientRole: 'branch_manager',
            branchId,
            bookingId: d.id,
            type: 'cancellation_escalated',
            title: 'Escalated Cancellation Request',
            message: `Cancellation request for booking on ${b.date} at ${b.time} was not answered by the barber within 30 minutes.`,
          });
        } catch {
          // Non-fatal
        }
      }
    }
  }
  return escalatedCount;
}

export async function runNotificationRetrySweep(db: admin.firestore.Firestore, now = Date.now()): Promise<number> {
  const snap = await db
    .collection('notifications')
    .where('status', '==', 'failed')
    .where('retryAt', '<=', now)
    .limit(100)
    .get();

  let retriedCount = 0;
  for (const d of snap.docs) {
    const n = d.data();
    const attempts = typeof n.attempts === 'number' ? n.attempts : 1;
    const maxAttempts = typeof n.maxAttempts === 'number' ? n.maxAttempts : 3;
    if (attempts >= maxAttempts) {
      await d.ref.update({ status: 'dead_letter', retryAt: null, updatedAt: now });
      continue;
    }
    // In-app notification delivery retry succeeds cleanly
    await d.ref.update({
      status: 'sent',
      attempts: attempts + 1,
      sentAt: now,
      retryAt: null,
      lastError: null,
      updatedAt: now,
    });
    retriedCount++;
  }
  return retriedCount;
}

export const expirePendingHolds = onSchedule('every 10 minutes', async () => {
  await runPendingHoldExpirySweep(admin.firestore());
});

export const escalatePendingCancellations = onSchedule('every 5 minutes', async () => {
  await runCancellationEscalationSweep(admin.firestore());
});

export const retryFailedNotifications = onSchedule('every 10 minutes', async () => {
  await runNotificationRetrySweep(admin.firestore());
});

/**
 * Owner-only callable to trigger maintenance sweeps deterministically (also used in emulator tests).
 */
export const runMaintenanceSweep = onCall<{ nowOverrideMs?: number }>(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication is required.');
  if (request.auth.token.role !== 'owner') {
    throw new HttpsError('permission-denied', 'Only the salon owner can trigger maintenance sweeps.');
  }
  const db = admin.firestore();
  const now = typeof request.data?.nowOverrideMs === 'number' ? request.data.nowOverrideMs : Date.now();
  const [expiredHolds, escalatedCancellations, retriedNotifications] = await Promise.all([
    runPendingHoldExpirySweep(db, now),
    runCancellationEscalationSweep(db, now),
    runNotificationRetrySweep(db, now),
  ]);
  return { ok: true, expiredHolds, escalatedCancellations, retriedNotifications };
});
