
import { User, Role, Booking, BookingStatus, FinancialRecord, Salary, BranchService, Favorite, Coupon, Referral, PaymentHistory, NotificationSettings, AvailabilityStatus, BarberAvailability, BarberBlock, BarberReview, BarberSlotReservation, BranchClosure, WorkingHours, CustomerNote, BarberService, BarberReport, BulkNotification, CustomerAnalytics, BranchSettings, BackupData, PersistentNotification, PublicBranch, PublicBarber, RefundRecord, isManagerOrOwnerRole } from '../types';
import { isValidBranchId, mapBranchSettingsToPublicBranch, mapPublicBarberDocToPublicBarber, mapUserToPublicBarber, DEFAULT_BRANCH_IMAGE } from '../utils/branchIdentity';
import { DEFAULT_SERVICE_DURATION_MINUTES, filterActiveReservations, getIstanbulDateOffsetIso, getIstanbulTodayIso } from '../utils/bookingSlots';
import { auth, db, functions, googleProvider, storage, IS_DEMO_FIREBASE, USE_FIRESTORE_DATA } from './firebaseConfig';
import * as F from './firestoreData';
import { onAuthStateChanged as subscribeToAuth } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';

class FirebaseMock {
  private users: Map<string, User> = new Map();
  // نجعل الحجوزات Static لمحاكاة قاعدة بيانات عالمية يراها الجميع
  private static bookings: Booking[] = [];
  private static financialRecords: FinancialRecord[] = [];
  private static salaries: Salary[] = [];
  private static favorites: Favorite[] = [];
  private static coupons: Coupon[] = [];
  private static referrals: Referral[] = [];
  private static paymentHistory: PaymentHistory[] = [];
  private static notificationSettings: NotificationSettings[] = [];
  private static barberAvailability: BarberAvailability[] = [];
  private static workingHours: WorkingHours[] = [];
  private static customerNotes: CustomerNote[] = [];
  private static barberServices: BarberService[] = [];
  private static barberReports: BarberReport[] = [];
  private static bulkNotifications: BulkNotification[] = [];
  private static branchSettings: BranchSettings[] = [];
  private static branchServices: Record<string, BranchService[]> = {
    'Olaya Main': [
      { id: '1', nameAr: 'قصة شعر ملكية', nameEn: 'Royal Cut', price: 150 },
      { id: '2', nameAr: 'تحديد لحية دقيق', nameEn: 'Precision Beard', price: 80 },
      { id: '3', nameAr: 'تنظيف بشرة بالذهب', nameEn: 'Gold Facial', price: 200 },
    ],
    'Tahlia Branch': [
      { id: '1', nameAr: 'قصة شعر ملكية', nameEn: 'Royal Cut', price: 150 },
      { id: '2', nameAr: 'تحديد لحية دقيق', nameEn: 'Precision Beard', price: 80 },
    ],
    'Nakheel Mall': [
      { id: '1', nameAr: 'قصة شعر ملكية', nameEn: 'Royal Cut', price: 150 },
    ],
  };
  constructor() {
    // بيانات تجريبية محلية فقط عند مفتاح Demo — مع Firebase الحقيقي تعتمد على مستندات `users` و Custom Claims
    if (IS_DEMO_FIREBASE) {
      this.seedUser('admin_id', 'Admin Luxe', 'admin@luxecuts.com', 'branch_manager', 'Olaya Main');
      this.seedUser('barber1_id', 'Marcus V.', 'marcus@luxecuts.com', 'barber', 'Olaya Main');
      this.seedUser('barber2_id', 'Daniel B.', 'daniel@luxecuts.com', 'barber', 'Tahlia Branch');
      this.seedUser('customer_test_id', 'زبون تجريبي', 'customer@luxecuts.com', 'customer');
    }
  }

  private seedUser(uid: string, name: string, email: string, role: Role, branchId?: string) {
    this.users.set(uid, { uid, name, email, role, phone: '0500000000', avatar: `https://i.pravatar.cc/150?u=${uid}`, branchId });
  }

  private async resolveAuthenticatedFirebaseUser(user: any): Promise<Partial<User>> {
    let claimRole: Role | undefined;
    let claimBranchId: string | undefined;
    try {
      const tokenResult = await user.getIdTokenResult();
      const rawRole = tokenResult.claims?.role;
      if (typeof rawRole === 'string') {
        claimRole = rawRole as Role;
      }
      if (typeof tokenResult.claims?.branchId === 'string') {
        claimBranchId = tokenResult.claims.branchId;
      }
    } catch (claimsErr) {
      console.warn('Could not read auth token claims:', claimsErr);
    }

    if (db) {
      try {
        const userDocRef = doc(db, 'users', user.uid);
        const userDoc = await getDoc(userDocRef);

        if (userDoc.exists()) {
          const userData = userDoc.data() as User;
          if (userData.disabled === true) {
            await this.signOut();
            const disabledErr = new Error('This account has been disabled.') as Error & { code?: string };
            disabledErr.code = 'auth/user-disabled';
            throw disabledErr;
          }
          return {
            ...userData,
            role: claimRole ?? userData.role,
            branchId: claimBranchId ?? userData.branchId,
          };
        }
      } catch (firestoreErr: any) {
        if (firestoreErr?.code === 'auth/user-disabled') {
          throw firestoreErr;
        }
        const err = new Error(
          firestoreErr?.message || 'Failed to read user profile from Firestore'
        ) as Error & { code?: string; stage?: string };
        err.code = firestoreErr?.code || 'firestore/profile-read-failed';
        err.stage = 'firestore_profile_read';
        throw err;
      }
    }

    return {
      uid: user.uid,
      email: user.email || '',
      avatar: user.photoURL || `https://i.pravatar.cc/150?u=${user.uid}`,
      role: claimRole ?? 'customer',
      ...(claimBranchId ? { branchId: claimBranchId } : {}),
      googleDisplayName: user.displayName || '',
    } as any;
  }

  async loginWithGoogle(): Promise<Partial<User>> {
    // تسجيل الدخول الحقيقي عبر Google — بدون أي بديل وهمي
    if (!auth || !googleProvider) {
      throw new Error('Firebase Auth غير مُهيّأ. تأكد من إعدادات .env.local');
    }

    const { signInWithPopup, signInWithRedirect } = await import('firebase/auth');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      return await this.resolveAuthenticatedFirebaseUser(result.user);
    } catch (err: any) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await signInWithRedirect(auth, googleProvider);
        return { _redirecting: true } as any;
      }
      throw err;
    }
  }

  async handleRedirectResult(): Promise<Partial<User> | null> {
    if (!auth) return null;
    const { getRedirectResult } = await import('firebase/auth');
    const result = await getRedirectResult(auth);
    if (!result?.user) return null;
    return await this.resolveAuthenticatedFirebaseUser(result.user);
  }

  async signOut() {
    try {
      if (auth) {
        const { signOut: firebaseSignOut } = await import('firebase/auth');
        await firebaseSignOut(auth);
      }
    } catch (error) {
      console.warn('Firebase signOut not available:', error);
    }
  }

  onAuthStateChanged(callback: (user: Partial<User> | null) => void) {
    if (auth && db) {
      try {
        return subscribeToAuth(auth, async (firebaseUser) => {
          if (firebaseUser) {
            let claimRole: Role | undefined;
            let claimBranchId: string | undefined;
            try {
              const tokenResult = await firebaseUser.getIdTokenResult();
              if (typeof tokenResult.claims?.role === 'string') {
                claimRole = tokenResult.claims.role as Role;
              }
              if (typeof tokenResult.claims?.branchId === 'string') {
                claimBranchId = tokenResult.claims.branchId;
              }
            } catch {
              /* ignore claims read failure */
            }

            try {
              const userDocRef = doc(db, 'users', firebaseUser.uid);
              const userDoc = await getDoc(userDocRef);
              if (userDoc.exists()) {
                const data = userDoc.data() as User;
                if (data.disabled === true) {
                  await this.signOut();
                  callback({ ...data, disabled: true });
                  return;
                }
                callback({
                  ...data,
                  role: claimRole ?? data.role,
                  branchId: claimBranchId ?? data.branchId,
                });
                return;
              }
            } catch (firestoreErr: any) {
              console.warn('Auth state profile read failed:', firestoreErr);
              callback({
                uid: firebaseUser.uid,
                email: firebaseUser.email || '',
                name: firebaseUser.displayName || '',
                avatar: firebaseUser.photoURL || '',
                role: claimRole ?? 'customer',
                ...(claimBranchId ? { branchId: claimBranchId } : {}),
                _profileReadError: firestoreErr?.code || 'firestore/profile-read-failed',
              } as any);
              return;
            }

            callback({
              uid: firebaseUser.uid,
              email: firebaseUser.email || '',
              name: firebaseUser.displayName || '',
              avatar: firebaseUser.photoURL || '',
              role: claimRole ?? 'customer',
              ...(claimBranchId ? { branchId: claimBranchId } : {}),
            });
          } else {
            callback(null);
          }
        });
      } catch (e) {
        console.warn('Firebase auth state not available');
      }
    }
    return () => {};
  }

  async saveProfile(user: User) {
    // Never trust client-supplied privileged roles when writing to Firestore
    if (db && USE_FIRESTORE_DATA) {
      const userDocRef = doc(db, 'users', user.uid);
      const existing = await getDoc(userDocRef);
      if (existing.exists()) {
        // Only update non-privileged profile fields
        await updateDoc(userDocRef, {
          name: user.name,
          phone: user.phone,
          ...(user.avatar ? { avatar: user.avatar } : {}),
        });
      } else {
        // Strict allowlist for new customer profile creation
        await setDoc(userDocRef, {
          uid: user.uid,
          name: user.name,
          phone: user.phone,
          email: user.email || '',
          role: 'customer',
          avatar: user.avatar || '',
        });
      }
      this.users.set(user.uid, user);
      return user;
    }

    this.users.set(user.uid, user);
    try {
      if (typeof localStorage !== 'undefined') {
        const usersArray = Array.from(this.users.values());
        localStorage.setItem('luxe_cuts_users', JSON.stringify(usersArray));
      }
    } catch {
      console.warn('localStorage not available');
    }
    return user;
  }

  async updateUserProfile(uid: string, updates: { name?: string; phone?: string; avatar?: string }): Promise<boolean> {
    try {
      let user = this.users.get(uid);
      if (!user && db) {
        try {
          const userDoc = await getDoc(doc(db, 'users', uid));
          if (userDoc.exists()) {
            user = userDoc.data() as User;
            this.users.set(uid, user);
          }
        } catch {
          /* ignore */
        }
      }
      if (!user) return false;

      const updatedUser = { ...user, ...updates };
      this.users.set(uid, updatedUser);

      if (db && USE_FIRESTORE_DATA) {
        const userDocRef = doc(db, 'users', uid);
        await updateDoc(userDocRef, updates);
      }

      try {
        if (typeof localStorage !== 'undefined') {
          const usersArray = Array.from(this.users.values());
          localStorage.setItem('luxe_cuts_users', JSON.stringify(usersArray));
        }
      } catch {
        console.warn('localStorage not available');
      }

      return true;
    } catch (error) {
      console.error('خطأ في تحديث الملف الشخصي:', error);
      return false;
    }
  }

  async getBarberDaySlots(barberUid: string, date: string): Promise<BarberSlotReservation[]> {
    if (USE_FIRESTORE_DATA) {
      const docData = await F.fsGetBarberDaySlots(barberUid, date);
      const raw = Array.isArray(docData?.reservations) ? docData.reservations : [];
      return filterActiveReservations(raw);
    }
    return FirebaseMock.bookings
      .filter((b) => (b.barberUid === barberUid || b.barberId === barberUid) && b.date === date && b.status !== 'Rejected')
      .map((b) => ({
        bookingId: b.id,
        startMinute: b.startMinute ?? 600,
        endMinute: b.endMinute ?? 645,
        time: b.time,
        holdExpiresAt: b.holdExpiresAt ?? null,
      }));
  }

  /** Shared fixed service catalog per branch (FINAL DECISION: Section 4.B — no barber-specific pricing). */
  async getServicesForBarber(_barberUid: string, branchId: string): Promise<Array<{ id: string; nameAr: string; nameEn: string; price: number; duration: number }>> {
    const branchSvcs = branchId ? await this.getBranchServices(branchId).catch(() => []) : [];
    return branchSvcs.map((s) => ({
      id: s.id,
      nameAr: s.nameAr,
      nameEn: s.nameEn,
      price: s.price,
      duration: s.duration && s.duration > 0 ? s.duration : DEFAULT_SERVICE_DURATION_MINUTES,
    }));
  }

  async createBooking(booking: Booking): Promise<Booking> {
    const resolvedBranch = isValidBranchId(booking.branchId)
      ? booking.branchId.trim()
      : isValidBranchId(booking.branchName)
        ? booking.branchName.trim()
        : '';
    if (!isValidBranchId(resolvedBranch)) {
      throw new Error('INVALID_BRANCH');
    }

    if (USE_FIRESTORE_DATA) {
      if (!booking.barberUid) {
        throw new Error('INVALID_BARBER');
      }
      const callable = httpsCallable<any, { booking: Booking; idempotent: boolean }>(functions, 'createBooking');
      const res = await callable({
        barberUid: booking.barberUid,
        branchId: resolvedBranch,
        serviceIds: booking.serviceIds || [],
        date: booking.date,
        time: booking.time,
        paymentMethod: booking.paymentMethod || 'salon',
        receiptUrl: booking.receiptUrl || '',
        clientRequestId: booking.clientRequestId,
      });
      return res.data.booking;
    }

    const withReschedule = {
      ...booking,
      branchId: resolvedBranch,
      branchName: resolvedBranch,
      barberName: booking.barberName || booking.barberId,
      rescheduleCount: booking.rescheduleCount ?? 0,
      createdAt: Date.now(),
    } as Booking;
    const existsIn = (list: Booking[]) =>
      list.some(
        (b) =>
          (b.barberId === booking.barberId || (booking.barberUid && b.barberUid === booking.barberUid)) &&
          b.date === booking.date &&
          b.time === booking.time &&
          b.status !== 'Rejected'
      );
    if (existsIn(FirebaseMock.bookings)) throw new Error('SLOT_TAKEN');
    FirebaseMock.bookings.push(withReschedule);
    return withReschedule;
  }

  /** إعادة جدولة موعد: يتطلب أكثر من ساعة قبل الموعد، ومرة واحدة فقط للزبون عبر الدالة السحابية الموثوقة. */
  async requestReschedule(bookingId: string, newDate: string, newTime: string): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<
          { bookingId: string; newDate: string; newTime: string },
          { ok: boolean }
        >(functions, 'rescheduleBooking');
        const res = await callable({ bookingId, newDate, newTime });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'RESCHEDULE_FAILED' };
      }
    }

    const index = FirebaseMock.bookings.findIndex((b) => b.id === bookingId);
    if (index === -1) return { ok: false, error: 'BOOKING_NOT_FOUND' };
    const b = FirebaseMock.bookings[index];
    const count = b.rescheduleCount ?? 0;
    if (count >= 1) return { ok: false, error: 'RESCHEDULE_LIMIT_REACHED' };
    const bookingDateTime = this.getBookingDateTime(b);
    if (!bookingDateTime) return { ok: false, error: 'INVALID_DATE' };
    if (bookingDateTime.getTime() - Date.now() < 60 * 60 * 1000) return { ok: false, error: 'RESCHEDULE_TOO_LATE' };
    const conflict = FirebaseMock.bookings.some(
      (x) => x.id !== bookingId && x.barberId === b.barberId && x.date === newDate && x.time === newTime && x.status !== 'Rejected'
    );
    if (conflict) return { ok: false, error: 'SLOT_TAKEN' };
    FirebaseMock.bookings[index] = {
      ...b,
      date: newDate,
      time: newTime,
      rescheduleCount: count + 1,
    };
    return { ok: true };
  }

  /** إلغاء حجز عبر الدالة السحابية الموثوقة (تحرير الموعد ذرياً مع حفظ السجل). */
  async cancelBooking(bookingId: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<{ bookingId: string; reason?: string }, { ok: boolean }>(functions, 'cancelBooking');
        const res = await callable({ bookingId, ...(reason ? { reason } : {}) });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'CANCEL_FAILED' };
      }
    }
    const index = FirebaseMock.bookings.findIndex((b) => b.id === bookingId);
    if (index === -1) return { ok: false, error: 'BOOKING_NOT_FOUND' };
    FirebaseMock.bookings[index] = { ...FirebaseMock.bookings[index], status: 'Rejected', cancellationReason: reason };
    return { ok: true };
  }

  /** الحلاق أو المدير يضيف حجزاً يدوياً (Walk-in) عبر الدالة السحابية الموثوقة وبأسعار الكتالوج. */
  async createBookingByBarber(params: {
    barberId: string;
    barberUid?: string;
    barberName?: string;
    branchName: string;
    userName: string;
    userPhone?: string;
    service: string;
    serviceIds?: string[];
    date: string;
    time: string;
    paymentMethod?: 'salon' | 'transfer';
    amount?: number;
  }): Promise<{ ok: boolean; id?: string; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      if (!params.barberUid) {
        return { ok: false, error: 'INVALID_BARBER' };
      }
      const serviceIds = Array.isArray(params.serviceIds) && params.serviceIds.length > 0
        ? params.serviceIds
        : [];
      if (serviceIds.length === 0) {
        return { ok: false, error: 'INVALID_SERVICE' };
      }
      try {
        const callable = httpsCallable<any, { booking: Booking; idempotent: boolean }>(functions, 'createStaffBooking');
        const res = await callable({
          barberUid: params.barberUid,
          branchId: params.branchName,
          serviceIds,
          date: params.date,
          time: params.time,
          customerName: params.userName,
          customerPhone: params.userPhone || '',
          paymentMethod: params.paymentMethod || 'salon',
        });
        return { ok: true, id: res.data?.booking?.id };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'STAFF_BOOKING_FAILED' };
      }
    }

    const id = 'booking_' + Date.now();
    const userId = 'walk-in';
    const booking: Booking = {
      id,
      userId,
      userName: params.userName,
      barberId: params.barberId,
      barberUid: params.barberUid,
      barberName: params.barberName || params.barberId,
      branchName: params.branchName,
      branchId: params.branchName,
      service: params.service,
      serviceIds: params.serviceIds,
      date: params.date,
      time: params.time,
      status: 'Approved',
      isWalkIn: true,
      amount: params.amount ?? 0,
      createdAt: Date.now(),
      userPhone: params.userPhone,
    };
    const conflictCheck = (list: Booking[]) =>
      list.some(
        (b) =>
          (b.barberId === params.barberId || (params.barberUid && b.barberUid === params.barberUid)) &&
          b.date === params.date &&
          b.time === params.time &&
          b.status !== 'Rejected'
      );
    if (conflictCheck(FirebaseMock.bookings)) return { ok: false, error: 'SLOT_TAKEN' };
    FirebaseMock.bookings.push(booking);
    return { ok: true, id };
  }

  /** مدير الصالة أو الحلاق يغيّر موعد حجز (أو يقترح موعداً بديلاً) عبر الدالة السحابية الموثوقة. */
  async adminRescheduleBooking(
    bookingId: string,
    newDate: string,
    newTime: string,
    options?: { proposeAlternative?: boolean; reason?: string }
  ): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<
          { bookingId: string; newDate: string; newTime: string; proposeAlternative?: boolean; reason?: string },
          { ok: boolean }
        >(functions, 'rescheduleBooking');
        const res = await callable({
          bookingId,
          newDate,
          newTime,
          ...(options?.proposeAlternative ? { proposeAlternative: true } : {}),
          ...(options?.reason ? { reason: options.reason } : {}),
        });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'RESCHEDULE_FAILED' };
      }
    }
    const index = FirebaseMock.bookings.findIndex((b) => b.id === bookingId);
    if (index === -1) return { ok: false, error: 'BOOKING_NOT_FOUND' };
    const b = FirebaseMock.bookings[index];
    const conflict = FirebaseMock.bookings.some(
      (x) =>
        x.id !== bookingId &&
        x.barberId === b.barberId &&
        x.date === newDate &&
        x.time === newTime &&
        x.status !== 'Rejected'
    );
    if (conflict) return { ok: false, error: 'SLOT_TAKEN' };
    FirebaseMock.bookings[index] = {
      ...b,
      date: newDate,
      time: newTime,
      rescheduledByAdminAt: Date.now(),
    };
    return { ok: true };
  }

  /** الزبون يؤكد موعداً بديلاً مقترحاً من الموظف. */
  async confirmAlternativeReschedule(bookingId: string): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<{ bookingId: string; confirmAlternative: true }, { ok: boolean }>(
          functions,
          'rescheduleBooking'
        );
        const res = await callable({ bookingId, confirmAlternative: true });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'CONFIRM_FAILED' };
      }
    }
    return { ok: true };
  }

  /** تسجيل تقييم الزبون بعد اكتمال الخدمة عبر الدالة السحابية الموثوقة */
  async updateBookingRating(bookingId: string, rating: number, ratingComment?: string): Promise<{ ok: boolean; error?: string }> {
    const r = Math.min(5, Math.max(1, Math.round(rating)));
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<{ bookingId: string; rating: number; comment?: string }, { ok: boolean }>(
          functions,
          'submitBookingReview'
        );
        const res = await callable({ bookingId, rating: r, comment: ratingComment || '' });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'REVIEW_FAILED' };
      }
    }
    const index = FirebaseMock.bookings.findIndex((b) => b.id === bookingId);
    if (index === -1) return { ok: false, error: 'BOOKING_NOT_FOUND' };
    FirebaseMock.bookings[index] = {
      ...FirebaseMock.bookings[index],
      rating: r,
      ratingComment: ratingComment ?? undefined,
    };
    return { ok: true };
  }

  async getBranchServices(branchId: string): Promise<BranchService[]> {
    if (USE_FIRESTORE_DATA) {
      return F.fsGetBranchServices(branchId);
    }
    const list = FirebaseMock.branchServices[branchId];
    return list ? [...list] : [];
  }

  async addBranchService(branchId: string, service: Omit<BranchService, 'id'>): Promise<BranchService> {
    const id = 'svc_' + Date.now();
    const newService: BranchService = { ...service, id };
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsGetBranchServices(branchId);
      await F.fsSetBranchServices(branchId, [...list, newService]);
      return newService;
    }
    if (!FirebaseMock.branchServices[branchId]) FirebaseMock.branchServices[branchId] = [];
    const list = FirebaseMock.branchServices[branchId];
    FirebaseMock.branchServices[branchId] = [...list, newService];
    return newService;
  }

  async updateBranchService(branchId: string, serviceId: string, data: Partial<Omit<BranchService, 'id'>>): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsGetBranchServices(branchId);
      const i = list.findIndex((s) => s.id === serviceId);
      if (i === -1) return false;
      const next = list.map((s, idx) => (idx === i ? { ...s, ...data } : s));
      await F.fsSetBranchServices(branchId, next);
      return true;
    }
    const list = FirebaseMock.branchServices[branchId] || [];
    const i = list.findIndex((s) => s.id === serviceId);
    if (i === -1) return false;
    FirebaseMock.branchServices[branchId] = list.map((s, idx) => (idx === i ? { ...s, ...data } : s));
    return true;
  }

  async deleteBranchService(branchId: string, serviceId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsGetBranchServices(branchId);
      const filtered = list.filter((s) => s.id !== serviceId);
      if (filtered.length === list.length) return false;
      await F.fsSetBranchServices(branchId, filtered);
      return true;
    }
    const list = FirebaseMock.branchServices[branchId] || [];
    const filtered = list.filter((s) => s.id !== serviceId);
    if (filtered.length === list.length) return false;
    FirebaseMock.branchServices[branchId] = filtered;
    return true;
  }

  private getBookingDateTime(booking: Booking): Date | null {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(booking.date)
      ? new Date(booking.date)
      : (() => {
          const m = booking.date.match(/(\d+)/);
          if (!m) return null;
          const day = parseInt(m[1], 10);
          const now = new Date();
          return new Date(now.getFullYear(), now.getMonth(), day);
        })();
    if (!d || isNaN(d.getTime())) return null;
    const timePart = (booking.time || '').trim().split(/\s+/);
    if (timePart.length < 2) return null;
    const [hm, period] = timePart;
    const [h, min] = hm.split(':').map(x => parseInt(x, 10));
    if (Number.isNaN(h)) return null;
    let hour24 = h;
    if (/^(PM|م)/i.test(period) && h !== 12) hour24 = h + 12;
    if (/^(AM|ص)/i.test(period) && h === 12) hour24 = 0;
    d.setHours(hour24, Number.isNaN(min) ? 0 : min, 0, 0);
    return d;
  }

  async getBookings(userId?: string, barberName?: string, branchName?: string, barberUid?: string): Promise<Booking[]> {
    if (USE_FIRESTORE_DATA) {
      if (userId) return F.fsListBookingsForUser(userId);
      if (branchName && barberUid) {
        return F.fsListBookingsForBarber(branchName, barberUid);
      }
      if (branchName) {
        const list = await F.fsListBookingsForBranch(branchName);
        if (barberName) {
          return list.filter((b) => b.barberId === barberName || b.barberName === barberName);
        }
        return list;
      }
      const currentUid = auth?.currentUser?.uid;
      if (currentUid) {
        const tokenResult = await auth!.currentUser!.getIdTokenResult().catch(() => null);
        const claimRole = tokenResult?.claims?.role as string | undefined;
        const claimBranch = tokenResult?.claims?.branchId as string | undefined;
        if (claimRole === 'owner') {
          const all = await F.fsListBookings();
          return barberName ? all.filter((b) => b.barberId === barberName || b.barberName === barberName) : all;
        }
        if ((claimRole === 'branch_manager' || claimRole === 'admin' || claimRole === 'barber') && claimBranch) {
          const list = await F.fsListBookingsForBranch(claimBranch);
          if (barberUid || barberName) {
            return list.filter(
              (b) =>
                (barberUid && b.barberUid === barberUid) ||
                (barberName && (b.barberId === barberName || b.barberName === barberName))
            );
          }
          return list;
        }
        const own = await F.fsListBookingsForUser(currentUid);
        return barberName ? own.filter((b) => b.barberId === barberName || b.barberName === barberName) : own;
      }
      return [];
    }
    if (branchName) {
      const list = FirebaseMock.bookings.filter((b) => b.branchName === branchName);
      if (barberUid || barberName) {
        return list.filter(
          (b) =>
            (barberUid && b.barberUid === barberUid) ||
            (barberName && (b.barberId === barberName || b.barberName === barberName))
        );
      }
      return list;
    }
    if (barberName) return FirebaseMock.bookings.filter((b) => b.barberId === barberName);
    if (userId) return FirebaseMock.bookings.filter((b) => b.userId === userId);
    return [...FirebaseMock.bookings];
  }

  async updateBookingStatus(id: string, status: BookingStatus, reason?: string) {
    if (USE_FIRESTORE_DATA) {
      const action = status === 'Approved' ? 'approve' : status === 'Rejected' ? 'reject' : null;
      if (!action) return;
      const callable = httpsCallable<{ bookingId: string; action: 'approve' | 'reject'; reason?: string }, { ok: boolean }>(
        functions,
        'updateBookingStatus'
      );
      await callable({ bookingId: id, action, ...(reason ? { reason } : {}) });
      return;
    }
    const index = FirebaseMock.bookings.findIndex((x) => x.id === id);
    if (index !== -1) {
      FirebaseMock.bookings[index] = { ...FirebaseMock.bookings[index], status };
    }
  }

  async verifyBookingPayment(bookingId: string): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      try {
        const callable = httpsCallable<{ bookingId: string; action: 'verify_payment' }, { ok: boolean }>(
          functions,
          'updateBookingStatus'
        );
        const res = await callable({ bookingId, action: 'verify_payment' });
        return { ok: Boolean(res.data?.ok) };
      } catch (err: any) {
        return { ok: false, error: err?.message || err?.code || 'VERIFY_PAYMENT_FAILED' };
      }
    }
    const index = FirebaseMock.bookings.findIndex((x) => x.id === bookingId);
    if (index !== -1) {
      FirebaseMock.bookings[index] = { ...FirebaseMock.bookings[index], paymentStatus: 'verified' };
    }
    return { ok: true };
  }

  async compressAndUploadReceipt(file: File): Promise<string> {
    const MAX_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      throw new Error('RECEIPT_TOO_LARGE');
    }
    const validType = file.type.startsWith('image/') || file.type === 'application/pdf';
    if (!validType) {
      throw new Error('INVALID_RECEIPT_FILE_TYPE');
    }
    if (IS_DEMO_FIREBASE) {
      return URL.createObjectURL(file);
    }
    if (!storage || !auth?.currentUser?.uid) {
      throw new Error('STORAGE_UNAVAILABLE');
    }
    const uid = auth.currentUser.uid;
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `receipts/${uid}/${Date.now()}_${safeName}`;
    const r = ref(storage, path);
    await uploadBytes(r, file, {
      contentType: file.type,
      customMetadata: { uploadedBy: uid },
    });
    return await getDownloadURL(r);
  }

  async uploadUserAvatar(uid: string, file: File): Promise<string> {
    const MAX_BYTES = 5 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      throw new Error('AVATAR_TOO_LARGE');
    }
    if (!file.type.startsWith('image/')) {
      throw new Error('INVALID_AVATAR_TYPE');
    }
    if (IS_DEMO_FIREBASE || !storage) {
      return URL.createObjectURL(file);
    }
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const r = ref(storage, `avatars/${uid}/${Date.now()}_${safeName}`);
    await uploadBytes(r, file, { contentType: file.type });
    return await getDownloadURL(r);
  }

  // طريقة مساعدة للاختبار: الحصول على مستخدم حسب الدور
  getTestUserByRole(role: Role): User | null {
    const users = Array.from(this.users.values());
    if (isManagerOrOwnerRole(role)) {
      return users.find(u => isManagerOrOwnerRole(u.role)) || null;
    }
    return users.find(u => u.role === role) || null;
  }

  async getBarbers(branchId?: string): Promise<User[]> {
    if (USE_FIRESTORE_DATA && db) {
      const q = branchId
        ? query(collection(db, 'users'), where('role', '==', 'barber'), where('branchId', '==', branchId))
        : query(collection(db, 'users'), where('role', '==', 'barber'));
      const snap = await getDocs(q);
      return snap.docs.map((d) => {
        const data = d.data() as User;
        return { ...data, uid: data.uid || d.id };
      });
    }
    return Array.from(this.users.values()).filter(
      (u) => u.role === 'barber' && (!branchId || u.branchId === branchId)
    );
  }

  /** Owner-only listing of registered user accounts for role assignment via `setUserRole`. */
  async getAllUsers(): Promise<User[]> {
    if (USE_FIRESTORE_DATA && db) {
      const snap = await getDocs(collection(db, 'users'));
      return snap.docs.map((d) => {
        const data = d.data() as User;
        return { ...data, uid: data.uid || d.id };
      });
    }
    return Array.from(this.users.values());
  }

  /** Customer-safe active barbers read strictly from `publicBarbers` projection (never private `users`). */
  async getActiveBarbers(branchId?: string): Promise<PublicBarber[]> {
    if (USE_FIRESTORE_DATA) {
      const docs = await F.fsListPublicBarbers(branchId);
      return docs
        .map((d) => mapPublicBarberDocToPublicBarber(d))
        .filter((b): b is PublicBarber => b !== null);
    }
    const raw = await this.getBarbers(branchId);
    return raw
      .map((u) => mapUserToPublicBarber(u))
      .filter((b): b is PublicBarber => b !== null);
  }

  /** Customer-safe branch list sourced from Firestore `branchSettings` (fallback to configured `branchCatalog` IDs). */
  async getPublicBranches(): Promise<PublicBranch[]> {
    if (USE_FIRESTORE_DATA) {
      const settingsList = await F.fsListBranchSettings();
      const mapped = settingsList
        .map((s) => mapBranchSettingsToPublicBranch(s))
        .filter((b): b is PublicBranch => b !== null);
      if (mapped.length > 0) {
        return mapped;
      }
      const catalogIds = await F.fsListBranchCatalogIds();
      return catalogIds
        .filter((id) => isValidBranchId(id))
        .map((id) => ({
          id,
          branchId: id,
          name: id,
          location: '',
          image: DEFAULT_BRANCH_IMAGE,
        }));
    }

    return [
      { id: 'Olaya Main', branchId: 'Olaya Main', name: 'Olaya Main', location: 'الرياض، شارع العليا', image: DEFAULT_BRANCH_IMAGE },
      { id: 'Tahlia Branch', branchId: 'Tahlia Branch', name: 'Tahlia Branch', location: 'الرياض، شارع التحلية', image: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&q=80' },
      { id: 'Nakheel Mall', branchId: 'Nakheel Mall', name: 'Nakheel Mall', location: 'الرياض، النخيل مول', image: 'https://images.unsplash.com/photo-1599351473299-d8395069d2a1?auto=format&fit=crop&q=80' },
    ];
  }

  async updateBarber(uid: string, patch: { branchId?: string; disabled?: boolean }): Promise<boolean> {
    if (USE_FIRESTORE_DATA && db) {
      // Branch reassignment MUST go through `setUserRole` so Auth Custom Claims stay synchronized
      if (patch.branchId !== undefined) {
        const callable = httpsCallable<
          { targetUid: string; role: 'barber'; branchId: string },
          { success: boolean }
        >(functions, 'setUserRole');
        await callable({ targetUid: uid, role: 'barber', branchId: patch.branchId });
      }
      if (patch.disabled !== undefined) {
        await updateDoc(doc(db, 'users', uid), { disabled: patch.disabled });
      }
      const cached = this.users.get(uid);
      if (cached) this.users.set(uid, { ...cached, ...patch });
      return true;
    }
    const user = this.users.get(uid);
    if (!user) return false;
    this.users.set(uid, { ...user, ...patch });
    return true;
  }

  async setUserRole(targetUid: string, role: 'owner' | 'branch_manager' | 'barber' | 'customer', branchId?: string | null): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true };
    try {
      const callable = httpsCallable<
        { targetUid: string; role: string; branchId?: string | null },
        { success: boolean }
      >(functions, 'setUserRole');
      const res = await callable({ targetUid, role, branchId: branchId ?? null });
      return { ok: Boolean(res.data?.success) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'SET_ROLE_FAILED' };
    }
  }

  async markBookingCompleted(bookingId: string): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) {
      const idx = FirebaseMock.bookings.findIndex((b) => b.id === bookingId);
      if (idx !== -1) FirebaseMock.bookings[idx] = { ...FirebaseMock.bookings[idx], status: 'Completed' };
      return { ok: true };
    }
    try {
      const callable = httpsCallable<{ bookingId: string; action: 'complete' }, { ok: boolean }>(
        functions,
        'updateBookingStatus'
      );
      const res = await callable({ bookingId, action: 'complete' });
      return { ok: Boolean(res.data?.ok) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'COMPLETE_FAILED' };
    }
  }

  async setBarberUnavailability(params: { returnEarly?: boolean; startUtcMs?: number; endUtcMs?: number; reason?: string }): Promise<{ ok: boolean; conflicts?: any[]; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true, conflicts: [] };
    try {
      const callable = httpsCallable<any, { ok: boolean; conflicts?: any[] }>(functions, 'setBarberUnavailability');
      const res = await callable(params);
      return { ok: Boolean(res.data?.ok), conflicts: res.data?.conflicts || [] };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'UNAVAILABILITY_FAILED' };
    }
  }

  async getBarberAvailabilityDoc(barberUid: string): Promise<BarberAvailability | null> {
    if (USE_FIRESTORE_DATA) return F.fsGetBarberAvailabilityDoc(barberUid);
    return FirebaseMock.barberAvailability.find((a) => a.barberUid === barberUid || a.barberId === barberUid) || null;
  }

  async manageBranchClosure(params: {
    action: 'create' | 'update' | 'delete';
    closureId?: string;
    branchIds?: string[];
    date?: string;
    isFullDay?: boolean;
    startTime?: string;
    endTime?: string;
    title?: string;
    reason?: string;
    type?: 'holiday' | 'exceptional';
  }): Promise<{ ok: boolean; cancelledCount?: number; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true, cancelledCount: 0 };
    try {
      const callable = httpsCallable<any, { ok: boolean; cancelledCount?: number }>(functions, 'manageBranchClosure');
      const res = await callable(params);
      return { ok: Boolean(res.data?.ok), cancelledCount: res.data?.cancelledCount };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'CLOSURE_FAILED' };
    }
  }

  async getBranchClosures(branchId?: string): Promise<BranchClosure[]> {
    if (USE_FIRESTORE_DATA) return F.fsListBranchClosures(branchId);
    return [];
  }

  async requestBookingCancellation(bookingId: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true };
    try {
      const callable = httpsCallable<{ bookingId: string; reason?: string }, { ok: boolean }>(
        functions,
        'requestBookingCancellation'
      );
      const res = await callable({ bookingId, reason });
      return { ok: Boolean(res.data?.ok) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'CANCEL_REQUEST_FAILED' };
    }
  }

  async respondToCancellationRequest(bookingId: string, decision: 'approve' | 'reject', reason?: string): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true };
    try {
      const callable = httpsCallable<{ bookingId: string; decision: 'approve' | 'reject'; reason?: string }, { ok: boolean }>(
        functions,
        'respondToCancellationRequest'
      );
      const res = await callable({ bookingId, decision, reason });
      return { ok: Boolean(res.data?.ok) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'RESPOND_CANCEL_FAILED' };
    }
  }

  async setBarberCustomerBlock(customerUid: string, blocked: boolean, reason?: string, barberUid?: string): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true };
    try {
      const callable = httpsCallable<any, { ok: boolean }>(functions, 'setBarberCustomerBlock');
      const res = await callable({ customerUid, blocked, reason, ...(barberUid ? { barberUid } : {}) });
      return { ok: Boolean(res.data?.ok) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'BLOCK_FAILED' };
    }
  }

  async getBarberBlocks(barberUid: string): Promise<BarberBlock[]> {
    if (USE_FIRESTORE_DATA) return F.fsListBarberBlocks(barberUid);
    return [];
  }

  async getBarberReviews(barberUid: string): Promise<BarberReview[]> {
    if (USE_FIRESTORE_DATA) return F.fsListBarberReviews(barberUid);
    return [];
  }

  async getUserNotifications(uid: string): Promise<PersistentNotification[]> {
    if (USE_FIRESTORE_DATA) return F.fsListNotificationsForUser(uid);
    return [];
  }

  async markNotificationRead(notifId: string): Promise<void> {
    if (USE_FIRESTORE_DATA) await F.fsMarkNotificationRead(notifId);
  }

  async getRefunds(branchId?: string): Promise<RefundRecord[]> {
    if (USE_FIRESTORE_DATA) return F.fsListRefunds(branchId);
    return [];
  }

  async recordManualRefund(params: { refundId: string; amount: number; date: string; method: string; reference?: string; notes?: string }): Promise<{ ok: boolean; error?: string }> {
    if (!USE_FIRESTORE_DATA) return { ok: true };
    try {
      const callable = httpsCallable<any, { ok: boolean }>(functions, 'recordManualRefund');
      const res = await callable(params);
      return { ok: Boolean(res.data?.ok) };
    } catch (err: any) {
      return { ok: false, error: err?.message || err?.code || 'REFUND_FAILED' };
    }
  }

  // دوال المالية
  async createFinancialRecord(record: Omit<FinancialRecord, 'id' | 'createdAt'>): Promise<string> {
    const id = 'fin_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    const newRecord: FinancialRecord = {
      ...record,
      id,
      createdAt: Date.now()
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsAddFinancialRecord(newRecord);
      return id;
    }
    FirebaseMock.financialRecords.push(newRecord);
    return id;
  }

  async getFinancialRecords(branchId?: string, startDate?: string, endDate?: string): Promise<FinancialRecord[]> {
    let records: FinancialRecord[];
    if (USE_FIRESTORE_DATA) {
      records = await F.fsListFinancialRecords(branchId);
    } else {
      records = [...FirebaseMock.financialRecords];
      if (branchId) {
        records = records.filter((r) => r.branchId === branchId);
      }
    }
    if (startDate) {
      records = records.filter((r) => r.date >= startDate);
    }
    if (endDate) {
      records = records.filter((r) => r.date <= endDate);
    }
    return records.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getBarberRevenue(barberId: string, period: 'day' | 'week' | 'month' = 'month', branchId?: string, barberName?: string): Promise<number> {
    const now = new Date();
    let startDate: Date;
    if (period === 'day') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (period === 'week') {
      startDate = new Date(now);
      startDate.setDate(now.getDate() - 7);
    } else {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }
    const startDateStr =
      period === 'day'
        ? getIstanbulTodayIso()
        : period === 'week'
          ? getIstanbulDateOffsetIso(-7)
          : `${getIstanbulTodayIso().slice(0, 8)}01`;

    const allBookings = USE_FIRESTORE_DATA
      ? branchId
        ? await F.fsListBookingsForBarber(branchId, barberId)
        : await this.getBookings(undefined, barberName, branchId, barberId)
      : FirebaseMock.bookings;
    const bookings = allBookings.filter(
      (b) =>
        (b.barberUid === barberId || b.barberId === barberId || (barberName && b.barberId === barberName)) &&
        (b.status === 'Approved' || b.status === 'Completed') &&
        b.date >= startDateStr
    );
    return bookings.reduce((sum, b) => sum + b.amount, 0);
  }

  async calculateProfitLoss(branchId: string, period: 'day' | 'week' | 'month' = 'month'): Promise<{
    revenue: number;
    expenses: number;
    profit: number;
    profitMargin: number;
  }> {
    const startDateStr =
      period === 'day'
        ? getIstanbulTodayIso()
        : period === 'week'
          ? getIstanbulDateOffsetIso(-7)
          : `${getIstanbulTodayIso().slice(0, 8)}01`;

    const [records, branchBookings] = await Promise.all([
      this.getFinancialRecords(branchId, startDateStr),
      this.getBookings(undefined, undefined, branchId),
    ]);
    const manualRevenue = records
      .filter((r) => r.type === 'revenue')
      .reduce((sum, r) => sum + r.amount, 0);
    const bookingRevenue = branchBookings
      .filter((b) => (b.status === 'Approved' || b.status === 'Completed') && b.date >= startDateStr)
      .reduce((sum, b) => sum + (b.amount || 0), 0);
    const revenue = bookingRevenue + manualRevenue;
    const expenses = records
      .filter((r) => r.type === 'expense')
      .reduce((sum, r) => sum + r.amount, 0);
    const profit = revenue - expenses;
    const profitMargin = revenue > 0 ? (profit / revenue) * 100 : 0;

    return { revenue, expenses, profit, profitMargin };
  }

  async getBarberPerformance(branchId?: string): Promise<Array<{
    barberId: string;
    barberName: string;
    totalBookings: number;
    approvedBookings: number;
    rejectedBookings: number;
    totalRevenue: number;
    acceptanceRate: number;
  }>> {
    const allB = USE_FIRESTORE_DATA
      ? branchId
        ? await F.fsListBookingsForBranch(branchId)
        : await F.fsListBookings()
      : FirebaseMock.bookings;
    const bookings = branchId ? allB.filter((b) => b.branchName === branchId) : allB;

    const barberMap = new Map<string, {
      barberId: string;
      barberName: string;
      totalBookings: number;
      approvedBookings: number;
      rejectedBookings: number;
      totalRevenue: number;
    }>();

    bookings.forEach(b => {
      if (!barberMap.has(b.barberId)) {
        barberMap.set(b.barberId, {
          barberId: b.barberId,
          barberName: b.barberId,
          totalBookings: 0,
          approvedBookings: 0,
          rejectedBookings: 0,
          totalRevenue: 0
        });
      }
      const stats = barberMap.get(b.barberId)!;
      stats.totalBookings++;
      if (b.status === 'Approved') {
        stats.approvedBookings++;
        stats.totalRevenue += b.amount;
      } else if (b.status === 'Rejected') {
        stats.rejectedBookings++;
      }
    });

    return Array.from(barberMap.values()).map(stats => ({
      ...stats,
      acceptanceRate: stats.totalBookings > 0 
        ? (stats.approvedBookings / stats.totalBookings) * 100 
        : 0
    }));
  }

  async createSalary(salary: Salary): Promise<void> {
    if (USE_FIRESTORE_DATA) {
      await F.fsUpsertSalary(salary);
      return;
    }
    const existing = FirebaseMock.salaries.findIndex(
      (s) => s.barberId === salary.barberId && s.branchId === salary.branchId
    );
    if (existing >= 0) {
      FirebaseMock.salaries[existing] = salary;
    } else {
      FirebaseMock.salaries.push(salary);
    }
  }

  async getSalaries(branchId?: string, barberUid?: string): Promise<Salary[]> {
    if (USE_FIRESTORE_DATA) {
      return F.fsListSalaries(branchId, barberUid);
    }
    let list = [...FirebaseMock.salaries];
    if (branchId) list = list.filter((s) => s.branchId === branchId);
    if (barberUid) list = list.filter((s) => s.barberUid === barberUid || s.barberId === barberUid);
    return list;
  }

  // ========== ميزات الزبون ==========
  
  async addFavorite(userId: string, barberId: string, barberName: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsListFavorites(userId);
      if (list.some((f) => f.barberId === barberId)) return false;
      await F.fsAddFavorite({ userId, barberId, barberName, createdAt: Date.now() });
      return true;
    }
    const exists = FirebaseMock.favorites.some((f) => f.userId === userId && f.barberId === barberId);
    if (exists) return false;
    FirebaseMock.favorites.push({ userId, barberId, barberName, createdAt: Date.now() });
    return true;
  }

  async removeFavorite(userId: string, barberId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsListFavorites(userId);
      if (!list.some((f) => f.barberId === barberId)) return false;
      await F.fsRemoveFavorite(userId, barberId);
      return true;
    }
    const index = FirebaseMock.favorites.findIndex((f) => f.userId === userId && f.barberId === barberId);
    if (index === -1) return false;
    FirebaseMock.favorites.splice(index, 1);
    return true;
  }

  async getFavorites(userId: string): Promise<Favorite[]> {
    if (USE_FIRESTORE_DATA) {
      return F.fsListFavorites(userId);
    }
    return FirebaseMock.favorites.filter((f) => f.userId === userId);
  }

  async isFavorite(userId: string, barberId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsListFavorites(userId);
      return list.some((f) => f.barberId === barberId);
    }
    return FirebaseMock.favorites.some((f) => f.userId === userId && f.barberId === barberId);
  }

  async getCoupons(branchId?: string): Promise<Coupon[]> {
    const now = Date.now();
    const pool = USE_FIRESTORE_DATA ? await F.fsListCoupons() : FirebaseMock.coupons;
    return pool.filter((c) => {
      if (!c.isActive) return false;
      const validFrom = new Date(c.validFrom).getTime();
      const validTo = new Date(c.validTo).getTime();
      if (now < validFrom || now > validTo) return false;
      if (c.usageLimit && c.usedCount >= c.usageLimit) return false;
      if (branchId && c.branchId && c.branchId !== branchId) return false;
      return true;
    });
  }

  async validateCoupon(code: string, amount: number, branchId?: string): Promise<{ valid: boolean; discount: number; error?: string }> {
    const pool = USE_FIRESTORE_DATA ? await F.fsListCoupons() : FirebaseMock.coupons;
    const coupon = pool.find((c) => c.code.toUpperCase() === code.toUpperCase());
    if (!coupon) return { valid: false, discount: 0, error: 'INVALID_CODE' };
    if (!coupon.isActive) return { valid: false, discount: 0, error: 'INACTIVE' };
    const now = Date.now();
    const validFrom = new Date(coupon.validFrom).getTime();
    const validTo = new Date(coupon.validTo).getTime();
    if (now < validFrom || now > validTo) return { valid: false, discount: 0, error: 'EXPIRED' };
    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) return { valid: false, discount: 0, error: 'LIMIT_REACHED' };
    if (coupon.minAmount && amount < coupon.minAmount) return { valid: false, discount: 0, error: 'MIN_AMOUNT_NOT_MET' };
    if (branchId && coupon.branchId && coupon.branchId !== branchId) return { valid: false, discount: 0, error: 'BRANCH_MISMATCH' };
    
    let discount = 0;
    if (coupon.discountType === 'percentage') {
      discount = (amount * coupon.discountValue) / 100;
      if (coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount);
    } else {
      discount = coupon.discountValue;
    }
    return { valid: true, discount };
  }

  async useCoupon(code: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      return F.fsIncrementCouponUse(code);
    }
    const coupon = FirebaseMock.coupons.find((c) => c.code.toUpperCase() === code.toUpperCase());
    if (!coupon) return false;
    coupon.usedCount++;
    return true;
  }

  async getReferralCode(userId: string): Promise<string> {
    if (USE_FIRESTORE_DATA) {
      let referral = await F.fsGetReferral(userId);
      if (!referral) {
        const code = 'REF' + userId.substring(0, 6).toUpperCase();
        referral = { userId, referralCode: code, referredUsers: [], rewardsEarned: 0, createdAt: Date.now() };
        await F.fsSetReferral(referral);
      }
      return referral.referralCode;
    }
    let referral = FirebaseMock.referrals.find((r) => r.userId === userId);
    if (!referral) {
      const code = 'REF' + userId.substring(0, 6).toUpperCase();
      referral = { userId, referralCode: code, referredUsers: [], rewardsEarned: 0, createdAt: Date.now() };
      FirebaseMock.referrals.push(referral);
    }
    return referral.referralCode;
  }

  async applyReferralCode(code: string, newUserId: string): Promise<{ ok: boolean; error?: string }> {
    if (USE_FIRESTORE_DATA) {
      // Referrals are user-scoped; cross-user referral redemption requires a trusted backend function.
      return { ok: false, error: 'REFERRAL_REQUIRES_BACKEND' };
    }
    const referral = FirebaseMock.referrals.find((r) => r.referralCode === code);
    if (!referral) return { ok: false, error: 'INVALID_CODE' };
    if (referral.userId === newUserId) return { ok: false, error: 'SELF_REFERRAL' };
    if (referral.referredUsers.includes(newUserId)) return { ok: false, error: 'ALREADY_USED' };
    referral.referredUsers.push(newUserId);
    referral.rewardsEarned += 50;
    return { ok: true };
  }

  async getPaymentHistory(userId: string): Promise<PaymentHistory[]> {
    if (USE_FIRESTORE_DATA) {
      return (await F.fsListPaymentHistory(userId)).sort((a, b) => b.createdAt - a.createdAt);
    }
    return FirebaseMock.paymentHistory.filter((p) => p.userId === userId).sort((a, b) => b.createdAt - a.createdAt);
  }

  async addPaymentHistory(payment: Omit<PaymentHistory, 'id' | 'createdAt'>): Promise<PaymentHistory> {
    const id = 'pay_' + Date.now();
    const newPayment: PaymentHistory = { ...payment, id, createdAt: Date.now() };
    if (USE_FIRESTORE_DATA) {
      await F.fsAddPaymentHistory(newPayment);
      return newPayment;
    }
    FirebaseMock.paymentHistory.push(newPayment);
    return newPayment;
  }

  async getNotificationSettings(userId: string): Promise<NotificationSettings> {
    const defaults: NotificationSettings = {
      userId,
      enabled: true,
      reminderMinutes: [30, 60, 1440],
      bookingReminders: true,
      promotionalNotifications: true,
    };
    if (USE_FIRESTORE_DATA) {
      const s = await F.fsGetNotificationSettings(userId);
      if (s) return s;
      await F.fsSetNotificationSettings(defaults);
      return defaults;
    }
    let settings = FirebaseMock.notificationSettings.find((s) => s.userId === userId);
    if (!settings) {
      settings = defaults;
      FirebaseMock.notificationSettings.push(settings);
    }
    return settings;
  }

  async updateNotificationSettings(userId: string, updates: Partial<NotificationSettings>): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const cur = await this.getNotificationSettings(userId);
      await F.fsSetNotificationSettings({ ...cur, ...updates, userId });
      return true;
    }
    const index = FirebaseMock.notificationSettings.findIndex((s) => s.userId === userId);
    if (index === -1) {
      FirebaseMock.notificationSettings.push({ userId, ...updates } as NotificationSettings);
    } else {
      FirebaseMock.notificationSettings[index] = { ...FirebaseMock.notificationSettings[index], ...updates };
    }
    return true;
  }

  // ========== ميزات الحلاق ==========

  async setBarberAvailability(
    barberId: string,
    status: AvailabilityStatus,
    meta?: { barberName?: string; branchId?: string }
  ): Promise<boolean> {
    const availability: BarberAvailability = {
      barberId,
      barberUid: barberId,
      barberName: meta?.barberName,
      branchId: meta?.branchId,
      status,
      updatedAt: Date.now(),
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsSetBarberAvailability(availability);
      return true;
    }
    const index = FirebaseMock.barberAvailability.findIndex((a) => a.barberId === barberId);
    if (index === -1) {
      FirebaseMock.barberAvailability.push(availability);
    } else {
      FirebaseMock.barberAvailability[index] = availability;
    }
    return true;
  }

  async getBarberAvailability(barberId: string, fallbackName?: string): Promise<AvailabilityStatus> {
    if (USE_FIRESTORE_DATA) {
      const a = await F.fsGetBarberAvailability(barberId);
      if (a) return a.status;
      if (fallbackName && fallbackName !== barberId) {
        const legacy = await F.fsGetBarberAvailability(fallbackName);
        if (legacy) return legacy.status;
      }
      return 'available';
    }
    const availability = FirebaseMock.barberAvailability.find(
      (a) => a.barberId === barberId || (fallbackName && a.barberId === fallbackName)
    );
    return availability?.status || 'available';
  }

  async setWorkingHours(
    barberId: string,
    hours: WorkingHours['days'],
    meta?: { barberName?: string; branchId?: string }
  ): Promise<boolean> {
    const workingHours: WorkingHours = {
      barberId,
      barberUid: barberId,
      barberName: meta?.barberName,
      branchId: meta?.branchId,
      days: hours,
      updatedAt: Date.now(),
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsSetWorkingHours(workingHours);
      return true;
    }
    const index = FirebaseMock.workingHours.findIndex((w) => w.barberId === barberId);
    if (index === -1) {
      FirebaseMock.workingHours.push(workingHours);
    } else {
      FirebaseMock.workingHours[index] = workingHours;
    }
    return true;
  }

  async getWorkingHours(barberId: string, fallbackName?: string): Promise<WorkingHours | null> {
    if (USE_FIRESTORE_DATA) {
      const w = await F.fsGetWorkingHours(barberId);
      if (w) return w;
      if (fallbackName && fallbackName !== barberId) {
        return F.fsGetWorkingHours(fallbackName);
      }
      return null;
    }
    return FirebaseMock.workingHours.find((w) => w.barberId === barberId || (fallbackName && w.barberId === fallbackName)) || null;
  }

  async addCustomerNote(
    barberId: string,
    userId: string,
    userName: string,
    note: string,
    meta?: { barberName?: string; branchId?: string }
  ): Promise<CustomerNote> {
    const id = 'note_' + Date.now();
    const newNote: CustomerNote = {
      id,
      barberId,
      barberUid: barberId,
      barberName: meta?.barberName,
      branchId: meta?.branchId,
      userId,
      userName,
      note,
      createdAt: Date.now(),
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsAddCustomerNote(newNote);
      return newNote;
    }
    FirebaseMock.customerNotes.push(newNote);
    return newNote;
  }

  async getCustomerNotes(barberId: string, userId?: string): Promise<CustomerNote[]> {
    if (USE_FIRESTORE_DATA) {
      let notes = await F.fsListCustomerNotes(barberId);
      if (userId) notes = notes.filter((n) => n.userId === userId);
      return notes.sort((a, b) => b.createdAt - a.createdAt);
    }
    let notes = FirebaseMock.customerNotes.filter((n) => n.barberUid === barberId || n.barberId === barberId);
    if (userId) notes = notes.filter((n) => n.userId === userId);
    return notes.sort((a, b) => b.createdAt - a.createdAt);
  }

  async deleteCustomerNote(noteId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      await F.fsDeleteCustomerNote(noteId);
      return true;
    }
    const index = FirebaseMock.customerNotes.findIndex((n) => n.id === noteId);
    if (index === -1) return false;
    FirebaseMock.customerNotes.splice(index, 1);
    return true;
  }

  async addBarberService(
    barberId: string,
    service: Omit<BarberService, 'id' | 'barberId' | 'createdAt'>,
    meta?: { barberName?: string; branchId?: string }
  ): Promise<BarberService> {
    const id = 'bsvc_' + Date.now();
    const newService: BarberService = {
      ...service,
      id,
      barberId,
      barberUid: barberId,
      barberName: meta?.barberName,
      branchId: meta?.branchId,
      createdAt: Date.now(),
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsAddBarberService(newService);
      return newService;
    }
    FirebaseMock.barberServices.push(newService);
    return newService;
  }

  async getBarberServices(barberId: string): Promise<BarberService[]> {
    if (USE_FIRESTORE_DATA) {
      const list = await F.fsListBarberServices(barberId);
      return list.filter((s) => s.isActive);
    }
    return FirebaseMock.barberServices.filter(
      (s) => (s.barberUid === barberId || s.barberId === barberId) && s.isActive
    );
  }

  async updateBarberService(serviceId: string, updates: Partial<Omit<BarberService, 'id' | 'barberId' | 'createdAt'>>): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      await F.fsPatchBarberService(serviceId, updates);
      return true;
    }
    const index = FirebaseMock.barberServices.findIndex((s) => s.id === serviceId);
    if (index === -1) return false;
    FirebaseMock.barberServices[index] = { ...FirebaseMock.barberServices[index], ...updates };
    return true;
  }

  async deleteBarberService(serviceId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      await F.fsPatchBarberService(serviceId, { isActive: false });
      return true;
    }
    const index = FirebaseMock.barberServices.findIndex((s) => s.id === serviceId);
    if (index === -1) return false;
    FirebaseMock.barberServices[index].isActive = false;
    return true;
  }

  async generateBarberReport(
    barberId: string,
    period: 'day' | 'week' | 'month',
    date: string,
    branchId?: string,
    barberName?: string
  ): Promise<BarberReport> {
    const allBookings = USE_FIRESTORE_DATA
      ? branchId
        ? await F.fsListBookingsForBranch(branchId)
        : await this.getBookings(undefined, barberName, branchId, barberId)
      : FirebaseMock.bookings;
    const bookings = allBookings.filter(
      (b) => b.barberUid === barberId || b.barberId === barberId || (barberName && b.barberId === barberName)
    );
    const reportDate = new Date(date);
    let filteredBookings: Booking[] = [];
    
    if (period === 'day') {
      filteredBookings = bookings.filter(b => b.date === date);
    } else if (period === 'week') {
      const weekStart = new Date(reportDate);
      weekStart.setDate(reportDate.getDate() - reportDate.getDay());
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      filteredBookings = bookings.filter(b => {
        const bookingDate = new Date(b.date);
        return bookingDate >= weekStart && bookingDate <= weekEnd;
      });
    } else {
      filteredBookings = bookings.filter(b => {
        const bookingDate = new Date(b.date);
        return bookingDate.getMonth() === reportDate.getMonth() && bookingDate.getFullYear() === reportDate.getFullYear();
      });
    }

    const completedBookings = filteredBookings.filter(b => b.status === 'Approved');
    const cancelledBookings = filteredBookings.filter(b => b.status === 'Rejected');
    const totalRevenue = completedBookings.reduce((sum, b) => sum + (b.amount || 0), 0);
    const ratings = completedBookings.filter(b => b.rating).map(b => b.rating!);
    const averageRating = ratings.length > 0 ? ratings.reduce((sum, r) => sum + r, 0) / ratings.length : 0;

    // حساب أوقات الذروة
    const hourCounts: Record<string, number> = {};
    completedBookings.forEach(b => {
      const hour = b.time.split(':')[0] + (b.time.includes('PM') && parseInt(b.time) !== 12 ? 12 : 0);
      hourCounts[hour] = (hourCounts[hour] || 0) + 1;
    });
    const peakHours = Object.entries(hourCounts)
      .map(([hour, count]) => ({ hour, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const report: BarberReport = {
      barberId,
      barberUid: barberId,
      barberName,
      branchId,
      period,
      date,
      totalBookings: filteredBookings.length,
      completedBookings: completedBookings.length,
      cancelledBookings: cancelledBookings.length,
      totalRevenue,
      averageRating,
      peakHours
    };

    if (USE_FIRESTORE_DATA) {
      await F.fsAddBarberReport(report);
    } else {
      FirebaseMock.barberReports.push(report);
    }
    return report;
  }

  // ========== ميزات صاحب الصالة ==========

  async createCoupon(coupon: Omit<Coupon, 'id' | 'usedCount' | 'createdAt'>): Promise<Coupon> {
    const id = 'coupon_' + Date.now();
    const newCoupon: Coupon = { ...coupon, id, usedCount: 0, createdAt: Date.now() };
    if (USE_FIRESTORE_DATA) {
      await F.fsSetCoupon(newCoupon);
      return newCoupon;
    }
    FirebaseMock.coupons.push(newCoupon);
    return newCoupon;
  }

  async updateCoupon(couponId: string, updates: Partial<Omit<Coupon, 'id' | 'createdAt'>>): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      await F.fsUpdateCoupon(couponId, updates);
      return true;
    }
    const index = FirebaseMock.coupons.findIndex((c) => c.id === couponId);
    if (index === -1) return false;
    FirebaseMock.coupons[index] = { ...FirebaseMock.coupons[index], ...updates };
    return true;
  }

  async deleteCoupon(couponId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      await F.fsDeleteCoupon(couponId);
      return true;
    }
    const index = FirebaseMock.coupons.findIndex((c) => c.id === couponId);
    if (index === -1) return false;
    FirebaseMock.coupons.splice(index, 1);
    return true;
  }

  async getAllCoupons(branchId?: string): Promise<Coupon[]> {
    let coupons = USE_FIRESTORE_DATA ? await F.fsListCoupons() : [...FirebaseMock.coupons];
    if (branchId) coupons = coupons.filter((c) => !c.branchId || c.branchId === branchId);
    return coupons.sort((a, b) => b.createdAt - a.createdAt);
  }

  async createBulkNotification(notification: Omit<BulkNotification, 'id' | 'createdAt'>): Promise<BulkNotification> {
    const id = 'notif_' + Date.now();
    const newNotification: BulkNotification = { ...notification, id, createdAt: Date.now() };
    if (USE_FIRESTORE_DATA) {
      await F.fsCreateBulkNotification(newNotification);
      return newNotification;
    }
    FirebaseMock.bulkNotifications.push(newNotification);
    return newNotification;
  }

  async getBulkNotifications(branchId: string): Promise<BulkNotification[]> {
    if (USE_FIRESTORE_DATA) {
      return F.fsListBulkNotifications(branchId);
    }
    return FirebaseMock.bulkNotifications.filter((n) => n.branchId === branchId).sort((a, b) => b.createdAt - a.createdAt);
  }

  async sendBulkNotification(notificationId: string): Promise<boolean> {
    if (USE_FIRESTORE_DATA) {
      const notification = await F.fsGetBulkNotification(notificationId);
      if (!notification) return false;
      await F.fsPatchBulkNotification(notificationId, { status: 'sent', sentAt: Date.now() });
      return true;
    }
    const notification = FirebaseMock.bulkNotifications.find((n) => n.id === notificationId);
    if (!notification) return false;
    notification.status = 'sent';
    notification.sentAt = Date.now();
    return true;
  }

  async getCustomerAnalytics(branchId: string, period: 'day' | 'week' | 'month' | 'year', date: string): Promise<CustomerAnalytics> {
    const allB = USE_FIRESTORE_DATA ? await F.fsListBookingsForBranch(branchId) : FirebaseMock.bookings;
    const bookings = allB.filter((b) => b.branchName === branchId);
    const reportDate = new Date(date);
    let filteredBookings: Booking[] = [];
    
    if (period === 'day') {
      filteredBookings = bookings.filter(b => b.date === date);
    } else if (period === 'week') {
      const weekStart = new Date(reportDate);
      weekStart.setDate(reportDate.getDate() - reportDate.getDay());
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      filteredBookings = bookings.filter(b => {
        const bookingDate = new Date(b.date);
        return bookingDate >= weekStart && bookingDate <= weekEnd;
      });
    } else if (period === 'month') {
      filteredBookings = bookings.filter(b => {
        const bookingDate = new Date(b.date);
        return bookingDate.getMonth() === reportDate.getMonth() && bookingDate.getFullYear() === reportDate.getFullYear();
      });
    } else {
      filteredBookings = bookings.filter(b => {
        const bookingDate = new Date(b.date);
        return bookingDate.getFullYear() === reportDate.getFullYear();
      });
    }

    const uniqueUsers = new Set(filteredBookings.map(b => b.userId));
    const totalCustomers = uniqueUsers.size;
    const completedBookings = filteredBookings.filter(b => b.status === 'Approved');
    const totalRevenue = completedBookings.reduce((sum, b) => sum + (b.amount || 0), 0);
    const averageBookingValue = completedBookings.length > 0 ? totalRevenue / completedBookings.length : 0;

    // حساب الخدمات الأكثر طلباً
    const serviceCounts: Record<string, { count: number; revenue: number }> = {};
    completedBookings.forEach(b => {
      if (!serviceCounts[b.service]) {
        serviceCounts[b.service] = { count: 0, revenue: 0 };
      }
      serviceCounts[b.service].count++;
      serviceCounts[b.service].revenue += b.amount || 0;
    });
    const topServices = Object.entries(serviceCounts)
      .map(([service, data]) => ({ service, ...data }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // حساب العملاء الجدد والعائدين
    const userFirstBooking: Record<string, number> = {};
    filteredBookings.forEach(b => {
      if (!userFirstBooking[b.userId] || b.createdAt < userFirstBooking[b.userId]) {
        userFirstBooking[b.userId] = b.createdAt;
      }
    });
    const periodStart = period === 'day' ? reportDate.getTime() : 
                       period === 'week' ? new Date(reportDate.setDate(reportDate.getDate() - reportDate.getDay())).getTime() :
                       period === 'month' ? new Date(reportDate.getFullYear(), reportDate.getMonth(), 1).getTime() :
                       new Date(reportDate.getFullYear(), 0, 1).getTime();
    const newCustomers = Object.values(userFirstBooking).filter(ts => ts >= periodStart).length;
    const returningCustomers = totalCustomers - newCustomers;

    // حساب معدل الاحتفاظ (مبسط)
    const previousPeriodBookings = bookings.filter(b => {
      const bookingDate = new Date(b.date);
      const prevDate = new Date(reportDate);
      if (period === 'day') prevDate.setDate(prevDate.getDate() - 1);
      else if (period === 'week') prevDate.setDate(prevDate.getDate() - 7);
      else if (period === 'month') prevDate.setMonth(prevDate.getMonth() - 1);
      else prevDate.setFullYear(prevDate.getFullYear() - 1);
      return bookingDate >= prevDate && bookingDate < reportDate;
    });
    const previousUsers = new Set(previousPeriodBookings.map(b => b.userId));
    const retainedUsers = Array.from(uniqueUsers).filter(uid => previousUsers.has(uid)).length;
    const customerRetentionRate = previousUsers.size > 0 ? (retainedUsers / previousUsers.size) * 100 : 0;

    return {
      branchId,
      period,
      date,
      totalCustomers,
      newCustomers,
      returningCustomers,
      averageBookingValue,
      topServices,
      customerRetentionRate
    };
  }

  async getBranchSettings(branchId: string): Promise<BranchSettings | null> {
    if (USE_FIRESTORE_DATA) {
      return F.fsGetBranchSettings(branchId);
    }
    return FirebaseMock.branchSettings.find((s) => s.branchId === branchId) || null;
  }

  async updateBranchSettings(branchId: string, settings: Partial<BranchSettings>): Promise<boolean> {
    const updatedSettings: BranchSettings = {
      branchId,
      name: settings.name || '',
      location: settings.location || '',
      phone: settings.phone || '',
      images: settings.images || [],
      bookingRules: settings.bookingRules || {
        advanceBookingDays: 30,
        cancellationHours: 24,
        rescheduleLimit: 1,
        minBookingGap: 30
      },
      operatingHours: settings.operatingHours || {},
      updatedAt: Date.now(),
      ...settings
    };
    if (USE_FIRESTORE_DATA) {
      await F.fsSetBranchSettings(updatedSettings);
      return true;
    }
    const index = FirebaseMock.branchSettings.findIndex((s) => s.branchId === branchId);
    if (index === -1) {
      FirebaseMock.branchSettings.push(updatedSettings);
    } else {
      FirebaseMock.branchSettings[index] = updatedSettings;
    }
    return true;
  }

  async exportFinancialReport(branchId: string, _format: 'pdf' | 'excel' | 'csv', _period: 'month' | 'year'): Promise<string> {
    const [records, bookings] = await Promise.all([
      USE_FIRESTORE_DATA
        ? F.fsListFinancialRecords(branchId)
        : Promise.resolve(FirebaseMock.financialRecords.filter((r) => r.branchId === branchId)),
      this.getBookings(undefined, undefined, branchId),
    ]);
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows: string[] = [
      ['Date', 'Type', 'Category/Service', 'Amount (TRY)', 'Description'].map(esc).join(','),
    ];
    for (const b of bookings.filter((x) => x.status === 'Approved' || x.status === 'Completed')) {
      rows.push([b.date, 'booking_revenue', b.service, b.amount, `${b.userName} (${b.barberName || b.barberId})`].map(esc).join(','));
    }
    for (const r of records) {
      rows.push([r.date, r.type, r.category, r.amount, r.description].map(esc).join(','));
    }
    return rows.join('\n');
  }

  async backupData(branchId?: string): Promise<BackupData> {
    if (USE_FIRESTORE_DATA) {
      const allBookings = await F.fsListBookings();
      const allFin = await F.fsListFinancialRecords();
      const allCoupons = await F.fsListCoupons();
      const allBranchSettings = await F.fsListBranchSettings();
      const branchServices: Record<string, BranchService[]> = {};
      const catalogIds = branchId ? [branchId] : await F.fsListBranchCatalogIds();
      const branchIds =
        catalogIds.length > 0 ? catalogIds : ['Olaya Main', 'Tahlia Branch', 'Nakheel Mall'];
      for (const bid of branchIds) {
        branchServices[bid] = await F.fsGetBranchServices(bid);
      }
      return {
        version: '1.0',
        timestamp: Date.now(),
        bookings: branchId ? allBookings.filter((b) => b.branchName === branchId) : allBookings,
        users: Array.from(this.users.values()),
        financialRecords: branchId ? allFin.filter((r) => r.branchId === branchId) : allFin,
        branchServices: branchId ? { [branchId]: branchServices[branchId] || [] } : branchServices,
        coupons: branchId ? allCoupons.filter((c) => !c.branchId || c.branchId === branchId) : allCoupons,
        branchSettings: branchId ? allBranchSettings.filter((s) => s.branchId === branchId) : allBranchSettings
      };
    }
    const backup: BackupData = {
      version: '1.0',
      timestamp: Date.now(),
      bookings: branchId ? FirebaseMock.bookings.filter((b) => b.branchName === branchId) : FirebaseMock.bookings,
      users: Array.from(this.users.values()),
      financialRecords: branchId ? FirebaseMock.financialRecords.filter((r) => r.branchId === branchId) : FirebaseMock.financialRecords,
      branchServices: branchId ? { [branchId]: FirebaseMock.branchServices[branchId] || [] } : FirebaseMock.branchServices,
      coupons: branchId ? FirebaseMock.coupons.filter((c) => !c.branchId || c.branchId === branchId) : FirebaseMock.coupons,
      branchSettings: branchId ? FirebaseMock.branchSettings.filter((s) => s.branchId === branchId) : FirebaseMock.branchSettings
    };
    return backup;
  }

  async restoreData(backup: BackupData): Promise<boolean> {
    try {
      if (USE_FIRESTORE_DATA) {
        await F.fsRestoreFromBackup({
          bookings: backup.bookings,
          financialRecords: backup.financialRecords,
          branchServices: backup.branchServices,
          coupons: backup.coupons,
          branchSettings: backup.branchSettings
        });
        if (backup.users) backup.users.forEach((u) => this.users.set(u.uid, u));
        return true;
      }
      if (backup.bookings) FirebaseMock.bookings = backup.bookings;
      if (backup.users) backup.users.forEach((u) => this.users.set(u.uid, u));
      if (backup.financialRecords) FirebaseMock.financialRecords = backup.financialRecords;
      if (backup.branchServices) FirebaseMock.branchServices = { ...FirebaseMock.branchServices, ...backup.branchServices };
      if (backup.coupons) FirebaseMock.coupons = backup.coupons;
      if (backup.branchSettings) FirebaseMock.branchSettings = backup.branchSettings;
      return true;
    } catch (error) {
      console.error('خطأ في استعادة البيانات:', error);
      return false;
    }
  }
}

export const firebase = new FirebaseMock();
