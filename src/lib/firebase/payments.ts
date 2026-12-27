import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from './client';
import { getNextReceiptNumber, getPhoneQueryVariants } from './db';
import {
  isLocalTestMode,
  readLocalTestDb,
  subscribeLocalTestDb,
  writeLocalTestDb,
} from './localTestStore';
import {
  buildUpiIntentUri,
  DEFAULT_PAYMENT_SETTINGS,
  evaluateAdminApprovalGuard,
  generatePaymentAttemptId,
  generatePaymentReference,
  getNextOfferStatusFromPaid,
  normalizeUtr,
  validatePaymentAmount,
  validateUtrFormat,
} from '@/lib/payments/paymentLogic';
import {
  PaymentFailureType,
  PaymentRecord,
  PaymentSettingsConfig,
  PaymentStatus,
  UtrRegistryEntry,
} from '@/lib/types/payment';

const PAYMENTS_COLLECTION = 'payments';
const UTR_REGISTRY_COLLECTION = 'utrRegistry';
const SETTINGS_DOC = 'paymentConfig';

function toIsoDate(val: any): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val?.toDate) return val.toDate().toISOString();
  return new Date().toISOString();
}

function normalizePhoneTail(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function phonesMatch(a: string, b: string): boolean {
  const va = getPhoneQueryVariants(a);
  const vb = getPhoneQueryVariants(b);
  if (va.some((x) => vb.includes(x))) return true;
  const ta = normalizePhoneTail(a);
  const tb = normalizePhoneTail(b);
  return Boolean(ta && tb && ta === tb);
}

// ==========================================================
// 1. MERCHANT UPI SETTINGS (Read-Only safe in local test)
// ==========================================================
export async function getPaymentSettings(): Promise<PaymentSettingsConfig> {
  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    return { ...DEFAULT_PAYMENT_SETTINGS, ...(localDb.paymentSettings || {}) };
  }

  try {
    const snap = await getDoc(doc(db, 'settings', SETTINGS_DOC));
    if (snap.exists()) {
      return { ...DEFAULT_PAYMENT_SETTINGS, ...(snap.data() as Partial<PaymentSettingsConfig>) };
    }
  } catch (err) {
    console.warn('Payment settings fetch fallback:', err);
  }
  return { ...DEFAULT_PAYMENT_SETTINGS };
}

export async function savePaymentSettings(
  config: Partial<PaymentSettingsConfig>,
  adminName: string
): Promise<void> {
  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    localDb.paymentSettings = {
      ...DEFAULT_PAYMENT_SETTINGS,
      ...localDb.paymentSettings,
      ...config,
      updatedBy: adminName,
      updatedAt: new Date().toISOString(),
    };
    writeLocalTestDb(localDb);
    return;
  }

  await setDoc(
    doc(db, 'settings', SETTINGS_DOC),
    {
      ...config,
      updatedBy: adminName,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

// ==========================================================
// 2. INITIATE UPI PAYMENT ATTEMPT (Before opening UPI app)
// ==========================================================
export interface InitiatePaymentParams {
  expectedAmountPaise: number;
  contributorName: string;
  contributorPhone: string;
  contributorPlace?: string;
  offerId?: string | null;
  offerNumber?: string | null;
  offerTitle?: string | null;
  offerType?: string | null;
  offerTotalPaise?: number | null;
  remainingOfferPaise?: number;
  eventId?: string;
  eventName?: string;
  receivingEntity?: 'unit' | 'district' | 'external';
  notes?: string;
}

export async function initiateUpiPaymentAttempt(
  params: InitiatePaymentParams
): Promise<PaymentRecord> {
  const hasOffer = Boolean(params.offerId);
  const amountValidation = validatePaymentAmount(params.expectedAmountPaise, {
    hasOffer,
    remainingOfferPaise: params.remainingOfferPaise,
  });

  if (!amountValidation.isValid) {
    throw new Error(amountValidation.error || 'Invalid payment amount.');
  }

  const cleanPhone = (params.contributorPhone || '').trim();
  if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 7) {
    throw new Error('ദയവായി സാധുവായ മൊബൈൽ നമ്പർ നൽകുക (Valid mobile number is required).');
  }

  const settings = await getPaymentSettings();
  if (!settings.isUpiEnabled || !settings.merchantUpiId.trim()) {
    throw new Error(
      'UPI പേയ്‌മെന്റ് സജ്ജമാക്കിയിട്ടില്ല. ദയവായി അഡ്മിൻ സെറ്റിംഗ്സിൽ Merchant UPI ID നൽകുക (Merchant UPI is not configured).'
    );
  }
  const paymentAttemptId = generatePaymentAttemptId();
  const paymentReference = generatePaymentReference();
  const expectedAmountPaise = Math.round(params.expectedAmountPaise);

  const upiIntentUri = buildUpiIntentUri({
    upiId: settings.merchantUpiId,
    merchantName: settings.merchantDisplayName,
    amountPaise: expectedAmountPaise,
    paymentReference,
    note: hasOffer
      ? `Offer ${params.offerNumber || params.offerId} Ref ${paymentReference}`
      : `Masjid Direct Contribution ${paymentReference}`,
  });

  const nowIso = new Date().toISOString();
  const todayStr = new Date().toISOString().split('T')[0];

  const basePayload: Omit<PaymentRecord, 'id'> = {
    paymentAttemptId,
    paymentReference,
    status: 'initiated',
    paymentType: amountValidation.paymentType,
    paymentMethod: 'UPI',
    currency: 'INR',
    expectedAmountPaise,
    actualPaidPaise: null,
    verifiedAmountPaise: null,
    amountDifferencePaise: 0,
    offerId: params.offerId || null,
    offerNumber: params.offerNumber || null,
    offerTitle: params.offerTitle || null,
    offerType: params.offerType || (hasOffer ? 'custom' : 'cash'),
    offerTotalPaise: params.offerTotalPaise ?? null,
    contributorName: (params.contributorName || '').trim() || 'Well Wisher',
    contributorPhone: cleanPhone,
    contributorPlace: (params.contributorPlace || '').trim(),
    payerName: '',
    utrNumber: '',
    screenshotUrl: '',
    merchantUpiId: settings.merchantUpiId,
    merchantDisplayName: settings.merchantDisplayName,
    upiIntentUri,
    eventId: params.eventId || 'general',
    eventName: params.eventName || 'General Campaign',
    receivingEntity: params.receivingEntity || 'unit',
    receiptNumber: null,
    erNo: null,
    paymentDate: todayStr,
    submittedAt: null,
    verifiedAt: null,
    verifiedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    failureType: null,
    reviewNotes: null,
    amountMismatchAcknowledged: false,
    notes: (params.notes || '').trim(),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const id = `pay-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const record: PaymentRecord = { id, ...basePayload };
    localDb.payments.unshift(record);
    writeLocalTestDb(localDb);
    return record;
  }

  const docRef = await addDoc(collection(db, PAYMENTS_COLLECTION), {
    ...basePayload,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  return {
    id: docRef.id,
    ...basePayload,
  };
}

// ==========================================================
// 3. SUBMIT UTR / PAYMENT PROOF (Immediate or Later Return)
// ==========================================================
export interface SubmitUtrParams {
  paymentId: string;
  utrNumber: string;
  actualPaidPaise: number;
  payerName?: string;
  screenshotUrl?: string;
  notes?: string;
}

export async function submitUtrProof(params: SubmitUtrParams): Promise<PaymentRecord> {
  const utrCheck = validateUtrFormat(params.utrNumber);
  if (!utrCheck.isValid) {
    throw new Error(utrCheck.error || 'Invalid UTR number.');
  }

  const actualPaidPaise = Math.round(params.actualPaidPaise || 0);
  if (!Number.isFinite(actualPaidPaise) || actualPaidPaise <= 0) {
    throw new Error('ദയവായി നൽകിയ യഥാർത്ഥ തുക (₹) രേഖപ്പെടുത്തുക (Actual amount paid must be > 0).');
  }

  const normalizedUtr = utrCheck.normalized;
  const nowIso = new Date().toISOString();

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const idx = localDb.payments.findIndex((p) => p.id === params.paymentId);
    if (idx === -1) {
      throw new Error('Payment attempt not found.');
    }
    const existing = localDb.payments[idx];

    if (existing.status === 'verified_paid') {
      throw new Error('This payment has already been verified and completed.');
    }
    if (existing.status === 'rejected') {
      throw new Error('Rejected or reversed payment attempts cannot accept UTR submissions. Please start a new payment attempt.');
    }

    const regEntry = localDb.utrRegistry[normalizedUtr];
    if (regEntry && regEntry.paymentId !== existing.id) {
      throw new Error(
        `Duplicate UTR blocked: UTR ${normalizedUtr} is already registered with payment ${regEntry.paymentReference} (${regEntry.status}).`
      );
    }

    const diff = actualPaidPaise - existing.expectedAmountPaise;
    const nextStatus: PaymentStatus = diff !== 0 ? 'review_required' : 'pending_verification';

    const updated: PaymentRecord = {
      ...existing,
      utrNumber: normalizedUtr,
      actualPaidPaise,
      amountDifferencePaise: diff,
      payerName: (params.payerName || '').trim() || existing.payerName || existing.contributorName,
      screenshotUrl: params.screenshotUrl || existing.screenshotUrl || '',
      notes: params.notes !== undefined ? params.notes.trim() : existing.notes,
      status: nextStatus,
      reviewNotes:
        diff !== 0
          ? `Claimed paid amount (₹${Math.round(actualPaidPaise / 100)}) differs from expected amount (₹${Math.round(existing.expectedAmountPaise / 100)}).`
          : existing.reviewNotes,
      submittedAt: nowIso,
      updatedAt: nowIso,
    };

    localDb.payments[idx] = updated;
    localDb.utrRegistry[normalizedUtr] = {
      utrNumber: normalizedUtr,
      paymentId: updated.id,
      paymentReference: updated.paymentReference,
      status: nextStatus,
      amountPaise: actualPaidPaise,
      contributorPhone: updated.contributorPhone,
      updatedAt: nowIso,
    };

    writeLocalTestDb(localDb);
    return updated;
  }

  // Production Firestore atomic transaction
  const paymentRef = doc(db, PAYMENTS_COLLECTION, params.paymentId);
  const utrRef = doc(db, UTR_REGISTRY_COLLECTION, normalizedUtr);

  const resultRecord = await runTransaction(db, async (tx) => {
    const paySnap = await tx.get(paymentRef);
    if (!paySnap.exists()) {
      throw new Error('Payment attempt record not found.');
    }
    const existing = { id: paySnap.id, ...(paySnap.data() as any) } as PaymentRecord;

    if (existing.status === 'verified_paid') {
      throw new Error('This payment has already been verified and completed.');
    }
    if (existing.status === 'rejected') {
      throw new Error('Rejected or reversed payments cannot be resubmitted. Please start a new payment attempt.');
    }

    const utrSnap = await tx.get(utrRef);
    if (utrSnap.exists()) {
      const reg = utrSnap.data() as UtrRegistryEntry;
      if (reg.paymentId !== existing.id) {
        throw new Error(
          `Duplicate UTR blocked: UTR ${normalizedUtr} is already used on payment ${reg.paymentReference}.`
        );
      }
    }

    const diff = actualPaidPaise - existing.expectedAmountPaise;
    const nextStatus: PaymentStatus = diff !== 0 ? 'review_required' : 'pending_verification';
    const resolvedPayerName = (params.payerName || '').trim() || existing.payerName || existing.contributorName;
    const resolvedScreenshot = params.screenshotUrl || existing.screenshotUrl || '';
    const resolvedNotes = params.notes !== undefined ? params.notes.trim() : existing.notes || '';
    const reviewNote =
      diff !== 0
        ? `Claimed paid amount (₹${Math.round(actualPaidPaise / 100)}) differs from expected (₹${Math.round(existing.expectedAmountPaise / 100)}).`
        : existing.reviewNotes || null;

    tx.update(paymentRef, {
      utrNumber: normalizedUtr,
      actualPaidPaise,
      amountDifferencePaise: diff,
      payerName: resolvedPayerName,
      screenshotUrl: resolvedScreenshot,
      notes: resolvedNotes,
      status: nextStatus,
      reviewNotes: reviewNote,
      submittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    tx.set(utrRef, {
      utrNumber: normalizedUtr,
      paymentId: existing.id,
      paymentReference: existing.paymentReference,
      status: nextStatus,
      amountPaise: actualPaidPaise,
      contributorPhone: existing.contributorPhone,
      updatedAt: serverTimestamp(),
    });

    return {
      ...existing,
      utrNumber: normalizedUtr,
      actualPaidPaise,
      amountDifferencePaise: diff,
      payerName: resolvedPayerName,
      screenshotUrl: resolvedScreenshot,
      notes: resolvedNotes,
      status: nextStatus,
      reviewNotes: reviewNote,
      submittedAt: nowIso,
      updatedAt: nowIso,
    } as PaymentRecord;
  });

  return resultRecord;
}

// ==========================================================
// 4. ADMIN VERIFICATION ACTIONS (Atomic Approve / Review / Reject)
// ==========================================================
export interface VerifyPaymentParams {
  paymentId: string;
  adminName: string;
  verifiedAmountPaise?: number;
  bankCreditConfirmed: boolean;
  allowAmountMismatchOverride?: boolean;
  adminUtrOverride?: string;
  allowInitiatedDirectApproval?: boolean;
  reviewNotes?: string;
}

export async function verifyUpiPaymentByAdmin(
  params: VerifyPaymentParams
): Promise<PaymentRecord> {
  const nowIso = new Date().toISOString();

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const idx = localDb.payments.findIndex((p) => p.id === params.paymentId);
    if (idx === -1) throw new Error('Payment record not found.');
    const payment = localDb.payments[idx];

    const candidateUtr = normalizeUtr(
      payment.utrNumber ||
        params.adminUtrOverride ||
        (payment.status === 'initiated' && params.allowInitiatedDirectApproval
          ? `ADMINREF${payment.paymentReference || payment.id}`
          : '')
    );
    const existingUtrEntry = candidateUtr ? localDb.utrRegistry[candidateUtr] || null : null;

    const guard = evaluateAdminApprovalGuard({
      payment,
      verifiedAmountPaise: params.verifiedAmountPaise,
      existingUtrEntry,
      allowAmountMismatchOverride: params.allowAmountMismatchOverride,
      bankCreditConfirmed: params.bankCreditConfirmed,
      adminUtrOverride: params.adminUtrOverride,
      allowInitiatedDirectApproval: params.allowInitiatedDirectApproval,
    });

    if (!guard.allowed) {
      throw new Error(guard.error || 'Verification blocked by validation guard.');
    }

    const finalPaise = guard.finalVerifiedPaise;
    const effectiveUtr = guard.resolvedUtr;

    // If linked to an Offer, prevent exceeding remaining offer balance unless explicitly acknowledged
    let matchedOfferIdx = -1;
    if (payment.offerId) {
      matchedOfferIdx = localDb.offers.findIndex(
        (o) => o.id === payment.offerId || o.offerNumber === payment.offerId
      );
      if (matchedOfferIdx !== -1) {
        const offer = localDb.offers[matchedOfferIdx];
        const remaining = Math.max(0, Number(offer.totalOfferedPaise || 0) - Number(offer.paidPaise || 0));
        if (finalPaise > remaining && !params.allowAmountMismatchOverride) {
          throw new Error(
            `Verified amount ₹${Math.round(finalPaise / 100)} exceeds remaining offer balance ₹${Math.round(remaining / 100)}. Acknowledge mismatch or review first.`
          );
        }
      }
    }

    // Issue official sequential receipt number if missing
    const nextReceiptNum =
      payment.receiptNumber && !isNaN(Number(payment.receiptNumber))
        ? String(payment.receiptNumber)
        : String(Math.max(1001, (localDb.aggregates.lastReceiptNumber || 1000) + 1));

    localDb.aggregates.lastReceiptNumber = Math.max(
      localDb.aggregates.lastReceiptNumber || 1000,
      Number(nextReceiptNum)
    );

    const updatedPayment: PaymentRecord = {
      ...payment,
      status: 'verified_paid',
      utrNumber: effectiveUtr,
      actualPaidPaise: payment.actualPaidPaise ?? finalPaise,
      verifiedAmountPaise: finalPaise,
      amountDifferencePaise: finalPaise - payment.expectedAmountPaise,
      amountMismatchAcknowledged: Boolean(params.allowAmountMismatchOverride),
      reviewNotes: params.reviewNotes ? params.reviewNotes.trim() : payment.reviewNotes || null,
      receiptNumber: nextReceiptNum,
      erNo: Number(nextReceiptNum),
      verifiedBy: params.adminName || 'Super Admin',
      verifiedAt: nowIso,
      updatedAt: nowIso,
    };

    localDb.payments[idx] = updatedPayment;
    localDb.utrRegistry[effectiveUtr] = {
      utrNumber: effectiveUtr,
      paymentId: updatedPayment.id,
      paymentReference: updatedPayment.paymentReference,
      status: 'verified_paid',
      amountPaise: finalPaise,
      contributorPhone: updatedPayment.contributorPhone,
      updatedAt: nowIso,
    };

    // Update linked Offer if applicable
    if (matchedOfferIdx !== -1) {
      const offer = localDb.offers[matchedOfferIdx];
      const newPaid = Number(offer.paidPaise || 0) + finalPaise;
      const totalOffered = Number(offer.totalOfferedPaise || 0);
      localDb.offers[matchedOfferIdx] = {
        ...offer,
        paidPaise: newPaid,
        status: getNextOfferStatusFromPaid(totalOffered, newPaid),
        updatedAt: nowIso,
      };
    }

    // Update Campaign Aggregates
    localDb.aggregates.totalVerifiedPaise = (localDb.aggregates.totalVerifiedPaise || 0) + finalPaise;
    localDb.aggregates.totalOnlinePaise = (localDb.aggregates.totalOnlinePaise || 0) + finalPaise;
    localDb.aggregates.verifiedCount = (localDb.aggregates.verifiedCount || 0) + 1;
    if (!payment.offerId) {
      localDb.aggregates.totalOfferedPaise = (localDb.aggregates.totalOfferedPaise || 0) + finalPaise;
      localDb.aggregates.offerCount = (localDb.aggregates.offerCount || 0) + 1;
    }

    // Update Event Aggregates if tagged
    if (payment.eventId && payment.eventId !== 'general') {
      const ev = localDb.events[payment.eventId] || {
        id: payment.eventId,
        name: payment.eventName || payment.eventId,
        totalOfferedPaise: 0,
        totalVerifiedPaise: 0,
        offerCount: 0,
        verifiedCount: 0,
      };
      ev.totalVerifiedPaise = (ev.totalVerifiedPaise || 0) + finalPaise;
      ev.verifiedCount = (ev.verifiedCount || 0) + 1;
      if (!payment.offerId) {
        ev.totalOfferedPaise = (ev.totalOfferedPaise || 0) + finalPaise;
        ev.offerCount = (ev.offerCount || 0) + 1;
      }
      localDb.events[payment.eventId] = ev;
    }

    writeLocalTestDb(localDb);
    return updatedPayment;
  }

  // Production Firestore Atomic Transaction
  const paymentRef = doc(db, PAYMENTS_COLLECTION, params.paymentId);
  const aggRef = doc(db, 'campaignAggregates', 'main');

  // Resolve offer ref before transaction if offerId exists
  const initialPaySnap = await getDoc(paymentRef);
  if (!initialPaySnap.exists()) throw new Error('Payment record not found.');
  const initialPayData = initialPaySnap.data() as PaymentRecord;
  const utrNormalized = normalizeUtr(
    initialPayData.utrNumber ||
      params.adminUtrOverride ||
      (initialPayData.status === 'initiated' && params.allowInitiatedDirectApproval
        ? `ADMINREF${initialPayData.paymentReference || initialPaySnap.id}`
        : '')
  );
  if (!utrNormalized) throw new Error('Valid UTR number is required before approval.');
  const utrRef = doc(db, UTR_REGISTRY_COLLECTION, utrNormalized);

  let offerRef = initialPayData.offerId ? doc(db, 'offers', initialPayData.offerId) : null;
  if (offerRef && initialPayData.offerId) {
    const checkOffer = await getDoc(offerRef);
    if (!checkOffer.exists()) {
      const qSnap = await getDocs(
        query(collection(db, 'offers'), where('offerNumber', '==', initialPayData.offerId), limit(1))
      );
      if (!qSnap.empty) {
        offerRef = qSnap.docs[0].ref;
      } else {
        offerRef = null;
      }
    }
  }

  const nextReceiptNumber =
    initialPayData.receiptNumber && !isNaN(Number(initialPayData.receiptNumber))
      ? String(initialPayData.receiptNumber)
      : await getNextReceiptNumber();

  const verifiedRecord = await runTransaction(db, async (tx) => {
    const paySnap = await tx.get(paymentRef);
    if (!paySnap.exists()) throw new Error('Payment record not found.');
    const payment = { id: paySnap.id, ...(paySnap.data() as any) } as PaymentRecord;

    const utrSnap = await tx.get(utrRef);
    const existingUtrEntry = utrSnap.exists() ? (utrSnap.data() as UtrRegistryEntry) : null;

    const guard = evaluateAdminApprovalGuard({
      payment,
      verifiedAmountPaise: params.verifiedAmountPaise,
      existingUtrEntry,
      allowAmountMismatchOverride: params.allowAmountMismatchOverride,
      bankCreditConfirmed: params.bankCreditConfirmed,
      adminUtrOverride: params.adminUtrOverride,
      allowInitiatedDirectApproval: params.allowInitiatedDirectApproval,
    });

    if (!guard.allowed) {
      throw new Error(guard.error || 'Verification blocked.');
    }

    const finalPaise = guard.finalVerifiedPaise;
    const effectiveUtr = guard.resolvedUtr;

    let offerSnapData: any = null;
    if (offerRef) {
      const offSnap = await tx.get(offerRef);
      if (offSnap.exists()) {
        offerSnapData = offSnap.data();
        const remaining = Math.max(
          0,
          Number(offerSnapData.totalOfferedPaise || 0) - Number(offerSnapData.paidPaise || 0)
        );
        if (finalPaise > remaining && !params.allowAmountMismatchOverride) {
          throw new Error(
            `Verified amount ₹${Math.round(finalPaise / 100)} exceeds remaining offer balance ₹${Math.round(remaining / 100)}.`
          );
        }
      }
    }

    const resolvedReceivingEntity = payment.receivingEntity === 'external' ? 'external' : 'district';

    tx.update(paymentRef, {
      ...(!payment.paymentAttemptId ? { paymentAttemptId: `LEG-${payment.id}` } : {}),
      ...(!payment.paymentType ? { paymentType: payment.offerId ? 'offer_full' : 'direct' } : {}),
      receivingEntity: resolvedReceivingEntity,
      status: 'verified_paid',
      utrNumber: effectiveUtr,
      actualPaidPaise: payment.actualPaidPaise ?? finalPaise,
      verifiedAmountPaise: finalPaise,
      amountDifferencePaise: finalPaise - payment.expectedAmountPaise,
      amountMismatchAcknowledged: Boolean(params.allowAmountMismatchOverride),
      reviewNotes: params.reviewNotes ? params.reviewNotes.trim() : payment.reviewNotes || null,
      receiptNumber: nextReceiptNumber,
      erNo: Number(nextReceiptNumber),
      verifiedBy: params.adminName || 'Super Admin',
      verifiedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    tx.set(utrRef, {
      utrNumber: effectiveUtr,
      paymentId: payment.id,
      paymentReference: payment.paymentReference,
      status: 'verified_paid',
      amountPaise: finalPaise,
      contributorPhone: payment.contributorPhone,
      updatedAt: serverTimestamp(),
    });

    if (offerRef && offerSnapData) {
      const newPaid = Number(offerSnapData.paidPaise || 0) + finalPaise;
      const totalOffered = Number(offerSnapData.totalOfferedPaise || 0);
      tx.set(
        offerRef,
        {
          paidPaise: newPaid,
          status: getNextOfferStatusFromPaid(totalOffered, newPaid),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    const isDirect = !payment.offerId;
    tx.set(
      aggRef,
      {
        totalVerifiedPaise: increment(finalPaise),
        totalOnlinePaise: increment(finalPaise),
        verifiedCount: increment(1),
        ...(isDirect
          ? {
              totalOfferedPaise: increment(finalPaise),
              offerCount: increment(1),
            }
          : {}),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    if (payment.eventId && payment.eventId !== 'general') {
      const eventRef = doc(db, 'events', payment.eventId);
      tx.set(
        eventRef,
        {
          name: payment.eventName || payment.eventId,
          totalVerifiedPaise: increment(finalPaise),
          verifiedCount: increment(1),
          ...(isDirect
            ? {
                totalOfferedPaise: increment(finalPaise),
                offerCount: increment(1),
              }
            : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    return {
      ...payment,
      receivingEntity: payment.receivingEntity === 'external' ? 'external' : 'district',
      status: 'verified_paid',
      verifiedAmountPaise: finalPaise,
      receiptNumber: nextReceiptNumber,
      erNo: Number(nextReceiptNumber),
      verifiedBy: params.adminName || 'Super Admin',
      verifiedAt: nowIso,
      updatedAt: nowIso,
    } as PaymentRecord;
  });

  return verifiedRecord;
}

export async function markUpiPaymentReviewRequired(
  paymentId: string,
  adminName: string,
  reviewNotes: string
): Promise<void> {
  if (!reviewNotes.trim()) {
    throw new Error('Please enter review notes explaining what needs further verification.');
  }
  const nowIso = new Date().toISOString();

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const idx = localDb.payments.findIndex((p) => p.id === paymentId);
    if (idx === -1) throw new Error('Payment not found.');
    const existing = localDb.payments[idx];
    if (existing.status === 'verified_paid') {
      throw new Error('Verified payments cannot be reverted to review_required.');
    }
    localDb.payments[idx] = {
      ...existing,
      status: 'review_required',
      reviewNotes: reviewNotes.trim(),
      updatedAt: nowIso,
    };
    const utr = normalizeUtr(existing.utrNumber || '');
    if (utr && localDb.utrRegistry[utr]?.paymentId === existing.id) {
      localDb.utrRegistry[utr].status = 'review_required';
      localDb.utrRegistry[utr].updatedAt = nowIso;
    }
    writeLocalTestDb(localDb);
    return;
  }

  const payRef = doc(db, PAYMENTS_COLLECTION, paymentId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(payRef);
    if (!snap.exists()) throw new Error('Payment not found.');
    const p = snap.data() as PaymentRecord;
    if (p.status === 'verified_paid') {
      throw new Error('Verified payments cannot be reverted to review_required.');
    }
    tx.update(payRef, {
      ...(!p.paymentAttemptId ? { paymentAttemptId: `LEG-${paymentId}` } : {}),
      ...(!p.paymentType ? { paymentType: p.offerId ? 'offer_full' : 'direct' } : {}),
      status: 'review_required',
      reviewNotes: `[${adminName}] ${reviewNotes.trim()}`,
      updatedAt: serverTimestamp(),
    });
    const utr = normalizeUtr(p.utrNumber || '');
    if (utr) {
      tx.set(
        doc(db, UTR_REGISTRY_COLLECTION, utr),
        { status: 'review_required', updatedAt: serverTimestamp() },
        { merge: true }
      );
    }
  });
}

export async function rejectUpiPaymentByAdmin(params: {
  paymentId: string;
  adminName: string;
  reason: string;
  failureType?: PaymentFailureType;
}): Promise<void> {
  if (!params.reason.trim()) {
    throw new Error('Please enter a rejection / failure reason.');
  }
  const failureType: PaymentFailureType = params.failureType || 'rejected';
  const nowIso = new Date().toISOString();

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const idx = localDb.payments.findIndex((p) => p.id === params.paymentId);
    if (idx === -1) throw new Error('Payment not found.');
    const existing = localDb.payments[idx];
    if (existing.status === 'verified_paid') {
      throw new Error('Already verified payments cannot be rejected directly.');
    }
    localDb.payments[idx] = {
      ...existing,
      status: 'rejected',
      failureType,
      rejectionReason: params.reason.trim(),
      rejectedBy: params.adminName || 'Super Admin',
      rejectedAt: nowIso,
      updatedAt: nowIso,
    };
    const utr = normalizeUtr(existing.utrNumber || '');
    if (utr && localDb.utrRegistry[utr]?.paymentId === existing.id) {
      localDb.utrRegistry[utr].status = 'rejected';
      localDb.utrRegistry[utr].updatedAt = nowIso;
    }
    writeLocalTestDb(localDb);
    return;
  }

  const payRef = doc(db, PAYMENTS_COLLECTION, params.paymentId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(payRef);
    if (!snap.exists()) throw new Error('Payment not found.');
    const p = snap.data() as PaymentRecord;
    if (p.status === 'verified_paid') {
      throw new Error('Already verified payments cannot be rejected directly.');
    }
    tx.update(payRef, {
      ...(!p.paymentAttemptId ? { paymentAttemptId: `LEG-${params.paymentId}` } : {}),
      ...(!p.paymentType ? { paymentType: p.offerId ? 'offer_full' : 'direct' } : {}),
      status: 'rejected',
      failureType,
      rejectionReason: params.reason.trim(),
      rejectedBy: params.adminName || 'Super Admin',
      rejectedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const utr = normalizeUtr(p.utrNumber || '');
    if (utr) {
      tx.set(
        doc(db, UTR_REGISTRY_COLLECTION, utr),
        { status: 'rejected', updatedAt: serverTimestamp() },
        { merge: true }
      );
    }
  });
}

// ==========================================================
// 5. QUERIES & REAL-TIME SUBSCRIPTIONS
// ==========================================================
export async function fetchUserUpiPayments(phone: string): Promise<PaymentRecord[]> {
  if (!phone || !phone.trim()) return [];

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    return localDb.payments
      .filter((p) => phonesMatch(p.contributorPhone, phone))
      .sort((a, b) => toIsoDate(b.createdAt).localeCompare(toIsoDate(a.createdAt)));
  }

  try {
    const variants = getPhoneQueryVariants(phone);
    if (variants.length === 0) return [];
    const q = query(
      collection(db, PAYMENTS_COLLECTION),
      where('contributorPhone', 'in', variants)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as any) } as PaymentRecord))
      .sort((a, b) => toIsoDate(b.createdAt).localeCompare(toIsoDate(a.createdAt)));
  } catch (err) {
    console.warn('Error fetching user UPI payments:', err);
    return [];
  }
}

export async function fetchPaymentByIdOrRef(idOrRef: string): Promise<PaymentRecord | null> {
  const clean = (idOrRef || '').trim();
  if (!clean) return null;

  if (isLocalTestMode()) {
    const localDb = readLocalTestDb();
    const digits = clean.replace(/\D/g, '');
    const found = localDb.payments.find(
      (p) =>
        p.id === clean ||
        p.paymentAttemptId === clean ||
        p.paymentReference === clean ||
        (p.receiptNumber && (p.receiptNumber === clean || (digits && p.receiptNumber === digits)))
    );
    return found || null;
  }

  try {
    // 1. Direct document ID
    const byId = await getDoc(doc(db, PAYMENTS_COLLECTION, clean));
    if (byId.exists()) {
      return { id: byId.id, ...(byId.data() as any) } as PaymentRecord;
    }
    // 2. By paymentReference
    const qRef = query(
      collection(db, PAYMENTS_COLLECTION),
      where('paymentReference', '==', clean),
      limit(1)
    );
    const snapRef = await getDocs(qRef);
    if (!snapRef.empty) {
      const d = snapRef.docs[0];
      return { id: d.id, ...(d.data() as any) } as PaymentRecord;
    }
    // 3. By receiptNumber
    const digits = clean.replace(/\D/g, '');
    const candidates = digits && digits !== clean ? [clean, digits] : [clean];
    for (const c of candidates) {
      const qRec = query(
        collection(db, PAYMENTS_COLLECTION),
        where('receiptNumber', '==', c),
        limit(1)
      );
      const snapRec = await getDocs(qRec);
      if (!snapRec.empty) {
        const d = snapRec.docs[0];
        return { id: d.id, ...(d.data() as any) } as PaymentRecord;
      }
    }
  } catch (err) {
    console.warn('Error fetching payment by ID/Ref:', err);
  }
  return null;
}

export function subscribeToUpiPayments(
  callback: (payments: PaymentRecord[]) => void
): Unsubscribe {
  if (isLocalTestMode()) {
    return subscribeLocalTestDb((state) => {
      const list = [...state.payments].sort((a, b) =>
        toIsoDate(b.createdAt).localeCompare(toIsoDate(a.createdAt))
      );
      callback(list);
    });
  }

  const q = query(collection(db, PAYMENTS_COLLECTION), orderBy('createdAt', 'desc'));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as PaymentRecord));
      callback(list);
    },
    (err) => {
      console.warn('Payments subscription error:', err);
    }
  );
}
