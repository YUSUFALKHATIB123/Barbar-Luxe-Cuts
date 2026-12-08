
import React, { useEffect, useState } from 'react';
import { firebase } from '../services/FirebaseMock';
import { User } from '../types';
import { useApp } from '../app/App';

interface Props {
  onLogin: (u: Partial<User>) => void;
  initialError?: string;
}

const AuthScreen: React.FC<Props> = ({ onLogin, initialError = '' }) => {
  const { language } = useApp();
  const isAr = language === 'ar';
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(initialError);

  useEffect(() => {
    if (initialError) setError(initialError);
  }, [initialError]);

  const login = async () => {
    setIsLoading(true);
    setError('');
    try {
      const userData = await firebase.loginWithGoogle();
      if ((userData as any)?._redirecting) {
        return;
      }
      onLogin(userData);
    } catch (err: any) {
      console.error('Login error:', err);
      const code = err?.code || '';
      const stage = err?.stage || '';
      if (code === 'auth/user-disabled') {
        setError(
          isAr
            ? 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة الصالون.'
            : 'This account has been disabled. Please contact salon management.'
        );
      } else if (stage === 'firestore_profile_read' || code === 'permission-denied') {
        setError(
          isAr
            ? 'تم التحقق من حساب Google بنجاح، لكن تعذر قراءة ملفك الشخصي من قاعدة البيانات (صلاحيات غير كافية).'
            : 'Google Sign-In succeeded, but reading your profile from the database failed (insufficient permissions).'
        );
      } else if (code === 'auth/popup-closed-by-user') {
        setError(isAr ? 'تم إغلاق نافذة تسجيل الدخول' : 'Sign-in popup was closed');
      } else if (code === 'auth/popup-blocked') {
        setError(isAr ? 'تم حظر النافذة المنبثقة. يرجى السماح بها في المتصفح' : 'Popup blocked. Please allow popups');
      } else if (code === 'auth/network-request-failed') {
        setError(isAr ? 'مشكلة في الاتصال بالإنترنت' : 'Network error');
      } else if (code === 'auth/unauthorized-domain') {
        setError(isAr ? 'هذا النطاق غير مسموح. أضف localhost في Firebase Console' : 'Unauthorized domain');
      } else if (code === 'auth/configuration-not-found') {
        setError(isAr
          ? 'لم يتم تفعيل Authentication في Firebase Console. فعّل Google Sign-In أولاً'
          : 'Enable Authentication in Firebase Console first');
      } else {
        setError(isAr ? `فشل تسجيل الدخول: ${err.message}` : `Login failed: ${err.message}`);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="relative h-full w-full flex flex-col animate-in fade-in duration-1000">
      <div className="absolute inset-0">
        <img src="https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&q=80" className="w-full h-full object-cover grayscale brightness-[0.2]" />
      </div>

      <div className="relative z-10 flex flex-col items-center justify-center h-full px-10 space-y-12">
        <div className="text-center">
            <div className="w-20 h-20 bg-primary/20 rounded-full flex items-center justify-center border-2 border-primary/30 mx-auto mb-6">
                <span className="material-icons-round text-primary text-4xl">content_cut</span>
            </div>
            <h1 className="text-4xl font-black text-white mb-2">{isAr ? 'تسجيل الدخول' : 'Sign In'}</h1>
            <p className="text-gray-500 font-medium tracking-wide">{isAr ? 'سجل الدخول باستخدام حساب Google' : 'Sign in with your Google account'}</p>
        </div>

        <div className="w-full max-w-sm flex flex-col gap-4">
            {error && (
              <div className="bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-3xl text-sm text-center flex items-center gap-3 justify-center">
                <span className="material-icons-round text-lg">error_outline</span>
                <span>{error}</span>
              </div>
            )}

            {/* زر تسجيل الدخول عبر Google */}
            <button 
              onClick={login}
              disabled={isLoading}
              className="bg-white/10 border-2 border-white/20 hover:border-primary/50 p-6 rounded-3xl flex items-center justify-center gap-4 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <span className="flex items-center gap-3">
                  <span className="material-icons-round text-primary animate-spin">refresh</span>
                  <span className="text-white font-bold">{isAr ? 'جاري التحميل...' : 'Loading...'}</span>
                </span>
              ) : (
                <>
                  <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="Google" className="w-6 h-6" />
                  <span className="text-white font-bold text-lg">{isAr ? 'تسجيل الدخول مع Google' : 'Sign in with Google'}</span>
                </>
              )}
            </button>

            <div className="text-center text-gray-500 text-xs mt-4">
              <p>{isAr ? 'بالضغط على الزر، أنت توافق على شروط الاستخدام وسياسة الخصوصية' : 'By pressing the button, you agree to the terms of use and privacy policy'}</p>
            </div>
        </div>
      </div>
    </div>
  );
};

export default AuthScreen;
