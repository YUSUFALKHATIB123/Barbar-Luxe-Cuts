import type { Booking, BranchSettings, PublicBarber, PublicBarberDoc, PublicBranch, User } from '../types';

export const BRANCH_OPTIONS = ['Olaya Main', 'Tahlia Branch', 'Nakheel Mall'] as const;

export const DEFAULT_BRANCH_IMAGE =
  'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?auto=format&fit=crop&q=80';

export function getDefaultBarberAvatar(uid: string): string {
  return `https://i.pravatar.cc/150?u=${encodeURIComponent(uid)}`;
}

/** Returns true when a branch identifier is a real non-empty branch (never the UI filter 'all'). */
export function isValidBranchId(value?: string | null): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'all';
}

/**
 * Preserves the selected barber's actual assigned branch instead of overwriting it with UI filter state.
 */
export function resolveSelectedBarberForBooking<
  T extends { branchId?: string; branchName?: string }
>(barber: T): T & { branchId: string; branchName: string } {
  const actualBranch = isValidBranchId(barber.branchId)
    ? barber.branchId.trim()
    : isValidBranchId(barber.branchName)
      ? barber.branchName.trim()
      : '';

  return {
    ...barber,
    branchId: actualBranch,
    branchName: actualBranch,
  };
}

export interface BuildBookingInput {
  id?: string;
  userId?: string;
  userName?: string;
  barber?: {
    uid?: string;
    barberUid?: string;
    name?: string;
    branchId?: string;
    branchName?: string;
  };
  service?: string;
  date?: string;
  time?: string;
  amount?: number;
  receiptUrl?: string;
}

/**
 * Validates required identifiers and constructs a consistent Booking payload.
 * Rejects missing userId, missing barberName, or invalid/'all' branch values.
 */
export function buildValidatedBookingPayload(input: BuildBookingInput): Booking {
  const userId = input.userId?.trim();
  if (!userId) {
    throw new Error('INVALID_USER_ID');
  }

  const barberName = input.barber?.name?.trim();
  if (!barberName) {
    throw new Error('INVALID_BARBER');
  }

  const resolvedBranch = isValidBranchId(input.barber?.branchId)
    ? input.barber!.branchId!.trim()
    : isValidBranchId(input.barber?.branchName)
      ? input.barber!.branchName!.trim()
      : '';

  if (!isValidBranchId(resolvedBranch)) {
    throw new Error('INVALID_BRANCH');
  }

  const barberUid = (input.barber?.uid || input.barber?.barberUid || '').trim() || undefined;

  if (!input.service?.trim() || !input.date?.trim() || !input.time?.trim()) {
    throw new Error('INVALID_BOOKING_DETAILS');
  }

  return {
    id: input.id || `booking_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    userId,
    userName: input.userName?.trim() || 'Guest',
    barberId: barberName,
    ...(barberUid ? { barberUid } : {}),
    barberName,
    branchId: resolvedBranch,
    branchName: resolvedBranch,
    service: input.service.trim(),
    date: input.date.trim(),
    time: input.time.trim(),
    status: 'Pending',
    receiptUrl: input.receiptUrl || '',
    amount: typeof input.amount === 'number' && !Number.isNaN(input.amount) ? input.amount : 0,
    createdAt: Date.now(),
  };
}

/**
 * Resolves a barber's assigned branch strictly from the authenticated user profile.
 * Never silently defaults to Olaya Main.
 */
export function resolveBarberBranch(user?: Pick<User, 'branchId'> | null): string | null {
  return isValidBranchId(user?.branchId) ? user!.branchId!.trim() : null;
}

/**
 * Resolves the active branch for BranchManagerDashboard.
 * - `owner` can switch between any valid branch.
 * - `branch_manager` / `admin` is strictly locked to their assigned `user.branchId`.
 */
export function resolveManagerBranch(
  user?: Pick<User, 'role' | 'branchId'> | null,
  ownerSelectedBranch?: string
): string | null {
  if (user?.role === 'owner') {
    return isValidBranchId(ownerSelectedBranch) ? ownerSelectedBranch.trim() : BRANCH_OPTIONS[0];
  }
  return isValidBranchId(user?.branchId) ? user!.branchId!.trim() : null;
}

/**
 * Maps Firestore `branchSettings` to public customer-safe branch metadata.
 * Strips internal/private fields like email or internal booking rules.
 */
export function mapBranchSettingsToPublicBranch(settings: BranchSettings): PublicBranch | null {
  if (!isValidBranchId(settings.branchId)) return null;
  const branchId = settings.branchId.trim();
  return {
    id: branchId,
    branchId,
    name: settings.name?.trim() || branchId,
    nameAr: settings.nameAr?.trim() || undefined,
    location: settings.location?.trim() || '',
    locationAr: settings.locationAr?.trim() || undefined,
    image: (Array.isArray(settings.images) && settings.images[0]) ? settings.images[0] : DEFAULT_BRANCH_IMAGE,
  };
}

/**
 * Maps a Firestore `users` barber document to a customer-safe public barber profile.
 * Excludes disabled barbers, barbers without a valid UID, or barbers without a valid branch.
 * Strips private staff fields such as email.
 */
export function mapUserToPublicBarber(user: User): PublicBarber | null {
  if (user.role !== 'barber') return null;
  if (user.disabled === true) return null;
  const uid = user.uid?.trim();
  if (!uid) return null;
  if (!isValidBranchId(user.branchId)) return null;

  const branchId = user.branchId.trim();
  const displayName = user.name?.trim() || 'Barber';
  const safeAvatar = user.avatar?.trim() || getDefaultBarberAvatar(uid);

  const avg = typeof (user as any).averageRating === 'number' ? (user as any).averageRating : 0;
  const count = typeof (user as any).ratingCount === 'number' ? (user as any).ratingCount : 0;
  return {
    id: uid,
    uid,
    barberUid: uid,
    name: displayName,
    role: 'Barber',
    img: safeAvatar,
    branchId,
    branchName: branchId,
    whatsapp: typeof (user as any).whatsapp === 'string' && (user as any).whatsapp.trim() ? (user as any).whatsapp.trim() : undefined,
    rate: count > 0 ? avg.toFixed(1) : undefined,
    averageRating: avg,
    ratingCount: count,
    locationKeywords: [branchId.toLowerCase()],
  };
}

/**
 * Maps a `publicBarbers/{barberUid}` Firestore projection document to a customer UI barber card.
 * Rejects hidden (`isVisible !== true`) or malformed entries.
 */
export function mapPublicBarberDocToPublicBarber(doc: PublicBarberDoc): PublicBarber | null {
  if (!doc || doc.isVisible !== true) return null;
  const uid = doc.uid?.trim();
  if (!uid) return null;
  if (!isValidBranchId(doc.branchId)) return null;

  const branchId = doc.branchId.trim();
  const branchName = isValidBranchId(doc.branchName) ? doc.branchName.trim() : branchId;
  const displayName = doc.displayName?.trim() || 'Barber';
  const safeAvatar = doc.avatar?.trim() || getDefaultBarberAvatar(uid);
  const specialties = Array.isArray(doc.specialties) ? doc.specialties : [];

  const avg = typeof doc.averageRating === 'number' ? doc.averageRating : 0;
  const count = typeof doc.ratingCount === 'number' ? doc.ratingCount : 0;
  return {
    id: uid,
    uid,
    barberUid: uid,
    name: displayName,
    role: specialties[0] || 'Barber',
    img: safeAvatar,
    branchId,
    branchName,
    whatsapp: doc.whatsapp?.trim() || undefined,
    rate: count > 0 ? avg.toFixed(1) : undefined,
    averageRating: avg,
    ratingCount: count,
    locationKeywords: [branchId.toLowerCase(), branchName.toLowerCase(), ...specialties.map((s) => s.toLowerCase())],
  };
}
