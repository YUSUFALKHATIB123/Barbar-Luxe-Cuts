import type { BarberAvailability, BarberSlotReservation, BranchClosure, BranchSettings } from '../types';

/**
 * Salon business timezone: Europe/Istanbul (UTC+3, permanent +180 min offset since 2016, no DST).
 */
export const SALON_TIMEZONE = 'Europe/Istanbul';
export const SALON_UTC_OFFSET_MINUTES = 180;
export const DEFAULT_SERVICE_DURATION_MINUTES = 45;
export const MAX_ADVANCE_BOOKING_DAYS = 4;
export const DEFAULT_OPEN_MINUTE = 9 * 60;  // 09:00
export const DEFAULT_CLOSE_MINUTE = 21 * 60; // 21:00

export const DEFAULT_TIME_SLOTS = [
  '9:00 AM', '9:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM',
  '12:00 PM', '12:30 PM', '1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM',
  '3:00 PM', '3:30 PM', '4:00 PM', '4:30 PM', '5:00 PM', '5:30 PM',
  '6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM', '8:00 PM', '8:30 PM',
] as const;

const WEEKDAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

export function parseTimeToMinutes(timeStr: string): number | null {
  const trimmed = (timeStr || '').trim();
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
  const m24 = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const hour24 = parseInt(m24[1], 10);
    const minute = parseInt(m24[2], 10);
    if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59) return null;
    return hour24 * 60 + minute;
  }
  return null;
}

export function minutesTo12HourLabel(totalMinutes: number): string {
  const hour24 = Math.floor(totalMinutes / 60) % 24;
  const min = totalMinutes % 60;
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(min).padStart(2, '0')} ${period}`;
}

export function getIstanbulTodayIso(nowMs = Date.now()): string {
  const istanbulMs = nowMs + SALON_UTC_OFFSET_MINUTES * 60 * 1000;
  const d = new Date(istanbulMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function getIstanbulDateOffsetIso(offsetDays: number, nowMs = Date.now()): string {
  const istanbulMs = nowMs + SALON_UTC_OFFSET_MINUTES * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(istanbulMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function appointmentToUtcMs(dateStr: string, startMinute: number): number | null {
  const m = (dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  return Date.UTC(year, month - 1, day, 0, startMinute, 0, 0) - SALON_UTC_OFFSET_MINUTES * 60 * 1000;
}

export function isSlotInPast(dateStr: string, timeStr: string, nowMs = Date.now()): boolean {
  const startMinute = parseTimeToMinutes(timeStr);
  if (startMinute === null) return true;
  const slotUtcMs = appointmentToUtcMs(dateStr, startMinute);
  if (slotUtcMs === null) return true;
  return slotUtcMs <= nowMs;
}

export function isSundayDate(dateStr: string): boolean {
  const m = (dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 0;
}

export function getWeekdayKey(dateStr: string): (typeof WEEKDAY_KEYS)[number] | null {
  const m = (dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const idx = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))).getUTCDay();
  return WEEKDAY_KEYS[idx] ?? null;
}

export function resolveBranchDayWindow(
  settings: BranchSettings | null | undefined,
  dateStr: string
): { closed: true } | { closed: false; openMinute: number; closeMinute: number } {
  const weekday = getWeekdayKey(dateStr);
  if (!weekday || weekday === 'sunday') return { closed: true };
  const cfg = settings?.operatingHours?.[weekday];
  if (cfg) {
    if (cfg.closed) return { closed: true };
    const open = parseTimeToMinutes(cfg.start);
    const close = parseTimeToMinutes(cfg.end);
    if (open !== null && close !== null && open < close) {
      return { closed: false, openMinute: open, closeMinute: close };
    }
  }
  return { closed: false, openMinute: DEFAULT_OPEN_MINUTE, closeMinute: DEFAULT_CLOSE_MINUTE };
}

export function generateTimeSlotsForWindow(openMinute: number, closeMinute: number, stepMinutes = 30): string[] {
  const slots: string[] = [];
  for (let m = openMinute; m + 15 <= closeMinute; m += stepMinutes) {
    slots.push(minutesTo12HourLabel(m));
  }
  return slots;
}

export function filterActiveReservations(
  reservations: BarberSlotReservation[],
  nowMs = Date.now()
): BarberSlotReservation[] {
  return reservations.filter((r) => typeof r.holdExpiresAt !== 'number' || r.holdExpiresAt > nowMs);
}

export function isSlotOverlapping(
  timeStr: string,
  durationMinutes: number,
  reservations: BarberSlotReservation[],
  nowMs = Date.now()
): boolean {
  const startMinute = parseTimeToMinutes(timeStr);
  if (startMinute === null) return true;
  const endMinute = startMinute + Math.max(15, durationMinutes || DEFAULT_SERVICE_DURATION_MINUTES);
  const active = filterActiveReservations(reservations, nowMs);
  return active.some((r) => startMinute < r.endMinute && r.startMinute < endMinute);
}

export function isSlotBlockedByAvailabilityOrClosure(
  dateStr: string,
  timeStr: string,
  durationMinutes: number,
  availability: BarberAvailability | null | undefined,
  closures: BranchClosure[],
  branchId: string,
  nowMs = Date.now()
): boolean {
  const startMinute = parseTimeToMinutes(timeStr);
  if (startMinute === null) return true;
  const dur = Math.max(15, durationMinutes || DEFAULT_SERVICE_DURATION_MINUTES);
  const endMinute = startMinute + dur;

  // Check branch closures
  for (const c of closures) {
    if (c.date !== dateStr || !c.branchIds.includes(branchId)) continue;
    if (c.isFullDay) return true;
    const cStart = typeof c.startMinute === 'number' ? c.startMinute : parseTimeToMinutes(c.startTime || '');
    const cEnd = typeof c.endMinute === 'number' ? c.endMinute : parseTimeToMinutes(c.endTime || '');
    if (cStart !== null && cEnd !== null && startMinute < cEnd && cStart < endMinute) {
      return true;
    }
  }

  // Check time-bound barber availability (auto-expires & respects early return)
  if (
    availability &&
    !availability.returnedEarlyAt &&
    typeof availability.unavailableFrom === 'number' &&
    typeof availability.unavailableUntil === 'number' &&
    availability.unavailableUntil > nowMs
  ) {
    const startUtc = appointmentToUtcMs(dateStr, startMinute);
    if (startUtc !== null) {
      const endUtc = startUtc + dur * 60 * 1000;
      if (startUtc < availability.unavailableUntil && availability.unavailableFrom < endUtc) {
        return true;
      }
    }
  }

  return false;
}
