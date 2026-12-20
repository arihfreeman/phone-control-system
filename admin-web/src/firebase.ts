import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, setPersistence } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging';

export const FUNCTIONS_BASE_URL = (
  import.meta.env.VITE_FUNCTIONS_BASE_URL ||
  'https://us-central1-phone-control-system.cloudfunctions.net'
).replace(/\/+$/, '');

export const isFirebaseConfigured = Boolean(
  import.meta.env.VITE_FIREBASE_API_KEY &&
    import.meta.env.VITE_FIREBASE_APP_ID
);

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'phone-control-system.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'phone-control-system',
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'phone-control-system.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});
export const db = getFirestore(app);

export async function requestWebPushToken(): Promise<string> {
  const supported = await isSupported();
  if (!supported || !('serviceWorker' in navigator) || !('Notification' in window)) {
    throw new Error('Web Push is not supported in this browser.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
  const messaging = getMessaging(app);
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  if (!vapidKey) {
    throw new Error('Missing VITE_FIREBASE_VAPID_KEY in environment configuration.');
  }

  const token = await getToken(messaging, {
    vapidKey,
    serviceWorkerRegistration: registration,
  });

  if (!token) {
    throw new Error('Could not obtain Web Push token.');
  }
  return token;
}

export async function listenForegroundMessages(
  callback: (title: string, body: string) => void
): Promise<(() => void) | null> {
  const supported = await isSupported();
  if (!supported) return null;
  const messaging = getMessaging(app);
  return onMessage(messaging, (payload) => {
    const title = payload.data?.title || payload.notification?.title || 'Phone Control';
    const body = payload.data?.body || payload.notification?.body || '';
    callback(title, body);
  });
}
