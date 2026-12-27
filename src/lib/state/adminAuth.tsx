'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  User
} from 'firebase/auth';
import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  deleteDoc,
  serverTimestamp
} from 'firebase/firestore';
import { auth, db } from '@/lib/firebase/client';
import { isLocalTestMode } from '@/lib/firebase/localTestStore';

export type AdminRole = 'super_admin' | 'volunteer';

export interface AdminUser {
  uid: string;
  email?: string;
  name: string;
  phone?: string;
  role: AdminRole;
}

export interface VolunteerStaff {
  id: string;
  name: string;
  phone: string;
  pin: string;
  assignedVenue?: string;
  accessKey?: string;
  createdAt?: string;
}

// Compact pure-JS SHA-256 fallback (for non-HTTPS LAN environments without crypto.subtle)
function sha256FallbackHex(ascii: string): string {
  const rightRotate = (value: number, amount: number) => (value >>> amount) | (value << (32 - amount));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;
  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;
  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;
  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15], w2 = w[i - 2];
      const a = hash[0], e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 3; j >= 0; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

export async function computeVolunteerAccessKey(phone: string, pin: string): Promise<string> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const cleanPin = pin.trim();
  const payload = `masjid-vol-v1:${cleanPhone}:${cleanPin}`;
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const encoded = new TextEncoder().encode(payload);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256FallbackHex(payload);
}

interface AdminAuthContextType {
  adminUser: AdminUser | null;
  isLoading: boolean;
  loginWithEmail: (email: string, pass: string) => Promise<{ success: boolean; error?: string }>;
  loginWithVolunteerPin: (phone: string, pin: string) => Promise<{ success: boolean; error?: string }>;
  loginAsLocalTestAdmin: () => { success: boolean; error?: string };
  logout: () => Promise<void>;
  volunteers: VolunteerStaff[];
  addVolunteer: (name: string, phone: string, pin: string, assignedVenue?: string) => Promise<{ success: boolean; error?: string }>;
  removeVolunteer: (id: string) => Promise<{ success: boolean; error?: string }>;
}

const AdminAuthContext = createContext<AdminAuthContextType | undefined>(undefined);

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [volunteers, setVolunteers] = useState<VolunteerStaff[]>([]);

  // 1. Fetch Volunteers (Super Admin only) & sync missing volunteerAccess lookup docs
  const fetchVolunteers = async () => {
    try {
      const snap = await getDocs(collection(db, 'volunteers'));
      const list: VolunteerStaff[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...(d.data() as any) });
      });
      setVolunteers(list);

      // Backfill volunteerAccess docs for existing volunteers seamlessly
      for (const vol of list) {
        if (!vol.phone || !vol.pin) continue;
        try {
          const expectedKey = await computeVolunteerAccessKey(vol.phone, vol.pin);
          if (vol.accessKey !== expectedKey) {
            await setDoc(doc(db, 'volunteerAccess', expectedKey), {
              volunteerId: vol.id,
              name: vol.name,
              assignedVenue: vol.assignedVenue || 'General Venue',
              updatedAt: serverTimestamp(),
            });
            await setDoc(
              doc(db, 'volunteers', vol.id),
              { accessKey: expectedKey, updatedAt: serverTimestamp() },
              { merge: true }
            );
            vol.accessKey = expectedKey;
          }
        } catch (syncErr) {
          console.warn('Volunteer access sync warning:', syncErr);
        }
      }
      return list;
    } catch (e) {
      console.warn('Firestore volunteers fetch error:', e);
      return [];
    }
  };

  // 2. Listen to Firebase Auth state for Super Admins
  useEffect(() => {
    // Wipe any legacy plaintext volunteer cache from localStorage
    try {
      localStorage.removeItem('masjid_volunteers_cache');
    } catch {}

    // Check local test admin or volunteer session in localStorage first
    try {
      if (isLocalTestMode()) {
        const localAdmin = localStorage.getItem('masjid_local_test_admin_session');
        if (localAdmin) {
          const parsed = JSON.parse(localAdmin);
          if (parsed?.role === 'super_admin') {
            setAdminUser(parsed);
            setIsLoading(false);
            return;
          }
        }
      }
      const volSession = localStorage.getItem('masjid_volunteer_session');
      if (volSession) {
        const parsed = JSON.parse(volSession);
        if (parsed?.role === 'volunteer') {
          setAdminUser(parsed);
          setIsLoading(false);
          return;
        }
      }
    } catch (e) {}

    if (!auth) {
      setIsLoading(false);
      return;
    }

    setPersistence(auth, browserLocalPersistence).catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser: User | null) => {
      if (firebaseUser) {
        // Super Admin verified by Firebase Auth (must exist in Firebase Console Users)
        setAdminUser({
          uid: firebaseUser.uid,
          email: firebaseUser.email || undefined,
          name: firebaseUser.displayName || 'Committee Super Admin',
          role: 'super_admin',
        });
        fetchVolunteers();
      } else {
        setVolunteers([]);
        const volSession = localStorage.getItem('masjid_volunteer_session');
        const localAdminSession = isLocalTestMode() ? localStorage.getItem('masjid_local_test_admin_session') : null;
        if (!volSession && !localAdminSession) {
          setAdminUser(null);
        }
      }
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, []);

  // 3. Super Admin Email/Password Login (Firebase Console Users ONLY — No Auto-Creation)
  const loginWithEmail = async (email: string, pass: string): Promise<{ success: boolean; error?: string }> => {
    setIsLoading(true);
    const cleanEmail = email.trim().toLowerCase();

    if (!auth) {
      setIsLoading(false);
      return { success: false, error: 'Authentication service is temporarily unavailable.' };
    }

    try {
      localStorage.removeItem('masjid_volunteer_session');
      await setPersistence(auth, browserLocalPersistence).catch(() => {});

      const cred = await signInWithEmailAndPassword(auth, cleanEmail, pass);
      const user: AdminUser = {
        uid: cred.user.uid,
        email: cred.user.email || cleanEmail,
        name: cred.user.displayName || 'Committee Super Admin',
        role: 'super_admin',
      };
      setAdminUser(user);
      await fetchVolunteers();
      setIsLoading(false);
      return { success: true };
    } catch (err: any) {
      setIsLoading(false);
      let errorMsg = 'Invalid email or password.';
      if (
        err.code === 'auth/wrong-password' ||
        err.code === 'auth/invalid-credential' ||
        err.code === 'auth/user-not-found'
      ) {
        errorMsg = 'Invalid email or password, or account not authorized.';
      } else if (err.code === 'auth/too-many-requests') {
        errorMsg = 'Too many failed login attempts. Please wait a moment.';
      } else if (err.code === 'auth/network-request-failed') {
        errorMsg = 'Network error. Please check your internet connection.';
      }
      return { success: false, error: errorMsg };
    }
  };

  // 4. Counter Volunteer PIN Login (Single hashed doc get — zero public list exposure)
  const loginWithVolunteerPin = async (phone: string, pin: string): Promise<{ success: boolean; error?: string }> => {
    setIsLoading(true);
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const cleanPin = pin.trim();

    if (cleanPhone.length !== 10) {
      setIsLoading(false);
      return { success: false, error: 'Please enter a valid 10-digit mobile number.' };
    }

    if (cleanPin.length < 4) {
      setIsLoading(false);
      return { success: false, error: 'PIN must be at least 4 digits.' };
    }

    try {
      const accessKey = await computeVolunteerAccessKey(cleanPhone, cleanPin);
      const accessSnap = await getDoc(doc(db, 'volunteerAccess', accessKey));

      if (accessSnap.exists()) {
        const data = accessSnap.data() as {
          volunteerId?: string;
          name?: string;
          assignedVenue?: string;
        };
        const volUser: AdminUser = {
          uid: data.volunteerId || `vol-${accessKey.slice(0, 12)}`,
          phone: cleanPhone,
          name: data.name || 'Volunteer',
          role: 'volunteer',
        };
        setAdminUser(volUser);
        localStorage.setItem('masjid_volunteer_session', JSON.stringify(volUser));
        setIsLoading(false);
        return { success: true };
      }
    } catch (err) {
      console.warn('Volunteer access lookup failed:', err);
    }

    setIsLoading(false);
    return { success: false, error: 'Invalid Mobile Number or PIN. Please contact the Committee Super Admin.' };
  };

  // 5. Add Volunteer (Super Admin only)
  const addVolunteer = async (name: string, phone: string, pin: string, assignedVenue?: string): Promise<{ success: boolean; error?: string }> => {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const cleanPin = pin.trim();

    if (!name.trim()) return { success: false, error: 'Please enter volunteer name' };
    if (cleanPhone.length !== 10) return { success: false, error: 'Please enter a valid 10-digit mobile number' };
    if (cleanPin.length < 4) return { success: false, error: 'PIN must be at least 4 digits' };

    const accessKey = await computeVolunteerAccessKey(cleanPhone, cleanPin);
    const newVol: VolunteerStaff = {
      id: `vol-${Date.now()}`,
      name: name.trim(),
      phone: cleanPhone,
      pin: cleanPin,
      assignedVenue: assignedVenue || 'General Venue',
      accessKey,
      createdAt: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'volunteers', newVol.id), {
        ...newVol,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'volunteerAccess', accessKey), {
        volunteerId: newVol.id,
        name: newVol.name,
        assignedVenue: newVol.assignedVenue,
        updatedAt: serverTimestamp(),
      });
    } catch (e: any) {
      console.error('Save volunteer error:', e);
      return { success: false, error: 'Failed to save volunteer. Please check admin permissions.' };
    }

    const updated = [newVol, ...volunteers.filter((v) => v.id !== newVol.id)];
    setVolunteers(updated);

    return { success: true };
  };

  // 6. Remove Volunteer (Super Admin only)
  const removeVolunteer = async (id: string): Promise<{ success: boolean; error?: string }> => {
    const targetVol = volunteers.find((v) => v.id === id);
    try {
      await deleteDoc(doc(db, 'volunteers', id));
      if (targetVol) {
        const keyToDelete =
          targetVol.accessKey || (await computeVolunteerAccessKey(targetVol.phone, targetVol.pin));
        await deleteDoc(doc(db, 'volunteerAccess', keyToDelete)).catch(() => {});
      }
    } catch (e: any) {
      console.error('Firestore delete volunteer error:', e);
      return { success: false, error: `Failed to delete from database: ${e?.message || 'Error'}` };
    }

    const updated = volunteers.filter((v) => v.id !== id);
    setVolunteers(updated);

    return { success: true };
  };

  // 7. Local Test Sandbox Super Admin Login (STRICTLY Local Test Mode Only)
  const loginAsLocalTestAdmin = (): { success: boolean; error?: string } => {
    if (!isLocalTestMode()) {
      return { success: false, error: 'Local test mode is disabled.' };
    }
    const testUser: AdminUser = {
      uid: 'local-test-super-admin',
      email: 'sandbox-admin@local.test',
      name: 'Local Test Super Admin',
      role: 'super_admin',
    };
    setAdminUser(testUser);
    try {
      localStorage.removeItem('masjid_volunteer_session');
      localStorage.setItem('masjid_local_test_admin_session', JSON.stringify(testUser));
    } catch {}
    return { success: true };
  };

  // 8. Logout
  const logout = async () => {
    setIsLoading(true);
    localStorage.removeItem('masjid_volunteer_session');
    localStorage.removeItem('masjid_local_test_admin_session');
    localStorage.removeItem('masjid_volunteers_cache');
    setVolunteers([]);
    try {
      if (auth) {
        await signOut(auth);
      }
    } catch (e) {}
    setAdminUser(null);
    setIsLoading(false);
  };

  return (
    <AdminAuthContext.Provider
      value={{
        adminUser,
        isLoading,
        loginWithEmail,
        loginWithVolunteerPin,
        loginAsLocalTestAdmin,
        logout,
        volunteers,
        addVolunteer,
        removeVolunteer,
      }}
    >
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth() {
  const context = useContext(AdminAuthContext);
  if (!context) {
    throw new Error('useAdminAuth must be used within an AdminAuthProvider');
  }
  return context;
}
