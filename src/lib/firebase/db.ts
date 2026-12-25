import {
  runTransaction,
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  increment,
  Timestamp,
  Unsubscribe,
  updateDoc,
  deleteDoc
} from 'firebase/firestore';
import { db } from './client';
import { OfferType, ReceivingEntity } from '@/lib/types';
import {
  isLocalTestMode,
  readLocalTestDb,
  subscribeLocalTestDb,
  writeLocalTestDb,
} from './localTestStore';

export interface FirestoreOffer {
  id?: string;
  contributorName: string;
  contributorPhone: string;
  offerType: OfferType;
  quantity: number;
  totalOfferedPaise: number;
  paidPaise?: number;
  allowPublicDisplay: boolean;
  status: 'pledged' | 'partial' | 'completed';
  createdAt?: any;
}

export interface FirestoreCashCollection {
  id?: string;
  receiptNumber: string;
  contributorName: string;
  contributorPhone: string;
  offerType: OfferType;
  quantity: number;
  amountPaise: number;
  collectorName: string;
  status: 'verified' | 'pending_verification';
  createdAt?: any;
}

export interface CampaignAggregatesData {
  targetAmountPaise: number;
  totalOfferedPaise: number;
  totalVerifiedPaise: number;
  offerCount: number;
  verifiedCount: number;
  centCount: number;
  sqFtCount: number;
  musallaCount: number;
  updatedAt?: any;
}

const AGGREGATES_DOC_PATH = 'campaignAggregates/main';

// 1. Submit a new Public Offer (Optionally tagged to an event)
export async function submitOfferToFirebase(offerData: {
  contributorName?: string;
  contributorPhone: string;
  contributorPlace?: string;
  offerType: OfferType;
  quantity: number;
  totalOfferedPaise: number;
  unitRatePaise?: number;
  commitmentType?: 'one_time' | 'installments';
  commitmentMonths?: number;
  allowPublicDisplay?: boolean;
  eventId?: string;
  eventName?: string;
  offerNumber?: string;
}) {
  try {
    const generatedOfferNumber = offerData.offerNumber || `OFF-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const id = `test-offer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nowIso = new Date().toISOString();
      localDb.offers.unshift({
        id,
        ...offerData,
        offerNumber: generatedOfferNumber,
        contributorName: offerData.contributorName?.trim() || 'Well Wisher',
        contributorPlace: offerData.contributorPlace?.trim() || '',
        commitmentType: offerData.commitmentType || 'one_time',
        commitmentMonths: offerData.commitmentMonths || 1,
        unitRatePaise: offerData.unitRatePaise || 0,
        eventId: offerData.eventId || 'general',
        eventName: offerData.eventName || 'General Campaign',
        receivingEntity: 'unit',
        paidPaise: 0,
        status: 'pledged',
        createdAt: nowIso,
      });
      localDb.aggregates.totalOfferedPaise = (localDb.aggregates.totalOfferedPaise || 0) + offerData.totalOfferedPaise;
      localDb.aggregates.offerCount = (localDb.aggregates.offerCount || 0) + 1;
      if (offerData.eventId && offerData.eventId !== 'general') {
        const ev = localDb.events[offerData.eventId] || {
          id: offerData.eventId,
          name: offerData.eventName || offerData.eventId,
          totalOfferedPaise: 0,
          totalVerifiedPaise: 0,
          offerCount: 0,
          verifiedCount: 0,
        };
        ev.totalOfferedPaise += offerData.totalOfferedPaise;
        ev.offerCount += 1;
        localDb.events[offerData.eventId] = ev;
      }
      writeLocalTestDb(localDb);
      return id;
    }

    const docRef = await addDoc(collection(db, 'offers'), {
      ...offerData,
      offerNumber: generatedOfferNumber,
      contributorName: offerData.contributorName?.trim() || 'Well Wisher',
      contributorPlace: offerData.contributorPlace?.trim() || '',
      commitmentType: offerData.commitmentType || 'one_time',
      commitmentMonths: offerData.commitmentMonths || 1,
      unitRatePaise: offerData.unitRatePaise || 0,
      eventId: offerData.eventId || 'general',
      eventName: offerData.eventName || 'General Campaign',
      paidPaise: 0,
      status: 'pledged',
      createdAt: serverTimestamp(),
    });

    // 1. Increment grand total aggregate counter document
    const aggRef = doc(db, 'campaignAggregates', 'main');
    await setDoc(
      aggRef,
      {
        totalOfferedPaise: increment(offerData.totalOfferedPaise),
        offerCount: increment(1),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // 2. Increment Event-Specific aggregate document if tagged
    if (offerData.eventId && offerData.eventId !== 'general') {
      const eventRef = doc(db, 'events', offerData.eventId);
      await setDoc(
        eventRef,
        {
          name: offerData.eventName || offerData.eventId,
          totalOfferedPaise: increment(offerData.totalOfferedPaise),
          offerCount: increment(1),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    return docRef.id;
  } catch (error) {
    console.error('Error submitting offer to Firebase:', error);
    throw error;
  }
}

// 1b. Update an Existing Offer (Admin Correction)
export async function updateOfferInFirebase(
  offerId: string,
  updatedData: {
    contributorName?: string;
    contributorPhone?: string;
    contributorPlace?: string;
    offerType?: OfferType;
    quantity?: number;
    totalOfferedPaise?: number;
    paidPaise?: number;
    status?: 'pledged' | 'partial' | 'completed' | 'cancelled' | 'verified';
    receivingEntity?: ReceivingEntity;
    receivingEntityName?: string;
    eventId?: string;
    eventName?: string;
  },
  previousAmountPaise: number,
  previousEventId?: string,
  adminUserName?: string,
  previousPaidPaise?: number
) {
  try {
    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const idx = localDb.offers.findIndex((o: any) => o.id === offerId);
      if (idx !== -1) {
        const prev = localDb.offers[idx];
        localDb.offers[idx] = { ...prev, ...updatedData, updatedAt: new Date().toISOString() };
        const diffPaise = (updatedData.totalOfferedPaise ?? previousAmountPaise) - previousAmountPaise;
        const diffPaid = updatedData.paidPaise !== undefined && previousPaidPaise !== undefined
          ? updatedData.paidPaise - previousPaidPaise
          : 0;
        localDb.aggregates.totalOfferedPaise = Math.max(0, (localDb.aggregates.totalOfferedPaise || 0) + diffPaise);
        localDb.aggregates.totalVerifiedPaise = Math.max(0, (localDb.aggregates.totalVerifiedPaise || 0) + diffPaid);
        writeLocalTestDb(localDb);
      }
      return true;
    }

    const offerRef = doc(db, 'offers', offerId);
    await updateDoc(offerRef, {
      ...updatedData,
      lastEditedAt: serverTimestamp(),
      lastEditedBy: adminUserName || 'Super Admin',
      updatedAt: serverTimestamp(),
    });

    // Synchronize receiving committee to linked cash collections if updated
    if (updatedData.receivingEntity) {
      try {
        const qCash = query(collection(db, 'cashCollections'), where('offerId', '==', offerId));
        const cashSnaps = await getDocs(qCash);
        for (const cSnap of cashSnaps.docs) {
          await updateDoc(doc(db, 'cashCollections', cSnap.id), {
            receivingEntity: updatedData.receivingEntity,
            receivingEntityName: updatedData.receivingEntityName || '',
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        console.warn('Could not sync receivingEntity to linked cash collections:', err);
      }
    }

    const newAmount = updatedData.totalOfferedPaise ?? previousAmountPaise;
    const diffPaise = newAmount - previousAmountPaise;

    const newPaid = updatedData.paidPaise;
    const diffPaidPaise = (newPaid !== undefined && previousPaidPaise !== undefined)
      ? (newPaid - previousPaidPaise)
      : 0;

    // Adjust campaign-level total if offered amount or verified paid amount changed
    if (diffPaise !== 0 || diffPaidPaise !== 0) {
      const aggRef = doc(db, 'campaignAggregates', 'main');
      const aggUpdates: any = {
        updatedAt: serverTimestamp(),
      };
      if (diffPaise !== 0) {
        aggUpdates.totalOfferedPaise = increment(diffPaise);
      }
      if (diffPaidPaise !== 0) {
        aggUpdates.totalVerifiedPaise = increment(diffPaidPaise);
      }
      await setDoc(aggRef, aggUpdates, { merge: true });
    }

    // Handle event-level adjustments
    const currentEventId = updatedData.eventId ?? previousEventId;
    if (previousEventId && updatedData.eventId && previousEventId !== updatedData.eventId) {
      if (previousEventId !== 'general') {
        const prevEventRef = doc(db, 'events', previousEventId);
        await setDoc(
          prevEventRef,
          {
            totalOfferedPaise: increment(-previousAmountPaise),
            totalVerifiedPaise: diffPaidPaise !== 0 ? increment(- (previousPaidPaise || 0)) : increment(0),
            offerCount: increment(-1),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      if (updatedData.eventId !== 'general') {
        const newEventRef = doc(db, 'events', updatedData.eventId);
        await setDoc(
          newEventRef,
          {
            name: updatedData.eventName || updatedData.eventId,
            totalOfferedPaise: increment(newAmount),
            totalVerifiedPaise: increment(newPaid ?? 0),
            offerCount: increment(1),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    } else {
      if (currentEventId && currentEventId !== 'general') {
        if (diffPaise !== 0 || diffPaidPaise !== 0) {
          const eventRef = doc(db, 'events', currentEventId);
          const evUpdates: any = {
            name: updatedData.eventName || currentEventId,
            updatedAt: serverTimestamp(),
          };
          if (diffPaise !== 0) evUpdates.totalOfferedPaise = increment(diffPaise);
          if (diffPaidPaise !== 0) evUpdates.totalVerifiedPaise = increment(diffPaidPaise);
          await setDoc(eventRef, evUpdates, { merge: true });
        }
      }
    }

    return true;
  } catch (error) {
    console.error('Error updating offer in Firebase:', error);
    throw error;
  }
}

// 1c. Remove/Delete an Offer (Admin Mistake Removal)
export async function deleteOfferFromFirebase(
  offerId: string,
  amountPaise: number,
  eventId?: string
) {
  try {
    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      localDb.offers = localDb.offers.filter((o: any) => o.id !== offerId);
      localDb.aggregates.totalOfferedPaise = Math.max(0, (localDb.aggregates.totalOfferedPaise || 0) - Math.max(0, amountPaise));
      localDb.aggregates.offerCount = Math.max(0, (localDb.aggregates.offerCount || 1) - 1);
      writeLocalTestDb(localDb);
      return true;
    }

    const offerRef = doc(db, 'offers', offerId);
    await deleteDoc(offerRef);

    // Decrement grand totals
    const aggRef = doc(db, 'campaignAggregates', 'main');
    await setDoc(
      aggRef,
      {
        totalOfferedPaise: increment(-Math.max(0, amountPaise)),
        offerCount: increment(-1),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // Decrement event totals if applicable
    if (eventId && eventId !== 'general') {
      const eventRef = doc(db, 'events', eventId);
      await setDoc(
        eventRef,
        {
          totalOfferedPaise: increment(-Math.max(0, amountPaise)),
          offerCount: increment(-1),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    return true;
  } catch (error) {
    console.error('Error deleting offer from Firebase:', error);
    throw error;
  }
}

export interface DonorOfferRecord {
  id: string;
  offerType: OfferType;
  quantity: number;
  totalOfferedPaise: number;
  paidPaise: number;
  remainingPaise: number;
  status: string;
  date: string;
  eventName?: string;
  eventId?: string;
}

export interface DonorHistory {
  phone: string;
  contributorName: string;
  contributorPlace?: string;
  totalOfferedPaise: number;
  totalPaidPaise: number;
  remainingPaise: number;
  offers: DonorOfferRecord[];
  recentCashPayments: Array<{
    id: string;
    receiptNumber: string;
    amountPaise: number;
    date: string;
    eventName?: string;
  }>;
}


// 2a. Sequential Atomic Receipt Number Generator (Starting from 1001)
export async function getNextReceiptNumber(): Promise<string> {
  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const current = localDb.aggregates.lastReceiptNumber || 1000;
    const nextNumber = current >= 1001 ? current + 1 : 1001;
    localDb.aggregates.lastReceiptNumber = nextNumber;
    writeLocalTestDb(localDb);
    return String(nextNumber);
  }

  try {
    const aggregateRef = doc(db, 'campaignAggregates', 'main');
    const nextVal = await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(aggregateRef);
      let nextNumber = 1001;
      if (snap.exists()) {
        const current = snap.data().lastReceiptNumber;
        if (typeof current === 'number' && current >= 1001) {
          nextNumber = current + 1;
        } else {
          nextNumber = 1001;
        }
      }
      transaction.set(aggregateRef, { lastReceiptNumber: nextNumber, updatedAt: serverTimestamp() }, { merge: true });
      return nextNumber;
    });
    return String(nextVal);
  } catch (err) {
    console.error('Error generating sequential receipt number:', err);
    try {
      const snap = await getDocs(collection(db, 'cashCollections'));
      return String(1001 + snap.size);
    } catch {
      return '1001';
    }
  }
}

// 1d. Update an Existing Cash Collection (Admin Correction)
export async function updateCashCollectionInFirebase(
  cashId: string,
  updatedData: {
    contributorName?: string;
    contributorPhone?: string;
    contributorPlace?: string;
    amountPaise?: number;
    offerType?: OfferType;
    quantity?: number;
    receivingEntity?: ReceivingEntity;
    receivingEntityName?: string;
    eventId?: string;
    eventName?: string;
    notes?: string;
    offerId?: string;
  },
  previousAmountPaise: number,
  previousEventId?: string,
  adminUserName?: string
) {
  try {
    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const idx = localDb.cashCollections.findIndex((c: any) => c.id === cashId);
      if (idx !== -1) {
        localDb.cashCollections[idx] = { ...localDb.cashCollections[idx], ...updatedData, updatedAt: new Date().toISOString() };
        const diff = (updatedData.amountPaise ?? previousAmountPaise) - previousAmountPaise;
        localDb.aggregates.totalVerifiedPaise = Math.max(0, (localDb.aggregates.totalVerifiedPaise || 0) + diff);
        writeLocalTestDb(localDb);
      }
      return true;
    }

    const cashRef = doc(db, 'cashCollections', cashId);
    const prevCashSnap = await getDoc(cashRef);
    const prevData = prevCashSnap.exists() ? prevCashSnap.data() : null;

    const newAmountPaise = updatedData.amountPaise ?? previousAmountPaise;
    const diffPaise = newAmountPaise - previousAmountPaise;
    const linkedOfferId = updatedData.offerId ?? prevData?.offerId;
    const isDirectCash = !linkedOfferId || linkedOfferId.startsWith('mock-');

    // 1. Update the cash collection document itself
    await updateDoc(cashRef, {
      ...updatedData,
      lastEditedAt: serverTimestamp(),
      lastEditedBy: adminUserName || 'Super Admin',
      updatedAt: serverTimestamp(),
    });

    // 2. Adjust Campaign-level aggregate verified totals if amount changed
    if (diffPaise !== 0) {
      const aggRef = doc(db, 'campaignAggregates', 'main');
      await setDoc(
        aggRef,
        {
          totalVerifiedPaise: increment(diffPaise),
          ...(isDirectCash ? { totalOfferedPaise: increment(diffPaise) } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    // 3. If linked to an offer, update the parent offer's paidPaise and status
    if (linkedOfferId && !linkedOfferId.startsWith('mock-')) {
      try {
        let offerRef = doc(db, 'offers', linkedOfferId);
        let offerSnap = await getDoc(offerRef);
        if (!offerSnap.exists()) {
          const qSnap = await getDocs(query(collection(db, 'offers'), where('offerNumber', '==', linkedOfferId), limit(1)));
          if (!qSnap.empty) {
            offerSnap = qSnap.docs[0];
            offerRef = offerSnap.ref;
          }
        }
        if (offerSnap.exists()) {
          const offerData = offerSnap.data();
          const currentPaidPaise = Number(offerData.paidPaise || 0);
          const totalOfferedPaise = Number(offerData.totalOfferedPaise || 0);
          const newPaidPaise = Math.max(0, currentPaidPaise + diffPaise);
          const newStatus = newPaidPaise >= totalOfferedPaise && totalOfferedPaise > 0 ? 'verified' : (newPaidPaise > 0 ? 'partial' : 'pledged');

          await setDoc(
            offerRef,
            {
              paidPaise: newPaidPaise,
              status: newStatus,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }
      } catch (e) {
        console.warn('Could not update parent offer status during cash edit:', e);
      }
    }

    // 4. Handle event-level adjustments
    const currentEventId = updatedData.eventId ?? previousEventId;
    if (previousEventId && updatedData.eventId && previousEventId !== updatedData.eventId) {
      if (previousEventId !== 'general') {
        const prevEventRef = doc(db, 'events', previousEventId);
        await setDoc(
          prevEventRef,
          {
            verifiedPaise: increment(-previousAmountPaise),
            ...(isDirectCash ? { totalPaise: increment(-previousAmountPaise) } : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      if (updatedData.eventId !== 'general') {
        const newEventRef = doc(db, 'events', updatedData.eventId);
        await setDoc(
          newEventRef,
          {
            name: updatedData.eventName || updatedData.eventId,
            verifiedPaise: increment(newAmountPaise),
            ...(isDirectCash ? { totalPaise: increment(newAmountPaise) } : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    } else if (diffPaise !== 0 && currentEventId && currentEventId !== 'general') {
      const eventRef = doc(db, 'events', currentEventId);
      await setDoc(
        eventRef,
        {
          name: updatedData.eventName || currentEventId,
          verifiedPaise: increment(diffPaise),
          ...(isDirectCash ? { totalPaise: increment(diffPaise) } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    return true;
  } catch (error) {
    console.error('Error updating cash collection in Firebase:', error);
    throw error;
  }
}

// 2. Record Direct Cash Collection by Admin (Optionally tagged to an event & linked to an offer)
export async function recordCashToFirebase(cashData: {
  receiptNumber: string;
  contributorName?: string;
  contributorPhone: string;
  contributorPlace?: string;
  hasNoPhone?: boolean;
  receivingEntity?: ReceivingEntity;
  receivingEntityName?: string;
  offerType: OfferType;
  quantity: number;
  amountPaise: number;
  collectorName: string;
  eventId?: string;
  eventName?: string;
  offerId?: string;
  notes?: string;
}) {
  try {
    const isNoPhone = Boolean(cashData.hasNoPhone);
    const cleanPhone = isNoPhone
      ? (cashData.contributorPhone && cashData.contributorPhone.length >= 10 ? cashData.contributorPhone : '0000000000')
      : (cashData.contributorPhone || '');

    const cleanDocData: any = {
      receiptNumber: cashData.receiptNumber || '1001',
      erNo: Number(cashData.receiptNumber) || 1001,
      contributorName: cashData.contributorName?.trim() || 'Well Wisher',
      contributorPhone: cleanPhone,
      contributorPlace: cashData.contributorPlace?.trim() || '',
      hasNoPhone: isNoPhone,
      receivingEntity: cashData.receivingEntity || 'unit',
      receivingEntityName: cashData.receivingEntityName?.trim() || '',
      offerType: cashData.offerType || 'cash',
      quantity: Number(cashData.quantity) || 1,
      amountPaise: Number(cashData.amountPaise) || 0,
      collectorName: cashData.collectorName || 'Admin',
      eventId: cashData.eventId || 'general',
      eventName: cashData.eventName || 'General Campaign',
      offerId: cashData.offerId || '',
      notes: cashData.notes?.trim() || '',
      status: 'verified',
      createdAt: serverTimestamp(),
    };

    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const id = `test-cash-${Date.now()}`;
      localDb.cashCollections.unshift({ ...cleanDocData, id, createdAt: new Date().toISOString() });
      const isDirectCash = !cashData.offerId || cashData.offerId.startsWith('mock-');
      if (cashData.offerId) {
        const offIdx = localDb.offers.findIndex((o: any) => o.id === cashData.offerId || o.offerNumber === cashData.offerId);
        if (offIdx !== -1) {
          const o = localDb.offers[offIdx];
          const newPaid = (Number(o.paidPaise) || 0) + cashData.amountPaise;
          localDb.offers[offIdx] = {
            ...o,
            paidPaise: newPaid,
            status: newPaid >= Number(o.totalOfferedPaise || 0) ? 'verified' : 'partial',
          };
        }
      }
      localDb.aggregates.totalVerifiedPaise = (localDb.aggregates.totalVerifiedPaise || 0) + cashData.amountPaise;
      localDb.aggregates.totalCashPaise = (localDb.aggregates.totalCashPaise || 0) + cashData.amountPaise;
      localDb.aggregates.verifiedCount = (localDb.aggregates.verifiedCount || 0) + 1;
      if (isDirectCash) {
        localDb.aggregates.totalOfferedPaise = (localDb.aggregates.totalOfferedPaise || 0) + cashData.amountPaise;
        localDb.aggregates.offerCount = (localDb.aggregates.offerCount || 0) + 1;
      }
      writeLocalTestDb(localDb);
      return id;
    }

    const docRef = await addDoc(collection(db, 'cashCollections'), cleanDocData);

    // If linked to an offer, update paidPaise and status on that offer document
    if (cashData.offerId && !cashData.offerId.startsWith('mock-')) {
      try {
        let offerRef = doc(db, 'offers', cashData.offerId);
        let offerSnap = await getDoc(offerRef);
        if (!offerSnap.exists()) {
          // Fallback if offerId was provided as the readable offerNumber (e.g. OFF-...)
          const qSnap = await getDocs(query(collection(db, 'offers'), where('offerNumber', '==', cashData.offerId), limit(1)));
          if (!qSnap.empty) {
            offerSnap = qSnap.docs[0];
            offerRef = offerSnap.ref;
          }
        }
        if (offerSnap.exists()) {
          const offerData = offerSnap.data();
          const currentPaidPaise = Number(offerData.paidPaise || 0);
          const totalOfferedPaise = Number(offerData.totalOfferedPaise || 0);
          const newPaidPaise = currentPaidPaise + cashData.amountPaise;
          const newStatus = newPaidPaise >= totalOfferedPaise ? 'verified' : 'partial';

          await setDoc(
            offerRef,
            {
              paidPaise: newPaidPaise,
              status: newStatus,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }
      } catch (e) {
        console.warn('Could not update offer payment status:', e);
      }
    }

    // Check if this cash collection is direct without an existing offer
    const isDirectCash = !cashData.offerId || cashData.offerId.startsWith('mock-');

    // 1. Update grand total aggregate verified totals
    const aggRef = doc(db, 'campaignAggregates', 'main');
    await setDoc(
      aggRef,
      {
        totalVerifiedPaise: increment(cashData.amountPaise),
        verifiedCount: increment(1),
        ...(isDirectCash
          ? {
              totalOfferedPaise: increment(cashData.amountPaise),
              offerCount: increment(1),
            }
          : {}),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // 2. Update Event-Specific aggregate document if tagged
    if (cashData.eventId && cashData.eventId !== 'general') {
      const eventRef = doc(db, 'events', cashData.eventId);
      await setDoc(
        eventRef,
        {
          name: cashData.eventName || cashData.eventId,
          totalVerifiedPaise: increment(cashData.amountPaise),
          verifiedCount: increment(1),
          ...(isDirectCash
            ? {
                totalOfferedPaise: increment(cashData.amountPaise),
                offerCount: increment(1),
              }
            : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    return docRef.id;
  } catch (error) {
    console.error('Error recording cash collection to Firebase:', error);
    throw error;
  }
}

/**
 * Generates phone variants to match records stored with different formats
 * (e.g. '9847012345', '+919847012345', '919847012345', '09847012345', '+971...')
 */
export function getPhoneQueryVariants(rawPhone: string): string[] {
  const trimmed = (rawPhone || '').trim();
  if (!trimmed) return [];
  const digits = trimmed.replace(/\D/g, '');
  const variants = new Set<string>();

  if (trimmed) variants.add(trimmed);
  if (digits) variants.add(digits);

  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    variants.add(last10);
    variants.add(`+91${last10}`);
    variants.add(`91${last10}`);
    variants.add(`0${last10}`);
  }

  if (trimmed.startsWith('+')) {
    variants.add(trimmed);
    variants.add(`+${digits}`);
  }

  return Array.from(variants).filter((v) => v.length >= 7).slice(0, 10);
}

// 2b. Lookup Donor Profile & Previous Offers by Mobile Number
export async function getDonorHistoryByPhone(phoneInput: string): Promise<DonorHistory> {
  const cleanPhone = phoneInput.replace(/\D/g, '').slice(-10);
  const result: DonorHistory = {
    phone: cleanPhone,
    contributorName: 'Well Wisher',
    contributorPlace: '',
    totalOfferedPaise: 0,
    totalPaidPaise: 0,
    remainingPaise: 0,
    offers: [],
    recentCashPayments: [],
  };

  const variants = getPhoneQueryVariants(phoneInput);
  if (variants.length === 0) return result;

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    localDb.offers.forEach((data: any) => {
      const pVariants = getPhoneQueryVariants(data.contributorPhone || '');
      if (pVariants.some((v) => variants.includes(v))) {
        if (data.contributorName && result.contributorName === 'Well Wisher') {
          result.contributorName = data.contributorName;
        }
        if (data.contributorPlace && !result.contributorPlace) {
          result.contributorPlace = data.contributorPlace;
        }
        const total = Number(data.totalOfferedPaise) || 0;
        const paid = Number(data.paidPaise) || 0;
        result.totalOfferedPaise += total;
        result.totalPaidPaise += paid;
        result.offers.push({
          id: data.id,
          offerType: data.offerType || 'custom',
          quantity: data.quantity || 1,
          totalOfferedPaise: total,
          paidPaise: paid,
          remainingPaise: Math.max(0, total - paid),
          status: data.status || 'pledged',
          date: data.createdAt ? new Date(data.createdAt).toLocaleDateString('en-IN') : 'Recent',
          eventName: data.eventName,
          eventId: data.eventId,
        });
      }
    });
    localDb.cashCollections.forEach((data: any) => {
      const pVariants = getPhoneQueryVariants(data.contributorPhone || '');
      if (pVariants.some((v) => variants.includes(v))) {
        if (data.contributorName && result.contributorName === 'Well Wisher') {
          result.contributorName = data.contributorName;
        }
        if (data.contributorPlace && !result.contributorPlace) {
          result.contributorPlace = data.contributorPlace;
        }
        result.recentCashPayments.push({
          id: data.id,
          receiptNumber: data.receiptNumber || 'CASH-REC',
          amountPaise: Number(data.amountPaise) || 0,
          date: data.createdAt ? new Date(data.createdAt).toLocaleDateString('en-IN') : 'Recent',
          eventName: data.eventName,
        });
      }
    });
    result.remainingPaise = Math.max(0, result.totalOfferedPaise - result.totalPaidPaise);
    return result;
  }

  // 1. Try Firebase query first
  try {
    const offersQ = query(
      collection(db, 'offers'),
      where('contributorPhone', 'in', variants)
    );
    const offersSnap = await getDocs(offersQ);
    offersSnap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data.contributorName && result.contributorName === 'Well Wisher') {
        result.contributorName = data.contributorName;
      }
      if (data.contributorPlace && !result.contributorPlace) {
        result.contributorPlace = data.contributorPlace;
      }
      const total = Number(data.totalOfferedPaise) || 0;
      const paid = Number(data.paidPaise) || 0;
      result.totalOfferedPaise += total;
      result.totalPaidPaise += paid;
      result.offers.push({
        id: docSnap.id,
        offerType: data.offerType || 'custom',
        quantity: data.quantity || 1,
        totalOfferedPaise: total,
        paidPaise: paid,
        remainingPaise: Math.max(0, total - paid),
        status: data.status || 'pledged',
        date: data.createdAt?.toDate ? data.createdAt.toDate().toLocaleDateString('en-IN') : 'Recent',
        eventName: data.eventName,
        eventId: data.eventId,
      });
    });

    const cashQ = query(
      collection(db, 'cashCollections'),
      where('contributorPhone', 'in', variants)
    );
    const cashSnap = await getDocs(cashQ);
    cashSnap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data.contributorName && result.contributorName === 'Well Wisher') {
        result.contributorName = data.contributorName;
      }
      if (data.contributorPlace && !result.contributorPlace) {
        result.contributorPlace = data.contributorPlace;
      }
      result.recentCashPayments.push({
        id: docSnap.id,
        receiptNumber: data.receiptNumber || 'CASH-REC',
        amountPaise: Number(data.amountPaise) || 0,
        date: data.createdAt?.toDate ? data.createdAt.toDate().toLocaleDateString('en-IN') : 'Recent',
        eventName: data.eventName,
      });
    });
  } catch (err) {
    console.warn('Firebase getDonorHistoryByPhone query fallback:', err);
  }

  // 2. Only use local storage fallback if remote fetch returned 0 records (offline fallback, never accumulate with remote)
  if (typeof window !== 'undefined' && result.offers.length === 0 && result.recentCashPayments.length === 0) {
    try {
      const localOffers = JSON.parse(localStorage.getItem('masjid_user_offers') || '[]');
      localOffers.forEach((lo: any) => {
        const loPhone = (lo.contributorPhone || lo.phone || '').replace(/\D/g, '').slice(-10);
        if (loPhone === cleanPhone && !result.offers.some((o) => o.id === lo.id)) {
          const total = Number(lo.totalOfferedPaise) || 0;
          const paid = Number(lo.paidPaise) || 0;
          result.totalOfferedPaise += total;
          result.totalPaidPaise += paid;
          result.offers.push({
            id: lo.id,
            offerType: lo.offerType || 'custom',
            quantity: lo.quantity || 1,
            totalOfferedPaise: total,
            paidPaise: paid,
            remainingPaise: Math.max(0, total - paid),
            status: lo.status || 'pledged',
            date: lo.date || 'Recent',
            eventName: lo.eventName,
            eventId: lo.eventId,
          });
        }
      });

      const localCash = JSON.parse(localStorage.getItem('masjid_cash_collections') || '[]');
      localCash.forEach((lc: any) => {
        const phoneMatch = lc.contributorPhone && lc.contributorPhone.replace(/\D/g, '').slice(-10) === cleanPhone;
        if (phoneMatch && !result.recentCashPayments.some((p) => p.receiptNumber === lc.receiptNumber)) {
          if (lc.contributorName && result.contributorName === 'Well Wisher') {
            result.contributorName = lc.contributorName;
          }
          result.recentCashPayments.push({
            id: lc.receiptNumber,
            receiptNumber: lc.receiptNumber,
            amountPaise: Number(lc.amountPaise) || 0,
            date: lc.date || 'Recent',
            eventName: lc.eventName,
          });
        }
      });
    } catch (e) {}
  }

  result.remainingPaise = Math.max(0, result.totalOfferedPaise - result.totalPaidPaise);
  return result;
}

// 3. Real-time Listener for Event-Specific Aggregates (Live Screen in Event Mode)
export function subscribeToEventAggregates(
  eventId: string,
  onUpdate: (data: { totalOfferedPaise: number; totalVerifiedPaise: number; offerCount: number; name?: string }) => void
): Unsubscribe {
  if (isLocalTestMode()) {
    return subscribeLocalTestDb((state) => {
      const d = state.events[eventId];
      if (d) {
        onUpdate({
          totalOfferedPaise: d.totalOfferedPaise || 0,
          totalVerifiedPaise: d.totalVerifiedPaise || 0,
          offerCount: d.offerCount || 0,
          name: d.name || eventId,
        });
      } else {
        onUpdate({ totalOfferedPaise: 0, totalVerifiedPaise: 0, offerCount: 0, name: eventId });
      }
    });
  }

  const eventRef = doc(db, 'events', eventId);

  return onSnapshot(
    eventRef,
    (snapshot) => {
      if (snapshot.exists()) {
        const d = snapshot.data();
        onUpdate({
          totalOfferedPaise: d.totalOfferedPaise || 0,
          totalVerifiedPaise: d.totalVerifiedPaise || 0,
          offerCount: d.offerCount || 0,
          name: d.name || eventId,
        });
      } else {
        // Starts fresh from ZERO when event is newly created
        onUpdate({
          totalOfferedPaise: 0,
          totalVerifiedPaise: 0,
          offerCount: 0,
          name: eventId,
        });
      }
    },
    (error) => {
      console.warn('Firestore event subscription fallback:', error.message);
    }
  );
}

// 3. Real-time Listener for Campaign Aggregates (Live Screen & Home)
export function subscribeToCampaignAggregates(
  onUpdate: (data: CampaignAggregatesData) => void
): Unsubscribe {
  if (isLocalTestMode()) {
    return subscribeLocalTestDb((state) => {
      onUpdate({
        targetAmountPaise: state.aggregates.targetAmountPaise,
        totalOfferedPaise: state.aggregates.totalOfferedPaise,
        totalVerifiedPaise: state.aggregates.totalVerifiedPaise,
        offerCount: state.aggregates.offerCount,
        verifiedCount: state.aggregates.verifiedCount,
        centCount: state.aggregates.centCount,
        sqFtCount: state.aggregates.sqFtCount,
        musallaCount: state.aggregates.musallaCount,
      });
    });
  }

  const docRef = doc(db, 'campaignAggregates', 'main');

  return onSnapshot(
    docRef,
    (snapshot) => {
      if (snapshot.exists()) {
        const data = snapshot.data() as CampaignAggregatesData;
        onUpdate(data);
      } else {
        // Fresh initial zero state when document does not exist yet
        onUpdate({
          targetAmountPaise: 1100000000,
          totalOfferedPaise: 0,
          totalVerifiedPaise: 0,
          offerCount: 0,
          verifiedCount: 0,
          centCount: 0,
          sqFtCount: 0,
          musallaCount: 0,
        });
      }
    },
    (error) => {
      console.warn('Firestore subscription fallback mode:', error.message);
    }
  );
}

// 4. Real-time Listener for Recent Feed (Live Screen Ticker)
export function subscribeToLiveFeed(
  onUpdate: (items: any[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'offers'),
    orderBy('createdAt', 'desc'),
    limit(10)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      }));
      onUpdate(items);
    },
    (error) => {
      console.warn('Firestore live feed fallback mode:', error.message);
    }
  );
}

// 5. Fetch User Contribution History by Phone Number
export async function fetchUserContributionsFromFirebase(phone: string) {
  try {
    const variants = getPhoneQueryVariants(phone);
    if (variants.length === 0) {
      return { offers: [], cashList: [] };
    }

    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const offers = localDb.offers.filter((o: any) =>
        getPhoneQueryVariants(o.contributorPhone || '').some((v) => variants.includes(v))
      );
      const cashList = localDb.cashCollections.filter((c: any) =>
        getPhoneQueryVariants(c.contributorPhone || '').some((v) => variants.includes(v))
      );
      return { offers, cashList };
    }

    const offersQuery = query(
      collection(db, 'offers'),
      where('contributorPhone', 'in', variants)
    );
    const offersSnapshot = await getDocs(offersQuery);
    const offers = offersSnapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

    const cashQuery = query(
      collection(db, 'cashCollections'),
      where('contributorPhone', 'in', variants)
    );
    const cashSnapshot = await getDocs(cashQuery);
    const cashList = cashSnapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

    return { offers, cashList };
  } catch (error) {
    console.error('Error fetching user contributions:', error);
    return { offers: [], cashList: [] };
  }
}
