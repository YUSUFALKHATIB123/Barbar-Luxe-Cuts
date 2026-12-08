import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';

// إعدادات Firebase - يجب استبدالها بإعداداتك الحقيقية
// للحصول على الإعدادات:
// 1. اذهب إلى https://console.firebase.google.com
// 2. أنشئ مشروع جديد أو اختر مشروع موجود
// 3. اضغط على أيقونة الإعدادات > Project settings
// 4. في قسم "Your apps" اضغط على "Add app" واختر Web
// 5. انسخ إعدادات firebaseConfig من هناك
// For production, set VITE_FIREBASE_* in `.env.local` (see `.env.example`). Storage bucket must match
// Firebase Console → Project settings → Your apps (same value as "storageBucket" in the web config snippet).
const envOr = (val: string | undefined, fallback: string) =>
  typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;

const firebaseConfig = {
  apiKey: envOr(import.meta.env.VITE_FIREBASE_API_KEY, 'AIzaSyDemoKeyReplaceWithYourOwn'),
  authDomain: envOr(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN, 'luxe-cuts-demo.firebaseapp.com'),
  projectId: envOr(import.meta.env.VITE_FIREBASE_PROJECT_ID, 'luxe-cuts-demo'),
  storageBucket: envOr(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET, 'luxe-cuts-demo.appspot.com'),
  messagingSenderId: envOr(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID, '123456789'),
  appId: envOr(import.meta.env.VITE_FIREBASE_APP_ID, '1:123456789:web:abcdef'),
};

/** True while placeholder API key is used — Storage uploads are skipped (local blob URLs only). */
export const IS_DEMO_FIREBASE = firebaseConfig.apiKey.includes('DemoKeyReplaceWithYourOwn');

/** When false (real `VITE_FIREBASE_*` in `.env.local`), app data is read/written to Firestore instead of in-memory mock state. */
export const USE_FIRESTORE_DATA = !IS_DEMO_FIREBASE;

if (typeof window !== 'undefined' && import.meta.env.DEV && IS_DEMO_FIREBASE) {
  console.warn(
    '[Firebase] Placeholder config: set VITE_FIREBASE_* in .env.local (see .env.example) for Storage, Auth, and Firestore.'
  );
}

// تهيئة Firebase
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
export const storage = getStorage(app);
export const functions = getFunctions(app, 'us-central1');

export const USE_FIREBASE_EMULATORS =
  import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true';

if (USE_FIREBASE_EMULATORS) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  console.info('[Firebase] Connected to local Firebase Emulators (Auth:9099, Firestore:8080, Storage:9199, Functions:5001)');
}
