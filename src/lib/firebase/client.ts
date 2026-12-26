import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getFirestore, Firestore } from 'firebase/firestore';
import { getAuth, Auth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '',
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '',
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || '',
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID || '',
};

const hasFirebaseConfig = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

// Initialize Firebase singleton safely (prevents Next.js build-time crash when env vars are absent)
let app: FirebaseApp | null = null;
if (hasFirebaseConfig) {
  app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
} else if (typeof console !== 'undefined') {
  console.warn(
    'Firebase config is missing (NEXT_PUBLIC_FIREBASE_API_KEY / PROJECT_ID). Set env vars in .env.local or Vercel Dashboard.'
  );
}

export const db: Firestore = (app ? getFirestore(app) : null) as Firestore;
export const auth: Auth = (app ? getAuth(app) : null) as Auth;
export default app;
