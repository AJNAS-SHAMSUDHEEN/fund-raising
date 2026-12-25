import {
  PaymentRecord,
  PaymentSettingsConfig,
  UtrRegistryEntry,
} from '@/lib/types/payment';
import { DEFAULT_PAYMENT_SETTINGS } from '@/lib/payments/paymentLogic';

export interface LocalTestDbState {
  offers: any[];
  cashCollections: any[];
  payments: PaymentRecord[];
  utrRegistry: Record<string, UtrRegistryEntry>;
  events: Record<string, any>;
  aggregates: {
    targetAmountPaise: number;
    totalOfferedPaise: number;
    totalVerifiedPaise: number;
    totalOnlinePaise: number;
    totalCashPaise: number;
    offerCount: number;
    verifiedCount: number;
    lastReceiptNumber: number;
    centCount: number;
    sqFtCount: number;
    musallaCount: number;
  };
  paymentSettings: PaymentSettingsConfig;
}

const STORAGE_KEY = 'masjid_local_test_db_v1';
const UPDATE_EVENT = 'masjid_local_test_db_updated';

let memoryDb: LocalTestDbState | null = null;

export function isLocalTestMode(): boolean {
  if (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_LOCAL_TEST_MODE === 'true') {
    return true;
  }
  if (typeof process !== 'undefined' && process.env?.LOCAL_TEST_MODE === 'true') {
    return true;
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const isLocalHost = host === 'localhost' || host === '127.0.0.1';
    if (isLocalHost) {
      try {
        if (localStorage.getItem('masjid_local_test_mode') === 'true') return true;
      } catch {}
    }
  }
  return false;
}

export function createInitialLocalTestDb(): LocalTestDbState {
  const nowIso = new Date().toISOString();
  return {
    offers: [
      {
        id: 'test-offer-100k',
        offerNumber: 'OFF-2026-90001',
        contributorName: 'Test Donor A (Rasheed)',
        contributorPhone: '9999900001',
        contributorPlace: 'Kuppam (Test)',
        offerType: 'cash',
        quantity: 1,
        unitRatePaise: 10000000,
        totalOfferedPaise: 10000000, // ₹1,00,000
        commitmentType: 'installments',
        commitmentMonths: 3,
        paidPaise: 0,
        status: 'pledged',
        eventId: 'general',
        eventName: 'General Campaign',
        receivingEntity: 'unit',
        createdAt: nowIso,
      },
      {
        id: 'test-offer-partial',
        offerNumber: 'OFF-2026-90002',
        contributorName: 'Test Donor B (Hameed)',
        contributorPhone: '9999900002',
        contributorPlace: 'Taliparamba (Test)',
        offerType: 'musalla',
        quantity: 2,
        unitRatePaise: 1036000,
        totalOfferedPaise: 2072000, // ₹20,720
        commitmentType: 'installments',
        commitmentMonths: 3,
        paidPaise: 1036000, // ₹10,360 already verified
        status: 'partial',
        eventId: 'general',
        eventName: 'General Campaign',
        receivingEntity: 'unit',
        createdAt: nowIso,
      },
    ],
    cashCollections: [
      {
        id: 'test-cash-direct-1',
        receiptNumber: '1001',
        erNo: 1001,
        contributorName: 'Test Direct Cash Donor',
        contributorPhone: '9999900003',
        contributorPlace: 'Kuppam (Test)',
        hasNoPhone: false,
        receivingEntity: 'unit',
        receivingEntityName: '',
        offerType: 'cash',
        quantity: 1,
        amountPaise: 500000, // ₹5,000
        collectorName: 'Test Admin',
        eventId: 'general',
        eventName: 'General Campaign',
        offerId: '',
        notes: 'Test direct cash collection',
        status: 'verified',
        createdAt: nowIso,
      },
    ],
    payments: [],
    utrRegistry: {},
    events: {},
    aggregates: {
      targetAmountPaise: 1100000000,
      totalOfferedPaise: 12572000,
      totalVerifiedPaise: 1536000,
      totalOnlinePaise: 0,
      totalCashPaise: 1536000,
      offerCount: 3,
      verifiedCount: 1,
      lastReceiptNumber: 1001,
      centCount: 0,
      sqFtCount: 0,
      musallaCount: 2,
    },
    paymentSettings: {
      ...DEFAULT_PAYMENT_SETTINGS,
      merchantUpiId: 'sandbox-merchant@testupi',
      merchantDisplayName: 'Sandbox Test Masjid Fund',
      bankAccountName: 'Sandbox Test Account',
      bankAccountNumber: '00000000000',
      bankIfsc: 'SBIN0000000',
      bankBranch: 'SANDBOX',
      isUpiEnabled: true,
    },
  };
}

export function readLocalTestDb(): LocalTestDbState {
  if (typeof window === 'undefined') {
    if (!memoryDb) {
      memoryDb = createInitialLocalTestDb();
    }
    return memoryDb;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as LocalTestDbState;
    }
  } catch {}
  const initial = createInitialLocalTestDb();
  writeLocalTestDb(initial);
  return initial;
}

export function writeLocalTestDb(nextState: LocalTestDbState): void {
  if (typeof window === 'undefined') {
    memoryDb = nextState;
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
    window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
  } catch (e) {
    console.warn('Local test store write warning:', e);
  }
}

export function resetLocalTestDb(): LocalTestDbState {
  const fresh = createInitialLocalTestDb();
  writeLocalTestDb(fresh);
  return fresh;
}

export function subscribeLocalTestDb(callback: (state: LocalTestDbState) => void): () => void {
  callback(readLocalTestDb());
  if (typeof window === 'undefined') {
    return () => {};
  }
  const handler = () => {
    callback(readLocalTestDb());
  };
  window.addEventListener(UPDATE_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(UPDATE_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}
