
import React, { useState, useRef } from 'react';
import { firebase } from '../services/FirebaseMock';
import { useApp } from '../app/App';
import { buildValidatedBookingPayload } from '../utils/branchIdentity';

const PaymentScreen: React.FC<{ booking: any, onBack: () => void, onDone: (createdBooking?: any) => void }> = ({ booking, onBack, onDone }) => {
  const { user, language, t } = useApp();
  const isAr = language === 'ar';
  const [isUploading, setIsUploading] = useState(false);
  const [paymentType, setPaymentType] = useState<'transfer' | 'salon'>('salon');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string>('');
  const clientRequestIdRef = useRef<string>(`req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const handleSubmit = async () => {
    if (isUploading) return;
    setError('');
    if (paymentType === 'transfer' && !file) {
      setError(isAr ? 'يرجى رفع إيصال التحويل أولاً' : 'Please upload the transfer receipt first');
      return;
    }

    setIsUploading(true);
    try {
      let url = '';
      if (paymentType === 'transfer' && file) {
        url = await firebase.compressAndUploadReceipt(file);
      }

      const payload = buildValidatedBookingPayload({
        userId: user?.uid,
        userName: user?.name || 'Guest',
        barber: booking?.barber,
        service: booking?.service,
        date: booking?.date,
        time: booking?.time,
        amount: booking?.amount,
        receiptUrl: url,
      });

      const confirmedBooking = await firebase.createBooking({
        ...payload,
        serviceIds: Array.isArray(booking?.serviceIds) ? booking.serviceIds : [],
        durationMinutes: booking?.durationMinutes,
        paymentMethod: paymentType,
        clientRequestId: clientRequestIdRef.current,
      });
      onDone(confirmedBooking);
    } catch (err: any) {
      console.error('Booking creation failed:', err);
      const code = err?.code || '';
      const msg = err?.message || '';
      if (msg.includes('SLOT_TAKEN') || code === 'functions/already-exists') {
        setError(t('slot_taken'));
      } else if (msg.includes('PAST_BOOKING')) {
        setError(isAr ? 'لا يمكن الحجز في وقت ماضٍ. يرجى اختيار موعد آخر.' : 'Cannot book a past time slot. Please choose another time.');
      } else if (msg.includes('BARBER_UNAVAILABLE') || msg.includes('INVALID_BARBER')) {
        setError(isAr ? 'هذا الحلاق غير متاح حالياً.' : 'This barber is currently unavailable.');
      } else if (msg.includes('INVALID_SERVICE')) {
        setError(isAr ? 'الخدمة المختارة غير صالحة. يرجى إعادة الاختيار.' : 'Selected service is invalid. Please re-select.');
      } else if (msg === 'INVALID_BRANCH' || msg.includes('BRANCH_MISMATCH')) {
        setError(isAr ? 'تعذر تحديد الفرع الخاص بالحلاق. يرجى إعادة اختيار الحلاق.' : 'Could not determine the barber branch. Please re-select the barber.');
      } else if (msg === 'INVALID_USER_ID' || code === 'functions/unauthenticated') {
        setError(isAr ? 'يرجى تسجيل الدخول لإتمام الحجز.' : 'Please sign in to complete your booking.');
      } else if (code === 'permission-denied' || code === 'functions/permission-denied') {
        setError(isAr ? 'لا توجد صلاحية كافية لإتمام الحجز (permission-denied).' : 'Insufficient permissions to create booking (permission-denied).');
      } else {
        setError(isAr ? `تعذر إتمام الحجز: ${msg || code}` : `Booking failed: ${msg || code}`);
      }
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="h-full bg-background-dark flex flex-col p-8 pt-16 animate-in slide-in-from-left duration-500 overflow-y-auto hide-scrollbar">
      <div className="flex items-center gap-4 mb-10">
        <button onClick={onBack} className="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center">
            <span className="material-icons-round text-primary">chevron_right</span>
        </button>
        <h1 className="text-2xl font-black text-white">{t('payment_method')}</h1>
      </div>

      <div className="space-y-4 mb-10">
        <div 
            onClick={() => setPaymentType('salon')}
            className={`p-6 rounded-[32px] border-2 transition-all cursor-pointer flex items-center justify-between ${
                paymentType === 'salon' ? 'bg-primary/10 border-primary' : 'bg-white/5 border-white/5'
            }`}
        >
            <div className="flex items-center gap-4">
                <span className={`material-icons-round text-3xl ${paymentType === 'salon' ? 'text-primary' : 'text-gray-600'}`}>storefront</span>
                <div className="text-start">
                    <h3 className={`font-black ${paymentType === 'salon' ? 'text-white' : 'text-gray-500'}`}>{t('pay_at_salon')}</h3>
                    <p className="text-gray-600 text-[10px] font-bold">Cash or POS at salon</p>
                </div>
            </div>
            {paymentType === 'salon' && <span className="material-icons-round text-primary">check_circle</span>}
        </div>

        <div 
            onClick={() => setPaymentType('transfer')}
            className={`p-6 rounded-[32px] border-2 transition-all cursor-pointer flex items-center justify-between ${
                paymentType === 'transfer' ? 'bg-primary/10 border-primary' : 'bg-white/5 border-white/5'
            }`}
        >
            <div className="flex items-center gap-4">
                <span className={`material-icons-round text-3xl ${paymentType === 'transfer' ? 'text-primary' : 'text-gray-600'}`}>account_balance</span>
                <div className="text-start">
                    <h3 className={`font-black ${paymentType === 'transfer' ? 'text-white' : 'text-gray-500'}`}>{t('bank_transfer')}</h3>
                    <p className="text-gray-600 text-[10px] font-bold">Direct bank deposit</p>
                </div>
            </div>
            {paymentType === 'transfer' && <span className="material-icons-round text-primary">check_circle</span>}
        </div>
      </div>

      {paymentType === 'transfer' && (
        <div className="bg-white/5 border border-white/10 rounded-[40px] p-8 mb-8 text-center animate-in slide-in-from-bottom duration-300">
            {/* شعار البنك */}
            <div className="flex justify-center mb-6">
                <div className="bg-red-600 text-white font-black px-4 py-2 rounded-lg flex items-center gap-2">
                    <span className="material-icons-round">account_balance</span>
                    Ziraat Bankası
                </div>
            </div>
            
            <div className="space-y-4 text-start mb-8">
                <div>
                    <p className="text-gray-500 text-[10px] font-black uppercase tracking-widest">{t('account_name')}</p>
                    <p className="text-white font-black">LUXE CUTS TURKEY GAYRIMENKUL</p>
                </div>
                <div>
                    <p className="text-gray-500 text-[10px] font-black uppercase tracking-widest">{t('iban')}</p>
                    <p className="text-primary font-mono text-sm break-all font-black">TR 68 0001 2345 6789 0123 4567 89</p>
                </div>
            </div>
            
            <label className={`w-full h-32 border-2 border-dashed rounded-3xl flex flex-col items-center justify-center cursor-pointer transition-all ${file ? 'border-primary bg-primary/5' : 'border-white/10 hover:border-white/20'}`}>
                <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                {file ? (
                    <div className="flex items-center gap-2 text-primary">
                        <span className="material-icons-round">description</span>
                        <span className="font-bold text-xs truncate max-w-[150px]">{file.name}</span>
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-2">
                        <span className="material-icons-round text-gray-600 text-3xl">cloud_upload</span>
                        <span className="text-gray-600 text-[10px] font-black uppercase">ارفع صورة الإيصال</span>
                    </div>
                )}
            </label>
        </div>
      )}

      <div className="mt-auto pb-10 flex flex-col gap-6">
        {error && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-400 p-4 rounded-2xl text-xs font-bold text-center">
            {error}
          </div>
        )}
        <div className="flex justify-between items-center px-4">
            <span className="text-gray-500 font-bold text-xs uppercase">{t('final_amount')}</span>
            <span className="text-white text-3xl font-black">{booking.amount} {t('currency')}</span>
        </div>
        
        <button 
          onClick={handleSubmit}
          disabled={isUploading}
          className="w-full py-6 bg-primary text-black font-black text-xl rounded-[32px] shadow-2xl shadow-primary/30 active:scale-95 transition-all disabled:opacity-50"
        >
          {isUploading ? '...' : t('confirm_final')}
        </button>
      </div>
    </div>
  );
};

export default PaymentScreen;
