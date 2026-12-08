
import React, { useState, useEffect, useRef, createContext, useContext } from 'react';
import { Screen, User, isManagerOrOwnerRole } from '../types';
import { firebase } from '../services/FirebaseMock';
import { USE_FIRESTORE_DATA } from '../services/firebaseConfig';
import SplashScreen from '../pages/SplashScreen';
import OnboardingScreen from '../pages/OnboardingScreen';
import AuthScreen from '../pages/AuthScreen';
import ProfileSetup from '../pages/ProfileSetup';
import HomeScreen from '../pages/HomeScreen';
import BarberProfileScreen from '../pages/BarberProfileScreen';
import PaymentScreen from '../pages/PaymentScreen';
import ConfirmationScreen from '../pages/ConfirmationScreen';
import SettingsScreen from '../pages/SettingsScreen';
import BarberDashboard from '../pages/BarberDashboard';
import BranchManagerDashboard from '../pages/BranchManagerDashboard';
import BookingHistory from '../pages/BookingHistory';
import { translations } from '../locales/translations';
import { NotificationService } from '../services/NotificationService';

interface AppState {
  user: User | null;
  language: 'ar' | 'en';
  setUser: (u: User | null) => void;
  setLanguage: (l: 'ar' | 'en') => void;
  t: (key: keyof typeof translations['ar']) => string;
}

const AppContext = createContext<AppState | undefined>(undefined);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used within Provider");
  return context;
};

const App: React.FC = () => {
  const [currentScreen, setCurrentScreen] = useState<Screen>(Screen.Splash);
  const [user, setUser] = useState<User | null>(null);
  const [language, setLanguage] = useState<'ar' | 'en'>('ar');
  const [selectedData, setSelectedData] = useState<any>(null);
  const [authInitializing, setAuthInitializing] = useState<boolean>(USE_FIRESTORE_DATA);
  const [splashDone, setSplashDone] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string>('');
  const [restoredAuthUser, setRestoredAuthUser] = useState<Partial<User> | null>(null);
  const lastRoutedUidRef = useRef<string | null>(null);

  const t = (key: keyof typeof translations['ar']) => {
    return translations[language][key] || key;
  };

  const navigate = (screen: Screen, data?: any) => {
    if (data) setSelectedData(data);
    setCurrentScreen(screen);
  };

  const routeAuthenticatedUser = (u: Partial<User>) => {
    if (u.disabled === true) {
      firebase.signOut().catch(console.error);
      setUser(null);
      setSelectedData(null);
      setAuthNotice(
        language === 'ar'
          ? 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة الصالون.'
          : 'This account has been disabled. Please contact salon management.'
      );
      navigate(Screen.Auth);
      return;
    }

    setAuthNotice('');
    if (u.phone) {
      setUser(u as User);
      if (u.uid) {
        NotificationService.initializeForUser(u.uid).catch(console.error);
      }
      if (u.role === 'barber') {
        navigate(Screen.BarberDashboard);
      } else if (isManagerOrOwnerRole(u.role)) {
        navigate(Screen.BranchManagerDashboard);
      } else {
        navigate(Screen.Home);
      }
    } else {
      navigate(Screen.ProfileSetup, u);
    }
  };

  const logout = () => {
    firebase.signOut().catch(console.error);
    NotificationService.clearAll();
    lastRoutedUidRef.current = null;
    setUser(null);
    setSelectedData(null);
    setRestoredAuthUser(null);
    setAuthNotice('');
    setCurrentScreen(Screen.Auth);
  };

  useEffect(() => {
    const timer = setTimeout(() => setSplashDone(true), 2500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!USE_FIRESTORE_DATA) {
      setAuthInitializing(false);
      return;
    }
    let active = true;

    // Handle any pending signInWithRedirect result without duplicating navigation
    firebase
      .handleRedirectResult()
      .then((redirectUser) => {
        if (!active || !redirectUser) return;
        setRestoredAuthUser(redirectUser);
        setAuthInitializing(false);
      })
      .catch((err: any) => {
        if (!active) return;
        const code = err?.code || '';
        if (code === 'auth/user-disabled') {
          setAuthNotice(
            language === 'ar'
              ? 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة الصالون.'
              : 'This account has been disabled. Please contact salon management.'
          );
        } else if (code === 'permission-denied' || err?.stage === 'firestore_profile_read') {
          setAuthNotice(
            language === 'ar'
              ? 'تم التحقق من حساب Google بنجاح، لكن تعذر قراءة ملفك الشخصي من قاعدة البيانات.'
              : 'Google Sign-In succeeded, but reading your profile failed.'
          );
        }
        setAuthInitializing(false);
      });

    const unsubscribe = firebase.onAuthStateChanged((authUser) => {
      if (!active) return;
      setRestoredAuthUser(authUser);
      setAuthInitializing(false);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!splashDone || authInitializing) return;
    if (currentScreen !== Screen.Splash) return;

    if (restoredAuthUser) {
      const uid = restoredAuthUser.uid || null;
      if (uid && lastRoutedUidRef.current === uid) return;
      lastRoutedUidRef.current = uid;
      routeAuthenticatedUser(restoredAuthUser);
    } else {
      navigate(Screen.Onboarding);
    }
  }, [splashDone, authInitializing, restoredAuthUser, currentScreen]);

  const isRTL = language === 'ar';
  const screenTransitionClass = 'h-full w-full screen-enter';

  const renderCurrentScreen = () => {
    if (currentScreen === Screen.Splash) return <SplashScreen />;
    if (currentScreen === Screen.Onboarding) return <OnboardingScreen onComplete={() => navigate(Screen.Auth)} />;
    if (currentScreen === Screen.Auth) {
      return (
        <AuthScreen
          initialError={authNotice}
          onLogin={async (u) => {
            routeAuthenticatedUser(u);
          }}
        />
      );
    }
    if (currentScreen === Screen.ProfileSetup) {
      return <ProfileSetup initialData={selectedData} onDone={async (u) => { 
        setUser(u);
        // تهيئة الإشعارات للمستخدم الجديد
        if (u.uid) {
          NotificationService.initializeForUser(u.uid).catch(console.error);
        }
        navigate(Screen.Home);
      }} />;
    }
    if (currentScreen === Screen.Home) {
      return <HomeScreen onProfile={() => navigate(Screen.Settings)} onSelectBarber={(b) => navigate(Screen.BarberProfile, b)} />;
    }
    if (currentScreen === Screen.BarberProfile) {
      return <BarberProfileScreen barber={selectedData} onBack={() => navigate(Screen.Home)} onBook={(b) => navigate(Screen.Payment, b)} />;
    }
    if (currentScreen === Screen.Payment) {
      return <PaymentScreen booking={selectedData} onBack={() => navigate(Screen.BarberProfile, selectedData.barber)} onDone={(createdBooking) => navigate(Screen.Confirmation, createdBooking)} />;
    }
    if (currentScreen === Screen.Confirmation) {
      return <ConfirmationScreen onFinish={() => {
        // جدولة إشعارات للحجز الجديد
        if (selectedData && user?.uid) {
          NotificationService.scheduleBookingNotifications(selectedData);
        }
        navigate(Screen.Home);
      }} booking={selectedData} />;
    }
    if (currentScreen === Screen.Settings) {
      return (
        <SettingsScreen
          onBack={() => {
            if (user?.role === 'barber') {
              navigate(Screen.BarberDashboard);
            } else if (isManagerOrOwnerRole(user?.role)) {
              navigate(Screen.BranchManagerDashboard);
            } else {
              navigate(Screen.Home);
            }
          }}
          onHistory={() => navigate(Screen.BookingHistory)}
          onAdmin={() => {
            if (user?.role === 'barber') {
              navigate(Screen.BarberDashboard);
            } else if (isManagerOrOwnerRole(user?.role)) {
              navigate(Screen.BranchManagerDashboard);
            }
          }}
          onLogout={() => {
            NotificationService.clearAll();
            logout();
          }}
        />
      );
    }
    if (currentScreen === Screen.BarberDashboard) {
      return <BarberDashboard onProfile={() => navigate(Screen.Settings)} />;
    }
    if (currentScreen === Screen.BranchManagerDashboard) {
      return <BranchManagerDashboard onProfile={() => navigate(Screen.Settings)} />;
    }
    if (currentScreen === Screen.BookingHistory) {
      return <BookingHistory onBack={() => navigate(Screen.Settings)} />;
    }
    return null;
  };

  return (
    <AppContext.Provider value={{ user, language, setUser, setLanguage, t }}>
      <div
        lang={language}
        className={`min-h-[100dvh] w-full bg-background-dark ${isRTL ? 'font-sans' : 'font-latin'}`}
        dir={isRTL ? 'rtl' : 'ltr'}
      >
        <div className="relative min-h-[100dvh] h-[100dvh] w-full max-w-none overflow-hidden">
          <div className={screenTransitionClass} key={currentScreen}>
            {renderCurrentScreen()}
          </div>
        </div>
      </div>
    </AppContext.Provider>
  );
};

export default App;
