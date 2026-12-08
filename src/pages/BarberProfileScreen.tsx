
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useApp } from '../app/App';
import { firebase } from '../services/FirebaseMock';
import { BarberAvailability, BarberReview, BarberSlotReservation, BranchClosure, BranchSettings } from '../types';
import {
  DEFAULT_SERVICE_DURATION_MINUTES,
  MAX_ADVANCE_BOOKING_DAYS,
  generateTimeSlotsForWindow,
  getIstanbulDateOffsetIso,
  isSlotBlockedByAvailabilityOrClosure,
  isSlotInPast,
  isSlotOverlapping,
  isSundayDate,
  parseTimeToMinutes,
  resolveBranchDayWindow,
} from '../utils/bookingSlots';

interface Props {
  barber: any;
  onBack: () => void;
  onBook: (data: any) => void;
}

const BarberProfileScreen: React.FC<Props> = ({ barber, onBack, onBook }) => {
  const { t, language } = useApp();
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [selectedDateIdx, setSelectedDateIdx] = useState(0);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [dayReservations, setDayReservations] = useState<BarberSlotReservation[]>([]);
  const [branchSettings, setBranchSettings] = useState<BranchSettings | null>(null);
  const [barberAvail, setBarberAvail] = useState<BarberAvailability | null>(null);
  const [branchClosures, setBranchClosures] = useState<BranchClosure[]>([]);
  const [reviews, setReviews] = useState<BarberReview[]>([]);
  const [isSlotsLoading, setIsSlotsLoading] = useState<boolean>(false);
  const [slotsError, setSlotsError] = useState<string>('');
  const [services, setServices] = useState<Array<{ id: string; name: string; price: number; duration: number }>>([]);
  const [isServicesLoading, setIsServicesLoading] = useState<boolean>(true);
  const [dragY, setDragY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const [isClosingSheet, setIsClosingSheet] = useState(false);
  const dragStartYRef = useRef<number | null>(null);
  const dragYRef = useRef(0);
  const hasDraggedRef = useRef(false);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragYRef = useRef<number | null>(null);
  const sheetDragListenersRef = useRef<{
    move: (e: PointerEvent) => void;
    up: (e: PointerEvent) => void;
  } | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  const dates = useMemo(() => {
    const arr: { day: string; date: string; full: string; isoDate: string }[] = [];
    for (let i = 0; i <= MAX_ADVANCE_BOOKING_DAYS; i++) {
      const isoDate = getIstanbulDateOffsetIso(i);
      const [y, m, dayNum] = isoDate.split('-').map((n) => parseInt(n, 10));
      const d = new Date(Date.UTC(y, m - 1, dayNum, 12, 0, 0));
      arr.push({
        day: i === 0 ? (language === 'ar' ? 'اليوم' : 'Today') : d.toLocaleDateString(language === 'ar' ? 'ar-SA' : 'en-US', { weekday: 'short', timeZone: 'Europe/Istanbul' }),
        date: String(dayNum),
        full: d.toLocaleDateString(language === 'ar' ? 'ar-SA' : 'en-US', { timeZone: 'Europe/Istanbul' }),
        isoDate,
      });
    }
    return arr;
  }, [language]);

  const barberUid = barber?.uid || barber?.barberUid || '';
  const barberBranch = barber?.branchId || barber?.branchName || '';
  const selectedIsoDate = dates[selectedDateIdx]?.isoDate || '';

  useEffect(() => {
    let active = true;
    if (!barberUid && !barberBranch) {
      setIsServicesLoading(false);
      return;
    }
    setIsServicesLoading(true);
    firebase
      .getServicesForBarber(barberUid, barberBranch)
      .then((list) => {
        if (!active) return;
        setServices(
          list.map((s) => ({
            id: s.id,
            name: language === 'ar' ? s.nameAr : s.nameEn,
            price: s.price,
            duration: s.duration || DEFAULT_SERVICE_DURATION_MINUTES,
          }))
        );
      })
      .catch((err) => {
        if (!active) return;
        console.error('Failed to load barber services:', err);
        setServices([]);
      })
      .finally(() => {
        if (active) setIsServicesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [barberUid, barberBranch, language]);

  useEffect(() => {
    let active = true;
    if (!barberUid || !selectedIsoDate) {
      setDayReservations([]);
      return;
    }
    setIsSlotsLoading(true);
    setSlotsError('');
    Promise.all([
      firebase.getBarberDaySlots(barberUid, selectedIsoDate),
      barberBranch ? firebase.getBranchSettings(barberBranch).catch(() => null) : Promise.resolve(null),
      firebase.getBarberAvailabilityDoc(barberUid).catch(() => null),
      barberBranch ? firebase.getBranchClosures(barberBranch).catch(() => []) : Promise.resolve([]),
      firebase.getBarberReviews(barberUid).catch(() => []),
    ])
      .then(([res, settings, avail, closures, revs]) => {
        if (!active) return;
        setDayReservations(res);
        setBranchSettings(settings);
        setBarberAvail(avail);
        setBranchClosures(closures);
        setReviews(revs);
      })
      .catch((err) => {
        if (!active) return;
        console.error('Failed to load barber slots:', err);
        setSlotsError(
          language === 'ar'
            ? 'تعذر تحميل المواعيد المتاحة حالياً.'
            : 'Unable to load available time slots right now.'
        );
      })
      .finally(() => {
        if (active) setIsSlotsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [barberUid, selectedIsoDate, language]);

  const selectedDuration = useMemo(() => {
    const sum = services
      .filter((s) => selectedServices.includes(s.id))
      .reduce((acc, s) => acc + (s.duration || DEFAULT_SERVICE_DURATION_MINUTES), 0);
    return sum > 0 ? sum : DEFAULT_SERVICE_DURATION_MINUTES;
  }, [services, selectedServices]);

  const dayWindow = useMemo(() => {
    if (!selectedIsoDate || isSundayDate(selectedIsoDate)) return { closed: true as const };
    return resolveBranchDayWindow(branchSettings, selectedIsoDate);
  }, [branchSettings, selectedIsoDate]);

  const availableTimeSlots = useMemo(() => {
    if (!selectedIsoDate || dayWindow.closed) return [];
    const base = generateTimeSlotsForWindow(dayWindow.openMinute, dayWindow.closeMinute);
    return base.filter((timeStr) => {
      if (isSlotInPast(selectedIsoDate, timeStr)) return false;
      const startMin = parseTimeToMinutes(timeStr);
      if (startMin === null) return false;
      return startMin + selectedDuration <= dayWindow.closeMinute;
    });
  }, [selectedIsoDate, dayWindow, selectedDuration]);

  const totalPrice = services.filter(s => selectedServices.includes(s.id)).reduce((a, b) => a + b.price, 0);
  const whatsappNumber = typeof barber?.whatsapp === 'string' && barber.whatsapp.trim() ? barber.whatsapp.trim() : '';
  const whatsappUrl = whatsappNumber
    ? `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(
        language === 'ar'
          ? `مرحبًا ${barber.name}، أرغب بالاستفسار عن الحجز في ${barber.branchName || ''}`
          : `Hi ${barber.name}, I want to ask about booking at ${barber.branchName || ''}`
      )}`
    : '';

  const isTimeBooked = (time: string) => {
    if (slotsError) return true;
    if (isSlotOverlapping(time, selectedDuration, dayReservations)) return true;
    return isSlotBlockedByAvailabilityOrClosure(
      selectedIsoDate,
      time,
      selectedDuration,
      barberAvail,
      branchClosures,
      barberBranch
    );
  };

  // Clear selectedTime whenever service duration or date change makes it invalid/overlapping
  useEffect(() => {
    if (!selectedTime) return;
    if (!availableTimeSlots.includes(selectedTime) || isTimeBooked(selectedTime)) {
      setSelectedTime(null);
    }
  }, [selectedTime, availableTimeSlots, selectedDuration, dayReservations, barberAvail, branchClosures, slotsError]);

  const removeSheetDragListeners = () => {
    const L = sheetDragListenersRef.current;
    if (!L) return;
    document.removeEventListener('pointermove', L.move, true);
    document.removeEventListener('pointerup', L.up, true);
    document.removeEventListener('pointercancel', L.up, true);
    sheetDragListenersRef.current = null;
  };

  /** طبقة أنيميشن slide-up-card تبقى تتحكم بـ transform وتلغي translateY من React — يجب إيقافها قبل/أثناء السحب */
  const clearSheetEntranceAnimation = () => {
    const el = sheetRef.current;
    if (!el) return;
    el.style.animation = 'none';
    el.classList.remove('slide-up-card');
  };

  useEffect(() => () => removeSheetDragListeners(), []);

  const flushDragFrame = () => {
    if (pendingDragYRef.current === null) return;
    const y = pendingDragYRef.current;
    pendingDragYRef.current = null;
    dragRafRef.current = null;
    setDragY(y);
  };

  const scheduleDragUpdate = (next: number) => {
    dragYRef.current = next;
    pendingDragYRef.current = next;
    if (dragRafRef.current === null) {
      dragRafRef.current = requestAnimationFrame(flushDragFrame);
    }
  };

  const handleSheetDragStart = (clientY: number) => {
    if (isClosingSheet) return;
    removeSheetDragListeners();
    clearSheetEntranceAnimation();
    dragStartYRef.current = clientY;
    dragYRef.current = 0;
    hasDraggedRef.current = false;
    setDragY(0);
    setIsDraggingSheet(true);

    const move = (e: PointerEvent) => {
      if (dragStartYRef.current === null) return;
      const delta = e.clientY - dragStartYRef.current;
      if (delta > 2) {
        hasDraggedRef.current = true;
        e.preventDefault();
      }
      const next = Math.max(0, delta);
      scheduleDragUpdate(next);
    };

    const up = () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      pendingDragYRef.current = null;
      removeSheetDragListeners();
      const currentY = dragYRef.current;
      const shouldClose = hasDraggedRef.current && currentY > 80;
      dragStartYRef.current = null;
      setIsDraggingSheet(false);
      if (shouldClose) {
        setIsClosingSheet(true);
        const finalY = typeof window !== 'undefined' ? window.innerHeight : 900;
        dragYRef.current = finalY;
        setDragY(finalY);
        return;
      }
      dragYRef.current = 0;
      setDragY(0);
    };

    sheetDragListenersRef.current = { move, up };
    document.addEventListener('pointermove', move, { capture: true, passive: false });
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
  };

  return (
    <div className="fixed inset-0 z-[500] bg-black/85 flex items-end">
      <div
        ref={sheetRef}
        className="w-full h-full bg-[#080808] rounded-t-[60px] border-t border-white/10 overflow-hidden slide-up-card flex flex-col"
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) clearSheetEntranceAnimation();
        }}
        onTransitionEnd={() => {
          if (isClosingSheet) onBack();
        }}
        style={{
          transform: `translateY(${dragY}px)`,
          transition: isDraggingSheet
            ? 'none'
            : isClosingSheet
            ? 'transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)'
            : 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* مقبض السحب — touch-action:none يمنع اعتراض المتصفح للإيماءة؛ بدون setPointerCapture حتى تصل الأحداث إلى document */}
        <div
          className="w-full flex justify-center py-3 cursor-grab active:cursor-grabbing select-none touch-none"
          onPointerDown={(e) => {
            e.preventDefault();
            handleSheetDragStart(e.clientY);
          }}
        >
          <div className="w-14 h-1.5 bg-white/20 rounded-full hover:bg-white/30 transition-colors pointer-events-none" />
        </div>

        <div
          className="relative flex-1 overflow-y-auto hide-scrollbar px-8 overscroll-y-contain"
          style={{ touchAction: isDraggingSheet ? 'none' : 'pan-y' }}
        >
          <div className="relative h-[240px] rounded-[40px] overflow-hidden mb-10">
            <img src={barber.img} className="w-full h-full object-cover grayscale brightness-75" />
            <div className="absolute bottom-6 left-6 text-start">
              <h1 className="text-4xl font-black text-white mb-2">{barber.name}</h1>
              <p className="text-primary text-[10px] font-black uppercase tracking-widest">{barber.branchName}</p>
              {(barber.ratingCount > 0 || reviews.length > 0) && (
                <p className="text-amber-400 text-xs font-black mt-1">
                  ★ {(barber.ratingCount > 0 ? barber.averageRating : reviews.reduce((a, r) => a + r.rating, 0) / reviews.length).toFixed(1)} ({barber.ratingCount || reviews.length})
                </p>
              )}
            </div>
          </div>

          <div className="mb-10">
            <h3 className="text-[10px] font-black text-primary uppercase tracking-[0.3em] mb-4">{t('available_dates')}</h3>
            <div className="flex gap-3 overflow-x-auto hide-scrollbar">
              {dates.map((d, i) => (
                <div 
                  key={i}
                  onClick={() => { setSelectedDateIdx(i); setSelectedTime(null); }}
                  className={`flex-shrink-0 w-20 h-24 rounded-[30px] border-2 transition-all flex flex-col items-center justify-center cursor-pointer ${
                    selectedDateIdx === i ? 'bg-primary border-primary text-black' : 'bg-white/5 border-white/5 text-gray-500'
                  }`}
                >
                  <span className="text-[8px] font-black uppercase mb-1">{d.day}</span>
                  <span className="text-2xl font-black">{d.date}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="mb-10">
            <h3 className="text-[10px] font-black text-primary uppercase tracking-[0.3em] mb-4">{t('select_time')}</h3>
            {slotsError && (
              <div className="mb-3 p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs font-bold text-center">
                {slotsError}
              </div>
            )}
            {isSlotsLoading ? (
              <div className="py-4 text-center text-gray-500 text-xs font-bold">
                {language === 'ar' ? 'جاري تحميل المواعيد المتاحة...' : 'Loading available slots...'}
              </div>
            ) : availableTimeSlots.length === 0 ? (
              <div className="py-4 text-center text-gray-500 text-xs font-bold">
                {language === 'ar' ? 'لا توجد أوقات متاحة لهذا اليوم' : 'No available slots for this day'}
              </div>
            ) : (
            <div className="flex gap-2 overflow-x-auto hide-scrollbar pb-2" style={{ scrollbarWidth: 'thin' }}>
              {availableTimeSlots.map(time => {
                const taken = isTimeBooked(time);
                return (
                    <button 
                      key={time}
                      disabled={taken}
                      onClick={() => {
                        if (!taken) setSelectedTime(time);
                      }}
                      className={`flex-shrink-0 px-6 py-3 rounded-full border transition-all font-black text-[10px] relative ${
                        taken ? 'bg-red-500/10 border-red-500/20 text-red-500/30 opacity-60 cursor-not-allowed' :
                        selectedTime === time ? 'bg-primary border-primary text-black' : 'bg-white/5 border-white/5 text-gray-600 hover:bg-white/10'
                      }`}
                    >
                      {taken ? (
                        <span className="flex flex-col items-center gap-0.5">
                          <span className="text-[8px]">{time}</span>
                          <span className="text-[7px] opacity-70">{t('slot_taken')}</span>
                        </span>
                      ) : time}
                    </button>
                );
              })}
            </div>
            )}
          </div>

          <div className="space-y-3 mb-6">
            {isServicesLoading ? (
              <div className="py-6 text-center text-gray-500 text-xs font-bold">
                {language === 'ar' ? 'جاري تحميل الخدمات...' : 'Loading services...'}
              </div>
            ) : services.length === 0 ? (
              <div className="py-6 text-center text-gray-500 text-xs font-bold">
                {language === 'ar' ? 'لا توجد خدمات متاحة لهذا الحلاق حالياً' : 'No services configured for this barber yet'}
              </div>
            ) : services.map(s => (
              <div key={s.id} onClick={() => setSelectedServices(p => p.includes(s.id) ? p.filter(x => x !== s.id) : [...p, s.id])} className={`p-6 rounded-[32px] border-2 flex justify-between items-center cursor-pointer ${selectedServices.includes(s.id) ? 'border-primary bg-primary/5' : 'border-white/5 bg-white/5'}`}>
                <span className="text-sm font-black text-white">{s.name}</span>
                <span className="text-primary font-black text-sm">{s.price} {t('currency')}</span>
              </div>
            ))}
          </div>

          {reviews.length > 0 && (
            <div className="mb-8 space-y-3">
              <h3 className="text-[10px] font-black text-primary uppercase tracking-[0.3em]">
                {language === 'ar' ? `تقييمات العملاء (${reviews.length})` : `Customer Reviews (${reviews.length})`}
              </h3>
              {reviews.slice(0, 5).map((rev) => (
                <div key={rev.id} className="p-4 rounded-2xl bg-white/5 border border-white/10">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-black text-white">{rev.customerDisplayName}</span>
                    <span className="text-amber-400 text-xs font-black">{'★'.repeat(rev.rating)}{'☆'.repeat(5 - rev.rating)}</span>
                  </div>
                  {rev.comment && <p className="text-gray-400 text-xs">{rev.comment}</p>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* زر واتساب عائم (فقط عند توفر رقم واتساب حقيقي للحلاق) */}
        {whatsappUrl && (
        <a
          href={whatsappUrl}
          target="_blank"
          rel="noreferrer"
          className="fixed bottom-6 right-6 z-[600] w-16 h-16 rounded-full bg-[#25D366] text-white shadow-2xl flex items-center justify-center transition-all hover:scale-110 active:scale-95 animate-in zoom-in duration-300"
          aria-label="WhatsApp"
          title="WhatsApp"
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/>
          </svg>
        </a>
        )}

        <div className="p-6 bg-[#080808] border-t border-white/5 flex items-center gap-3">
          <h4 className="text-2xl font-black text-white">{totalPrice} {t('currency')}</h4>
          <button 
            disabled={selectedServices.length === 0 || !selectedTime || Boolean(slotsError)}
            onClick={() => onBook({ barber, service: services.filter(s => selectedServices.includes(s.id)).map(x => x.name).join(' + '), serviceIds: selectedServices, durationMinutes: selectedDuration, amount: totalPrice, time: selectedTime, date: dates[selectedDateIdx].isoDate, dateLabel: dates[selectedDateIdx].day + ' ' + dates[selectedDateIdx].date })}
            className="ms-auto px-10 py-5 bg-primary text-black font-black rounded-full shadow-2xl disabled:opacity-50 uppercase text-[10px] tracking-widest transition-all hover:scale-105 active:scale-95"
          >
            {t('reserve_now')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BarberProfileScreen;
