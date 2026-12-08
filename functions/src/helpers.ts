import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';

/**
 * Salon business timezone: Europe/Istanbul (UTC+3, permanent +180 min offset since 2016, no DST).
 */
export const SALON_TIMEZONE = 'Europe/Istanbul';
export const SALON_UTC_OFFSET_MINUTES = 180;
export const DEFAULT_SERVICE_DURATION_MINUTES = 45;
export const DEFAULT_OPEN_MINUTE = 8 * 60;  // 08:00 fallback when branch operatingHours not configured
export const DEFAULT_CLOSE_MINUTE = 23 * 60; // 23:00 fallback when branch operatingHours not configured
export const MAX_ADVANCE_BOOKING_DAYS = 4; // Fixed product rule: maximum 4 days in advance
export const PENDING_HOLD_DURATION_MS = 60 * 60 * 1000; // 1 hour server-authoritative hold
export const CUSTOMER_RESCHEDULE_MIN_LEAD_MS = 60 * 60 * 1000; // >= 1 hour before appointment
export const CANCELLATION_ESCALATION_MS = 30 * 60 * 1000; // 30 minutes before escalating to branch manager

export interface SlotReservation {
  bookingId: string;
  startMinute: number;
  endMinute: number;
  time: string;
  holdExpiresAt?: number | null;
}

const WEEKDAY_KEYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

export function isValidBranchId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'all';
}

export function parseTimeToMinutes(timeStr: string): number | null {
  const trimmed = (timeStr || '').trim();
  // Support 12-hour "9:00 AM" / "10:30 PM"
  const m12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    const rawHour = parseInt(m12[1], 10);
    const minute = parseInt(m12[2], 10);
    const period = m12[3].toUpperCase();
    if (rawHour < 1 || rawHour > 12 || minute < 0 || minute > 59) return null;
    let hour24 = rawHour;
    if (period === 'PM' && rawHour !== 12) hour24 = rawHour + 12;
    if (period === 'AM' && rawHour === 12) hour24 = 0;
    return hour24 * 60 + minute;
  }
  // Support 24-hour "09:00" / "22:30"
  const m24 = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const hour24 = parseInt(m24[1], 10);
    const minute = parseInt(m24[2], 10);
    if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) return null;
    return hour24 * 60 + minute;
  }
  return null;
}

export function parseIsoDate(dateStr: string): { year: number; month: number; day: number } | null {
  const m = (dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function getIstanbulDateString(nowMs = Date.now()): string {
  const istanbulMs = nowMs + SALON_UTC_OFFSET_MINUTES * 60 * 1000;
  const d = new Date(istanbulMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function daysFromIstanbulToday(dateStr: string, nowMs = Date.now()): number | null {
  const target = parseIsoDate(dateStr);
  const today = parseIsoDate(getIstanbulDateString(nowMs));
  if (!target || !today) return null;
  const targetDayUtc = Date.UTC(target.year, target.month - 1, target.day);
  const todayDayUtc = Date.UTC(today.year, today.month - 1, today.day);
  return Math.round((targetDayUtc - todayDayUtc) / (24 * 60 * 60 * 1000));
}

export function isBeyondMaxAdvanceWindow(dateStr: string, nowMs = Date.now()): boolean {
  const diff = daysFromIstanbulToday(dateStr, nowMs);
  if (diff === null) return true;
  return diff > MAX_ADVANCE_BOOKING_DAYS;
}

export function getWeekdayKey(dateStr: string): WeekdayKey | null {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) return null;
  const idx = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
  return WEEKDAY_KEYS[idx] ?? null;
}

export function isSundayDate(dateStr: string): boolean {
  return getWeekdayKey(dateStr) === 'sunday';
}

export function appointmentToUtcMs(dateStr: string, startMinute: number): number | null {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) return null;
  return (
    Date.UTC(parsed.year, parsed.month - 1, parsed.day, 0, startMinute, 0, 0) -
    SALON_UTC_OFFSET_MINUTES * 60 * 1000
  );
}

export function isAppointmentInPast(dateStr: string, startMinute: number, nowMs = Date.now()): boolean {
  const slotUtcMs = appointmentToUtcMs(dateStr, startMinute);
  if (slotUtcMs === null) return true;
  return slotUtcMs <= nowMs;
}

export function intervalsOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && startB < endA;
}

export function pruneActiveReservations(reservations: SlotReservation[], nowMs: number): SlotReservation[] {
  return reservations.filter((r) => typeof r.holdExpiresAt !== 'number' || r.holdExpiresAt > nowMs);
}

export function normalizeServiceDuration(rawDuration: unknown): number {
  if (typeof rawDuration === 'number' && Number.isFinite(rawDuration)) {
    const rounded = Math.round(rawDuration);
    if (rounded >= 15 && rounded <= 480) return rounded;
  }
  return DEFAULT_SERVICE_DURATION_MINUTES;
}

export function validateReceiptUrl(rawUrl: unknown, paymentMethod: 'salon' | 'transfer'): string {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (paymentMethod !== 'transfer') {
    if (!url) return '';
  }
  if (url.length > 2048) {
    throw new HttpsError('invalid-argument', 'INVALID_RECEIPT_URL');
  }
  if (url) {
    const lower = url.toLowerCase();
    if (lower.startsWith('blob:') || lower.startsWith('data:') || lower.startsWith('javascript:')) {
      throw new HttpsError('invalid-argument', 'INVALID_RECEIPT_URL');
    }
    const isHttps = lower.startsWith('https://');
    const isLocalStorageEmulator = lower.startsWith('http://127.0.0.1:9199/') || lower.startsWith('http://localhost:9199/');
    if (!isHttps && !isLocalStorageEmulator) {
      throw new HttpsError('invalid-argument', 'INVALID_RECEIPT_URL');
    }
  }
  return url;
}

export function isAssignedBarberForBooking(
  callerRole: string | null,
  callerBranch: string | null,
  callerUid: string,
  callerName: string,
  booking: FirebaseFirestore.DocumentData,
  bookingBranch: unknown
): boolean {
  if (callerRole !== 'barber' || callerBranch !== bookingBranch) return false;
  if (typeof booking.barberUid === 'string' && booking.barberUid.trim().length > 0) {
    return booking.barberUid.trim() === callerUid;
  }
  return callerName.length > 0 && booking.barberId === callerName;
}

/**
 * Shared fixed service catalog per branch (FINAL DECISION: Section 4.B).
 * No barber-specific price catalogs or overrides exist.
 */
export async function resolveAuthoritativeBranchServices(
  db: admin.firestore.Firestore,
  requestedBranchId: string,
  uniqueServiceIds: string[]
): Promise<{ totalAmount: number; totalDuration: number; serviceNames: string[] }> {
  const branchCatalogSnap = await db.doc(`branchCatalog/${requestedBranchId}`).get();
  const serviceLookup = new Map<string, { name: string; price: number; duration: number }>();

  if (branchCatalogSnap.exists) {
    const catalogServices = branchCatalogSnap.data()?.services;
    if (Array.isArray(catalogServices)) {
      for (const s of catalogServices) {
        if (s && typeof s.id === 'string' && typeof s.price === 'number' && s.price >= 0) {
          serviceLookup.set(s.id, {
            name: (s.nameAr || s.nameEn || s.id).toString(),
            price: s.price,
            duration: normalizeServiceDuration(s.duration),
          });
        }
      }
    }
  }

  let totalAmount = 0;
  let totalDuration = 0;
  const serviceNames: string[] = [];
  for (const sid of uniqueServiceIds) {
    const resolved = serviceLookup.get(sid);
    if (!resolved) {
      throw new HttpsError('invalid-argument', `INVALID_SERVICE:${sid}`);
    }
    totalAmount += resolved.price;
    totalDuration += resolved.duration;
    serviceNames.push(resolved.name);
  }

  return { totalAmount, totalDuration, serviceNames };
}

/**
 * Resolve branch operating hours for a given date.
 * Sunday is ALWAYS closed (no override).
 */
export function resolveBranchOperatingWindow(
  branchSettingsData: FirebaseFirestore.DocumentData | null | undefined,
  dateStr: string
): { closed: true; reason: string } | { closed: false; openMinute: number; closeMinute: number } {
  const weekday = getWeekdayKey(dateStr);
  if (!weekday) return { closed: true, reason: 'INVALID_DATE' };
  if (weekday === 'sunday') {
    return { closed: true, reason: 'SALON_CLOSED_SUNDAY' };
  }

  const dayCfg = branchSettingsData?.operatingHours?.[weekday];
  if (dayCfg && typeof dayCfg === 'object') {
    if (dayCfg.closed === true) {
      return { closed: true, reason: 'BRANCH_CLOSED_DAY' };
    }
    const openMinute = parseTimeToMinutes(typeof dayCfg.start === 'string' ? dayCfg.start : '');
    const closeMinute = parseTimeToMinutes(typeof dayCfg.end === 'string' ? dayCfg.end : '');
    if (openMinute !== null && closeMinute !== null && openMinute < closeMinute) {
      return { closed: false, openMinute, closeMinute };
    }
  }

  return { closed: false, openMinute: DEFAULT_OPEN_MINUTE, closeMinute: DEFAULT_CLOSE_MINUTE };
}

/**
 * Check if a barber has an active time-bound unavailability overlapping [startUtcMs, endUtcMs).
 */
export function isBarberUnavailableForWindow(
  availData: FirebaseFirestore.DocumentData | null | undefined,
  startUtcMs: number,
  endUtcMs: number,
  nowMs: number
): boolean {
  if (!availData) return false;
  // Returned early manually => no longer unavailable
  if (typeof availData.returnedEarlyAt === 'number' && availData.returnedEarlyAt > 0) {
    return false;
  }
  const fromMs = typeof availData.unavailableFrom === 'number' ? availData.unavailableFrom : null;
  const untilMs = typeof availData.unavailableUntil === 'number' ? availData.unavailableUntil : null;
  if (fromMs !== null && untilMs !== null) {
    // Auto-expired
    if (untilMs <= nowMs) return false;
    return intervalsOverlap(startUtcMs, endUtcMs, fromMs, untilMs);
  }
  return false;
}

/**
 * Check if any active branch closure / public holiday blocks [startMinute, endMinute) on dateStr.
 */
export function findBlockingClosure(
  closureDocs: FirebaseFirestore.QueryDocumentSnapshot[],
  branchId: string,
  dateStr: string,
  startMinute: number,
  endMinute: number
): FirebaseFirestore.DocumentData | null {
  for (const docSnap of closureDocs) {
    const c = docSnap.data();
    if (c.date !== dateStr) continue;
    const branches: string[] = Array.isArray(c.branchIds) ? c.branchIds : [];
    if (!branches.includes(branchId)) continue;
    if (c.isFullDay === true) {
      return { id: docSnap.id, ...c };
    }
    const cStart = typeof c.startMinute === 'number' ? c.startMinute : parseTimeToMinutes(c.startTime || '');
    const cEnd = typeof c.endMinute === 'number' ? c.endMinute : parseTimeToMinutes(c.endTime || '');
    if (cStart !== null && cEnd !== null && intervalsOverlap(startMinute, endMinute, cStart, cEnd)) {
      return { id: docSnap.id, ...c };
    }
  }
  return null;
}

/**
 * Create a manual refund obligation (`status: 'due'`) if the booking was prepaid.
 * Never marks money as automatically refunded.
 */
export function buildRefundObligationIfPrepaid(
  db: admin.firestore.Firestore,
  bookingId: string,
  booking: FirebaseFirestore.DocumentData,
  reason: string,
  nowMs: number
): { refundRef: FirebaseFirestore.DocumentReference; refundDoc: Record<string, unknown> } | null {
  // Only bank-transfer bookings with verified payment or an uploaded receipt create a refund obligation.
  // Pay-at-salon bookings (including walk-ins) are never prepaid before service delivery.
  const hasReceipt = typeof booking.receiptUrl === 'string' && booking.receiptUrl.trim().length > 0;
  const isPrepaid =
    booking.paymentMethod === 'transfer' &&
    (booking.paymentStatus === 'verified' || hasReceipt);
  const amount = typeof booking.amount === 'number' && booking.amount > 0 ? booking.amount : 0;
  if (!isPrepaid || amount <= 0) return null;

  const refundId = `refund_${bookingId}`;
  const refundRef = db.doc(`refunds/${refundId}`);
  const refundDoc = {
    id: refundId,
    bookingId,
    userId: booking.userId || '',
    userName: booking.userName || '',
    barberUid: booking.barberUid || '',
    branchId: booking.branchId || booking.branchName || '',
    amountDue: amount,
    amountRefunded: 0,
    status: 'due' as const,
    reason,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  return { refundRef, refundDoc };
}

/**
 * Create a persistent notification record with delivery tracking & retry metadata.
 * Notification errors must never reverse critical booking/closure state transitions.
 */
export async function createPersistentNotification(
  db: admin.firestore.Firestore,
  params: {
    recipientUid: string;
    recipientRole?: string;
    branchId?: string;
    bookingId?: string;
    type: string;
    title: string;
    message: string;
    channel?: 'in_app';
    simulateFailure?: boolean;
  }
): Promise<{ id: string; status: 'sent' | 'failed' }> {
  const now = Date.now();
  const ref = db.collection('notifications').doc();
  const baseDoc = {
    id: ref.id,
    recipientUid: params.recipientUid,
    recipientRole: params.recipientRole || 'customer',
    branchId: params.branchId || '',
    bookingId: params.bookingId || '',
    type: params.type,
    title: params.title,
    message: params.message,
    channel: params.channel || 'in_app',
    read: false,
    attempts: 1,
    maxAttempts: 3,
    createdAt: now,
    updatedAt: now,
  };

  if (params.simulateFailure) {
    await ref.set({
      ...baseDoc,
      status: 'failed',
      lastError: 'SIMULATED_DELIVERY_FAILURE',
      retryAt: now + 5 * 60 * 1000,
    });
    return { id: ref.id, status: 'failed' };
  }

  await ref.set({
    ...baseDoc,
    status: 'sent',
    sentAt: now,
    retryAt: null,
  });
  return { id: ref.id, status: 'sent' };
}
