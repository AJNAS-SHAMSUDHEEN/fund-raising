'use client';

import { useState, useEffect, useMemo } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  query,
  orderBy,
  where,
  limit,
  onSnapshot,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { getNextReceiptNumber } from '@/lib/firebase/db';
import { isLocalTestMode, subscribeLocalTestDb, writeLocalTestDb, readLocalTestDb } from '@/lib/firebase/localTestStore';
import {
  getPaymentSettings,
  markUpiPaymentReviewRequired,
  rejectUpiPaymentByAdmin,
  subscribeToUpiPayments,
  verifyUpiPaymentByAdmin,
} from '@/lib/firebase/payments';
import { DEFAULT_PAYMENT_SETTINGS } from '@/lib/payments/paymentLogic';
import { PaymentFailureType, PaymentRecord, PaymentSettingsConfig } from '@/lib/types/payment';
import { useAdminAuth } from '@/lib/state/adminAuth';
import { formatINRFromPaise } from '@/lib/calculations/currency';
import { buildWhatsAppLink } from '@/lib/utils/phone';
import {
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  AlertTriangle,
  Receipt,
  QrCode,
  Copy,
  Check,
  Eye,
  ShieldAlert,
  Building2,
  X,
  MessageCircle,
} from 'lucide-react';

export default function CashVerificationPage() {
  const { adminUser } = useAdminAuth();

  // Top mode: 'upi' | 'cash'
  const [queueMode, setQueueMode] = useState<'upi' | 'cash'>('upi');

  // Cash Verification state (existing)
  const [collections, setCollections] = useState<any[]>([]);
  const [activeTab, setActiveTab] = useState<'pending' | 'verified'>('pending');

  // UPI Verification state
  const [upiPayments, setUpiPayments] = useState<PaymentRecord[]>([]);
  const [upiTab, setUpiTab] = useState<'pending_review' | 'verified_paid' | 'rejected' | 'initiated'>('pending_review');
  const [paymentSettings, setPaymentSettings] = useState<PaymentSettingsConfig>(DEFAULT_PAYMENT_SETTINGS);
  const [copiedUtrId, setCopiedUtrId] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // Modals for UPI verification
  const [screenshotModalUrl, setScreenshotModalUrl] = useState<string | null>(null);
  const [approvingPayment, setApprovingPayment] = useState<PaymentRecord | null>(null);
  const [approveVerifiedRupees, setApproveVerifiedRupees] = useState('');
  const [bankCreditConfirmed, setBankCreditConfirmed] = useState(false);
  const [mismatchAcknowledged, setMismatchAcknowledged] = useState(false);
  const [approveNotes, setApproveNotes] = useState('');
  const [adminUtrOverride, setAdminUtrOverride] = useState('');

  const [reviewingPayment, setReviewingPayment] = useState<PaymentRecord | null>(null);
  const [reviewNotesInput, setReviewNotesInput] = useState('');

  const [rejectingPayment, setRejectingPayment] = useState<PaymentRecord | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [rejectFailureType, setRejectFailureType] = useState<PaymentFailureType>('rejected');

  // Load Merchant Settings
  useEffect(() => {
    getPaymentSettings().then(setPaymentSettings).catch(() => {});
  }, []);

  // Subscribe to Cash Collections
  useEffect(() => {
    if (isLocalTestMode()) {
      return subscribeLocalTestDb((state) => {
        setCollections(state.cashCollections || []);
      });
    }

    try {
      const q = query(collection(db, 'cashCollections'), orderBy('createdAt', 'desc'));
      const unsub = onSnapshot(
        q,
        (snapshot) => {
          const list: any[] = [];
          snapshot.forEach((docSnap) => {
            const d = docSnap.data();
            list.push({
              id: docSnap.id,
              ...d,
              createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : new Date().toISOString(),
            });
          });
          setCollections(list);
        },
        (err) => {
          console.warn('Firestore cash collections subscription fallback:', err.message);
        }
      );
      return () => unsub();
    } catch (e) {
      console.warn('Firestore cash collections query fallback:', e);
    }
  }, []);

  // Subscribe to UPI Payments
  useEffect(() => {
    const unsub = subscribeToUpiPayments((list) => {
      setUpiPayments(list);
    });
    return () => unsub();
  }, []);

  const pendingList = collections.filter((c) => c.status === 'pending_verification');
  const verifiedList = collections.filter((c) => c.status === 'verified');

  const upiPendingReview = useMemo(
    () => upiPayments.filter((p) => p.status === 'pending_verification' || p.status === 'review_required'),
    [upiPayments]
  );
  const upiVerified = useMemo(
    () => upiPayments.filter((p) => p.status === 'verified_paid'),
    [upiPayments]
  );
  const upiRejected = useMemo(
    () => upiPayments.filter((p) => p.status === 'rejected'),
    [upiPayments]
  );
  const upiInitiated = useMemo(
    () => upiPayments.filter((p) => p.status === 'initiated'),
    [upiPayments]
  );

  // Cash Approve Handler (preserved)
  const handleApprove = async (id: string) => {
    const verifierName = adminUser?.name ? `${adminUser.name} (Verified)` : 'Authorized Verifier';

    if (isLocalTestMode()) {
      const localDb = readLocalTestDb();
      const idx = localDb.cashCollections.findIndex((c: any) => c.id === id);
      if (idx !== -1) {
        const cashData = localDb.cashCollections[idx];
        const nextEr = cashData.receiptNumber || (await getNextReceiptNumber());
        localDb.cashCollections[idx] = {
          ...cashData,
          erNo: Number(nextEr),
          receiptNumber: nextEr,
          status: 'verified',
          verifiedByName: verifierName,
          verifiedAt: new Date().toISOString(),
        };
        writeLocalTestDb(localDb);
      }
      return;
    }

    setCollections((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              status: 'verified',
              verifiedByName: verifierName,
              verifiedAt: new Date().toISOString(),
            }
          : c
      )
    );

    try {
      const cashRef = doc(db, 'cashCollections', id);
      const cashSnap = await getDoc(cashRef);
      if (cashSnap.exists()) {
        const cashData = cashSnap.data();
        if (!cashData.erNo || !cashData.receiptNumber || isNaN(Number(cashData.receiptNumber))) {
          const nextEr = await getNextReceiptNumber();
          await updateDoc(cashRef, {
            erNo: Number(nextEr),
            receiptNumber: nextEr,
          });
        }
      }

      await updateDoc(cashRef, {
        status: 'verified',
        verifiedByName: verifierName,
        verifiedAt: serverTimestamp(),
      });

      if (cashSnap.exists()) {
        const cashData = cashSnap.data();
        if (cashData.offerId && !cashData.offerId.startsWith('mock-')) {
          try {
            let offerRef = doc(db, 'offers', cashData.offerId);
            let offerSnap = await getDoc(offerRef);
            if (!offerSnap.exists()) {
              const qSnap = await getDocs(query(collection(db, 'offers'), where('offerNumber', '==', cashData.offerId), limit(1)));
              if (!qSnap.empty) {
                offerSnap = qSnap.docs[0];
                offerRef = offerSnap.ref;
              }
            }
            if (offerSnap.exists()) {
              const offerData = offerSnap.data();
              const currentPaid = Number(offerData.paidPaise || 0);
              const totalOffered = Number(offerData.totalOfferedPaise || 0);
              const newStatus = currentPaid >= totalOffered ? 'verified' : 'partial';

              await setDoc(
                offerRef,
                {
                  status: newStatus,
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              );
            }
          } catch (offerErr) {
            console.warn('Error syncing offer status in verification approval:', offerErr);
          }
        }
      }
    } catch (e) {
      console.warn('Firestore cash approve error:', e);
    }
  };

  // Cash Reject Handler (preserved)
  const handleReject = async (id: string) => {
    const reason = prompt('Please enter the reason for returning/rejecting this cash entry:');
    if (reason) {
      if (isLocalTestMode()) {
        const localDb = readLocalTestDb();
        const idx = localDb.cashCollections.findIndex((c: any) => c.id === id);
        if (idx !== -1) {
          localDb.cashCollections[idx] = {
            ...localDb.cashCollections[idx],
            status: 'rejected',
            rejectionReason: reason,
          };
          writeLocalTestDb(localDb);
        }
        return;
      }

      setCollections((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                status: 'rejected',
                rejectionReason: reason,
              }
            : c
        )
      );

      try {
        await updateDoc(doc(db, 'cashCollections', id), {
          status: 'rejected',
          rejectionReason: reason,
          rejectedAt: serverTimestamp(),
        });
      } catch (e) {
        console.warn('Firestore cash reject error:', e);
      }
    }
  };

  // UPI Handlers
  const openApproveModal = (p: PaymentRecord) => {
    setActionError(null);
    setApprovingPayment(p);
    const defaultPaise = p.actualPaidPaise && p.actualPaidPaise > 0 ? p.actualPaidPaise : p.expectedAmountPaise;
    setApproveVerifiedRupees(String(Math.round(defaultPaise / 100)));
    setBankCreditConfirmed(false);
    setMismatchAcknowledged(false);
    setApproveNotes(p.reviewNotes || '');
    setAdminUtrOverride('');
  };

  const handleConfirmUpiApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approvingPayment) return;
    setActionError(null);

    const parsedRupees = parseFloat(approveVerifiedRupees);
    if (isNaN(parsedRupees) || parsedRupees <= 0) {
      setActionError('Please enter a valid verified bank credit amount.');
      return;
    }
    const verifiedPaise = Math.round(parsedRupees * 100);
    const hasMismatch =
      verifiedPaise !== approvingPayment.expectedAmountPaise ||
      (approvingPayment.actualPaidPaise !== null &&
        approvingPayment.actualPaidPaise !== approvingPayment.expectedAmountPaise);

    try {
      setIsProcessing(true);
      const verified = await verifyUpiPaymentByAdmin({
        paymentId: approvingPayment.id,
        adminName: adminUser?.name || 'Committee Super Admin',
        verifiedAmountPaise: verifiedPaise,
        bankCreditConfirmed,
        allowAmountMismatchOverride: hasMismatch ? mismatchAcknowledged : true,
        adminUtrOverride: adminUtrOverride.trim() || undefined,
        allowInitiatedDirectApproval: approvingPayment.status === 'initiated',
        reviewNotes: approveNotes,
      });

      setApprovingPayment(null);
      setActionSuccess(
        `Verified payment ${verified.paymentReference} (₹${Math.round(
          (verified.verifiedAmountPaise || verified.expectedAmountPaise) / 100
        ).toLocaleString('en-IN')}). Official Receipt ER-${verified.receiptNumber} issued.`
      );
      setTimeout(() => setActionSuccess(null), 5000);
    } catch (err: any) {
      setActionError(err.message || 'Verification failed.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmReviewRequired = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewingPayment) return;
    setActionError(null);
    try {
      setIsProcessing(true);
      await markUpiPaymentReviewRequired(
        reviewingPayment.id,
        adminUser?.name || 'Super Admin',
        reviewNotesInput
      );
      setActionSuccess(`Payment ${reviewingPayment.paymentReference} marked for Further Review.`);
      setReviewingPayment(null);
      setReviewNotesInput('');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err: any) {
      setActionError(err.message || 'Failed to mark for review.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmUpiReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingPayment) return;
    setActionError(null);
    try {
      setIsProcessing(true);
      await rejectUpiPaymentByAdmin({
        paymentId: rejectingPayment.id,
        adminName: adminUser?.name || 'Super Admin',
        reason: rejectReasonInput,
        failureType: rejectFailureType,
      });
      setActionSuccess(
        `Payment ${rejectingPayment.paymentReference} marked as ${rejectFailureType.toUpperCase()}.`
      );
      setRejectingPayment(null);
      setRejectReasonInput('');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err: any) {
      setActionError(err.message || 'Failed to reject payment.');
    } finally {
      setIsProcessing(false);
    }
  };

  const copyUtr = (id: string, utr: string) => {
    navigator.clipboard.writeText(utr).catch(() => {});
    setCopiedUtrId(id);
    setTimeout(() => setCopiedUtrId(null), 2000);
  };

  const currentUpiRows =
    upiTab === 'pending_review'
      ? upiPendingReview
      : upiTab === 'verified_paid'
      ? upiVerified
      : upiTab === 'rejected'
      ? upiRejected
      : upiInitiated;

  const renderUpiActions = (p: PaymentRecord, compactCard: boolean) => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://kuppam-collection.vercel.app';

    if (p.status === 'pending_verification' || p.status === 'review_required') {
      const waUrl = buildWhatsAppLink(
        p.contributorPhone || '',
        `അസ്സലാമു അലൈക്കും ബഹുമാനപ്പെട്ട *${p.contributorName || 'സഹോദരൻ/സഹോദരി'}*,\n\nസലഫി മസ്ജിദ് കുപ്പം ഫണ്ട് റെയ്‌സിംഗിലേക്ക് താങ്കൾ അയച്ച *${formatINRFromPaise(p.actualPaidPaise || p.expectedAmountPaise)}* (Ref: ${p.paymentReference}, UTR: ${p.utrNumber || 'N/A'}) പരിശോധനയിലാണ്. എന്തെങ്കിലും കൂടുതൽ വിവരങ്ങൾ ആവശ്യമുണ്ടെങ്കിൽ ദയവായി അറിയിക്കുമല്ലോ.`
      );
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            alignItems: compactCard ? 'stretch' : 'center',
            width: '100%',
            maxWidth: compactCard ? '100%' : '165px',
          }}
        >
          <button
            type="button"
            onClick={() => openApproveModal(p)}
            className="btn btn-primary"
            style={{
              padding: compactCard ? '10px 14px' : '6px 12px',
              fontSize: compactCard ? '0.86rem' : '0.78rem',
              borderRadius: '8px',
              gap: '5px',
              width: '100%',
            }}
          >
            <CheckCircle2 size={15} />
            <span>Approve Credit</span>
          </button>
          <div style={{ display: 'flex', gap: '6px', width: '100%' }}>
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setReviewingPayment(p);
                setReviewNotesInput(p.reviewNotes || '');
              }}
              style={{
                flex: 1,
                padding: compactCard ? '8px 10px' : '5px 8px',
                borderRadius: '7px',
                border: '1px solid #F59E0B',
                background: '#FFFBEB',
                color: '#B45309',
                fontSize: compactCard ? '0.78rem' : '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Review
            </button>
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setRejectingPayment(p);
                setRejectReasonInput('');
                setRejectFailureType('rejected');
              }}
              style={{
                flex: 1,
                padding: compactCard ? '8px 10px' : '5px 8px',
                borderRadius: '7px',
                border: '1px solid #FECACA',
                background: '#FEF2F2',
                color: '#DC2626',
                fontSize: compactCard ? '0.78rem' : '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Reject
            </button>
            {compactCard && waUrl && (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: '7px',
                  border: '1px solid #86EFAC',
                  background: '#F0FDF4',
                  color: '#15803D',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '4px',
                }}
              >
                <MessageCircle size={13} />
                <span>WhatsApp</span>
              </a>
            )}
          </div>
          {!compactCard && waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                width: '100%',
                padding: '5px 8px',
                borderRadius: '6px',
                border: '1px solid #86EFAC',
                background: '#F0FDF4',
                color: '#15803D',
                fontSize: '0.72rem',
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '4px',
              }}
            >
              <MessageCircle size={12} />
              <span>WhatsApp</span>
            </a>
          )}
        </div>
      );
    }

    if (p.status === 'verified_paid') {
      const waUrl = buildWhatsAppLink(
        p.contributorPhone || '',
        `അസ്സലാമു അലൈക്കും ബഹുമാനപ്പെട്ട *${p.contributorName || 'സഹോദരൻ/സഹോദരി'}*,\n\nസലഫി മസ്ജിദ് കുപ്പം ഫണ്ട് റെയ്‌സിംഗിലേക്ക് താങ്കൾ അയച്ച *${formatINRFromPaise(p.verifiedAmountPaise || p.expectedAmountPaise)}* സ്ഥിരീകരിച്ചിരിക്കുന്നു. جزاك الله خيرا كثيرا 🤲\n\n📄 രസീത് നമ്പർ: ER-${p.receiptNumber}\n🔗 രസീത് ലിങ്ക്: ${origin}/receipt/${p.receiptNumber || p.id}`
      );
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: compactCard ? 'row' : 'column',
            flexWrap: 'wrap',
            gap: '6px',
            alignItems: 'center',
          }}
        >
          <span className="badge badge-success" style={{ fontSize: '0.72rem' }}>
            ER-{p.receiptNumber}
          </span>
          <a
            href={`/receipt/${p.receiptNumber || p.id}`}
            target="_blank"
            className="btn btn-outline"
            style={{ padding: compactCard ? '7px 12px' : '5px 10px', fontSize: '0.76rem', gap: '4px' }}
          >
            <Receipt size={13} />
            <span>Receipt</span>
          </a>
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: compactCard ? '7px 12px' : '4px 10px',
                borderRadius: '7px',
                border: '1px solid #86EFAC',
                background: '#F0FDF4',
                color: '#15803D',
                fontSize: '0.75rem',
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <MessageCircle size={13} />
              <span>WhatsApp</span>
            </a>
          )}
        </div>
      );
    }

    if (p.status === 'rejected') {
      return (
        <span className="badge" style={{ background: '#FEE2E2', color: '#B91C1C', fontSize: '0.72rem' }}>
          {(p.failureType || 'rejected').toUpperCase()}
        </span>
      );
    }

    if (p.status === 'initiated') {
      const waUrl = buildWhatsAppLink(
        p.contributorPhone || '',
        `അസ്സലാമു അലൈക്കും ബഹുമാനപ്പെട്ട *${p.contributorName || 'സഹോദരൻ/സഹോദരി'}*,\n\nസലഫി മസ്ജിദ് കുപ്പം ഫണ്ട് റെയ്‌സിംഗിലേക്ക് താങ്കൾ *${formatINRFromPaise(p.expectedAmountPaise)}* UPI വഴി അടയ്ക്കാൻ ശ്രമിച്ചത് (Ref: ${p.paymentReference}) കാണുന്നു.\n\nപേയ്‌മെന്റ് പൂർത്തിയാക്കിയതാണെങ്കിൽ ദയവായി UTR നമ്പറോ സ്ക്രീൻഷോട്ടോ പങ്കുവെക്കാമോ?`
      );
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            alignItems: compactCard ? 'stretch' : 'center',
            width: '100%',
            maxWidth: compactCard ? '100%' : '165px',
          }}
        >
          {!compactCard && (
            <span className="badge" style={{ background: '#DBEAFE', color: '#1D4ED8', fontSize: '0.68rem' }}>
              Initiated • No User UTR
            </span>
          )}
          <button
            type="button"
            onClick={() => openApproveModal(p)}
            className="btn btn-primary"
            style={{
              padding: compactCard ? '10px 14px' : '6px 12px',
              fontSize: compactCard ? '0.86rem' : '0.78rem',
              borderRadius: '8px',
              gap: '5px',
              width: '100%',
            }}
          >
            <CheckCircle2 size={15} />
            <span>Approve Credit</span>
          </button>
          <div style={{ display: 'flex', gap: '6px', width: '100%' }}>
            {waUrl && (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  flex: 1,
                  padding: compactCard ? '8px 10px' : '5px 6px',
                  borderRadius: '7px',
                  border: '1px solid #86EFAC',
                  background: '#F0FDF4',
                  color: '#15803D',
                  fontSize: compactCard ? '0.78rem' : '0.72rem',
                  fontWeight: 700,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '4px',
                }}
              >
                <MessageCircle size={13} />
                <span>WhatsApp</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setRejectingPayment(p);
                setRejectReasonInput('');
                setRejectFailureType('rejected');
              }}
              style={{
                flex: 1,
                padding: compactCard ? '8px 10px' : '5px 6px',
                borderRadius: '7px',
                border: '1px solid #FECACA',
                background: '#FEF2F2',
                color: '#DC2626',
                fontSize: compactCard ? '0.78rem' : '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Reject
            </button>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <div style={{ maxWidth: '1160px', margin: '0 auto', paddingBottom: '60px' }}>
      {/* Clean Compact Header */}
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        marginBottom: '16px',
      }}>
        <h1 style={{ fontSize: 'clamp(1.35rem, 3vw, 1.7rem)', fontWeight: 900, color: 'var(--brand-900)', margin: 0 }}>
          Payment &amp; Cash Verify
        </h1>

        {/* Mode Switcher: UPI vs Cash */}
        <div style={{
          display: 'flex',
          background: '#FFFFFF',
          borderRadius: '12px',
          padding: '4px',
          border: '1.5px solid var(--border-light)',
          gap: '4px',
          width: 'fit-content',
        }}>
          <button
            type="button"
            onClick={() => setQueueMode('upi')}
            style={{
              padding: '9px 16px',
              borderRadius: '10px',
              fontWeight: 800,
              fontSize: '0.86rem',
              background: queueMode === 'upi' ? 'var(--brand-800)' : 'transparent',
              color: queueMode === 'upi' ? '#FFFFFF' : 'var(--text-muted)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              cursor: 'pointer',
              border: 'none',
            }}
          >
            <QrCode size={15} />
            <span>UPI Verification ({upiPendingReview.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setQueueMode('cash')}
            style={{
              padding: '9px 16px',
              borderRadius: '10px',
              fontWeight: 800,
              fontSize: '0.86rem',
              background: queueMode === 'cash' ? 'var(--brand-800)' : 'transparent',
              color: queueMode === 'cash' ? '#FFFFFF' : 'var(--text-muted)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              cursor: 'pointer',
              border: 'none',
            }}
          >
            <CheckCircle2 size={15} />
            <span>Cash Verification ({pendingList.length})</span>
          </button>
        </div>
      </div>

      {/* Alerts */}
      {actionSuccess && (
        <div style={{ background: '#F0FDF4', border: '1px solid #86EFAC', color: '#15803D', padding: '12px 16px', borderRadius: '12px', marginBottom: '16px', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <CheckCircle2 size={18} />
          <span>{actionSuccess}</span>
        </div>
      )}
      {actionError && !approvingPayment && !reviewingPayment && !rejectingPayment && (
        <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', padding: '12px 16px', borderRadius: '12px', marginBottom: '16px', fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <AlertTriangle size={18} />
          <span>{actionError}</span>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODE 1: UPI PAYMENTS VERIFICATION                            */}
      {/* ============================================================ */}
      {queueMode === 'upi' && (
        <div>
          {/* Compact Bank/UPI Reference Strip */}
          <div style={{
            background: '#FFFFFF',
            border: '1px solid #E2E8F0',
            borderRadius: '12px',
            padding: '10px 14px',
            marginBottom: '12px',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.78rem',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#0F172A', fontWeight: 700, flexWrap: 'wrap' }}>
              <Building2 size={14} color="#0369A1" />
              <code style={{ background: '#F1F5F9', padding: '2px 7px', borderRadius: '6px' }}>{paymentSettings.merchantUpiId || 'Not set'}</code>
            </div>
            <div style={{ color: '#475569' }}>
              A/C <code>{paymentSettings.bankAccountNumber || '-'}</code> • {paymentSettings.bankIfsc || '-'}
            </div>
          </div>

          {/* Sub-Tabs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
            {[
              { id: 'pending_review', label: `Pending (${upiPendingReview.length})` },
              { id: 'verified_paid', label: `Verified (${upiVerified.length})` },
              { id: 'rejected', label: `Rejected (${upiRejected.length})` },
              { id: 'initiated', label: `No UTR (${upiInitiated.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setUpiTab(t.id as any)}
                style={{
                  padding: '7px 12px',
                  borderRadius: '9px',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  border: upiTab === t.id ? '2px solid var(--brand-800)' : '1px solid #CBD5E1',
                  background: upiTab === t.id ? 'var(--brand-50)' : '#FFFFFF',
                  color: upiTab === t.id ? 'var(--brand-900)' : '#475569',
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* UPI Rows */}
          {currentUpiRows.length === 0 ? (
            <div style={{
              background: '#FFFFFF',
              borderRadius: 'var(--radius-xl)',
              border: '1px solid var(--border-light)',
              padding: '44px 16px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              boxShadow: 'var(--shadow-sm)',
            }}>
              <CheckCircle2 size={38} color="var(--status-success)" style={{ margin: '0 auto 8px' }} />
              <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--brand-900)', margin: 0 }}>
                No Records Found
              </h3>
            </div>
          ) : (
            <>
              {/* Mobile Touch-Friendly Card List (No Sideways Scroll Needed) */}
              <div className="verify-mobile-cards">
                {currentUpiRows.map((p) => {
                  const claimed = p.actualPaidPaise || p.expectedAmountPaise;
                  const isMismatch =
                    p.actualPaidPaise !== null &&
                    p.actualPaidPaise !== undefined &&
                    p.actualPaidPaise !== p.expectedAmountPaise;

                  return (
                    <div
                      key={p.id}
                      style={{
                        background: '#FFFFFF',
                        borderRadius: '16px',
                        border: '1px solid #E2E8F0',
                        padding: '14px',
                        boxShadow: '0 1px 4px rgba(15, 23, 42, 0.04)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                      }}
                    >
                      {/* Top: Ref + Date left, Amount right */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                        <div>
                          <div style={{ fontWeight: 900, fontFamily: 'monospace', fontSize: '0.94rem', color: '#0F172A' }}>
                            {p.paymentReference}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#64748B' }}>
                            {p.paymentDate} {p.status === 'initiated' ? '• No UTR' : ''}
                          </div>
                        </div>

                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '1.15rem', fontWeight: 900, color: isMismatch ? '#DC2626' : '#065F46' }}>
                            {formatINRFromPaise(p.verifiedAmountPaise && p.status === 'verified_paid' ? p.verifiedAmountPaise : claimed)}
                          </div>
                          {isMismatch && (
                            <span style={{ fontSize: '0.68rem', color: '#DC2626', fontWeight: 800 }}>
                              Expected {formatINRFromPaise(p.expectedAmountPaise)}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Contributor + UTR + Proof */}
                      <div style={{ background: '#F8FAFC', borderRadius: '10px', padding: '10px 12px', fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ color: '#0F172A' }}>{p.contributorName}</strong>
                          <span style={{ color: '#475569', fontSize: '0.78rem' }}>{p.contributorPhone}</span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' }}>
                          {p.offerId ? (
                            <span style={{ padding: '2px 7px', borderRadius: '6px', background: '#EFF6FF', color: '#1D4ED8', fontSize: '0.7rem', fontWeight: 700 }}>
                              {p.offerNumber || p.offerId}
                            </span>
                          ) : (
                            <span style={{ padding: '2px 7px', borderRadius: '6px', background: '#ECFDF5', color: '#047857', fontSize: '0.7rem', fontWeight: 700 }}>
                              Direct
                            </span>
                          )}

                          {p.utrNumber ? (
                            <button
                              type="button"
                              onClick={() => copyUtr(p.id, p.utrNumber)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                background: '#FFFFFF',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                border: '1px solid #CBD5E1',
                                fontSize: '0.74rem',
                                fontWeight: 800,
                                color: '#0F172A',
                                cursor: 'pointer',
                              }}
                            >
                              <span>UTR: {p.utrNumber}</span>
                              {copiedUtrId === p.id ? <Check size={12} color="#16A34A" /> : <Copy size={12} />}
                            </button>
                          ) : null}
                        </div>

                        {p.screenshotUrl && (
                          <button
                            type="button"
                            onClick={() => setScreenshotModalUrl(p.screenshotUrl)}
                            style={{
                              alignSelf: 'flex-start',
                              marginTop: '2px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '4px 10px',
                              borderRadius: '6px',
                              background: '#FFFFFF',
                              border: '1px solid #CBD5E1',
                              color: '#0F172A',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Eye size={12} />
                            <span>View Screenshot</span>
                          </button>
                        )}
                        {p.reviewNotes && (
                          <div style={{ fontSize: '0.74rem', color: '#B45309' }}>Note: {p.reviewNotes}</div>
                        )}
                        {p.rejectionReason && (
                          <div style={{ fontSize: '0.74rem', color: '#B91C1C' }}>{p.rejectionReason}</div>
                        )}
                      </div>

                      {/* Immediate Touch Action Buttons (Zero Sideways Scroll) */}
                      <div>{renderUpiActions(p, true)}</div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table View */}
              <div className="verify-desktop-table" style={{
                background: '#FFFFFF',
                borderRadius: 'var(--radius-xl)',
                border: '1px solid var(--border-light)',
                overflow: 'hidden',
                boxShadow: 'var(--shadow-sm)',
              }}>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-base)', color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border-light)' }}>
                        <th style={{ padding: '14px 16px' }}>Ref / Attempt</th>
                        <th style={{ padding: '14px 16px' }}>Contributor &amp; Link</th>
                        <th style={{ padding: '14px 16px' }}>UTR / Payer / Proof</th>
                        <th style={{ padding: '14px 16px', textAlign: 'right' }}>Expected vs Claimed</th>
                        <th style={{ padding: '14px 16px', textAlign: 'center' }}>Actions / Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {currentUpiRows.map((p) => {
                        const claimed = p.actualPaidPaise || p.expectedAmountPaise;
                        const isMismatch =
                          p.actualPaidPaise !== null &&
                          p.actualPaidPaise !== undefined &&
                          p.actualPaidPaise !== p.expectedAmountPaise;

                        return (
                          <tr key={p.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                            <td style={{ padding: '14px 16px', verticalAlign: 'top' }}>
                              <div style={{ fontWeight: 800, fontFamily: 'monospace', color: '#0F172A' }}>
                                {p.paymentReference}
                              </div>
                              <div style={{ fontSize: '0.7rem', color: '#64748B', fontFamily: 'monospace' }}>
                                {p.paymentAttemptId}
                              </div>
                              <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '2px' }}>
                                {p.paymentDate}
                              </div>
                            </td>

                            <td style={{ padding: '14px 16px', verticalAlign: 'top' }}>
                              <strong style={{ color: '#0F172A', display: 'block' }}>{p.contributorName}</strong>
                              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                                {p.contributorPhone} {p.contributorPlace ? `• ${p.contributorPlace}` : ''}
                              </div>
                              <div style={{ marginTop: '4px' }}>
                                {p.offerId ? (
                                  <span style={{ padding: '2px 7px', borderRadius: '6px', background: '#EFF6FF', color: '#1D4ED8', fontSize: '0.7rem', fontWeight: 700 }}>
                                    Offer: {p.offerNumber || p.offerId} ({p.paymentType === 'offer_partial' ? 'Partial' : 'Full'})
                                  </span>
                                ) : (
                                  <span style={{ padding: '2px 7px', borderRadius: '6px', background: '#ECFDF5', color: '#047857', fontSize: '0.7rem', fontWeight: 700 }}>
                                    Direct Contribution (No Offer)
                                  </span>
                                )}
                              </div>
                            </td>

                            <td style={{ padding: '14px 16px', verticalAlign: 'top' }}>
                              {p.utrNumber ? (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#F8FAFC', padding: '4px 8px', borderRadius: '6px', border: '1px solid #CBD5E1' }}>
                                  <code style={{ fontWeight: 800, color: '#0F172A' }}>{p.utrNumber}</code>
                                  <button
                                    type="button"
                                    onClick={() => copyUtr(p.id, p.utrNumber)}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#475569', padding: 0 }}
                                    title="Copy UTR"
                                  >
                                    {copiedUtrId === p.id ? <Check size={13} color="#16A34A" /> : <Copy size={13} />}
                                  </button>
                                </div>
                              ) : (
                                <span style={{ color: '#94A3B8', fontSize: '0.78rem' }}>No UTR submitted yet</span>
                              )}
                              {p.payerName && (
                                <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '4px' }}>
                                  Payer: {p.payerName}
                                </div>
                              )}
                              {p.screenshotUrl && (
                                <button
                                  type="button"
                                  onClick={() => setScreenshotModalUrl(p.screenshotUrl)}
                                  style={{
                                    marginTop: '6px',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    background: '#F1F5F9',
                                    border: '1px solid #CBD5E1',
                                    color: '#0F172A',
                                    fontSize: '0.72rem',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <Eye size={12} />
                                  <span>View Screenshot</span>
                                </button>
                              )}
                              {p.reviewNotes && (
                                <div style={{ fontSize: '0.72rem', color: '#B45309', marginTop: '4px' }}>
                                  Note: {p.reviewNotes}
                                </div>
                              )}
                              {p.rejectionReason && (
                                <div style={{ fontSize: '0.72rem', color: '#B91C1C', marginTop: '4px' }}>
                                  {p.failureType ? `[${p.failureType.toUpperCase()}] ` : ''}{p.rejectionReason}
                                </div>
                              )}
                            </td>

                            <td style={{ padding: '14px 16px', textAlign: 'right', verticalAlign: 'top' }}>
                              <div style={{ fontSize: '0.75rem', color: '#64748B' }}>
                                Expected: <strong>{formatINRFromPaise(p.expectedAmountPaise)}</strong>
                              </div>
                              {p.actualPaidPaise !== null && p.actualPaidPaise !== undefined && (
                                <div style={{ fontSize: '1.05rem', fontWeight: 900, color: isMismatch ? '#DC2626' : '#15803D', marginTop: '2px' }}>
                                  Claimed: {formatINRFromPaise(claimed)}
                                </div>
                              )}
                              {isMismatch && (
                                <span style={{ display: 'inline-block', marginTop: '3px', padding: '2px 6px', borderRadius: '6px', background: '#FEF2F2', color: '#DC2626', fontSize: '0.68rem', fontWeight: 800 }}>
                                  ⚠️ Amount Mismatch
                                </span>
                              )}
                              {p.verifiedAmountPaise && p.status === 'verified_paid' && (
                                <div style={{ fontSize: '0.78rem', color: '#15803D', fontWeight: 700, marginTop: '2px' }}>
                                  Verified: {formatINRFromPaise(p.verifiedAmountPaise)}
                                </div>
                              )}
                            </td>

                            <td style={{ padding: '14px 16px', textAlign: 'center', verticalAlign: 'top' }}>
                              {renderUpiActions(p, false)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ============================================================ */}
      {/* MODE 2: EXISTING CASH VERIFICATION QUEUE                     */}
      {/* ============================================================ */}
      {queueMode === 'cash' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
            <div style={{
              display: 'flex',
              background: '#FFFFFF',
              borderRadius: 'var(--radius-md)',
              padding: '4px',
              border: '1px solid var(--border-light)',
            }}>
              <button
                type="button"
                onClick={() => setActiveTab('pending')}
                style={{
                  padding: '8px 16px',
                  borderRadius: 'var(--radius-sm)',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  background: activeTab === 'pending' ? 'var(--brand-800)' : 'transparent',
                  color: activeTab === 'pending' ? '#FFFFFF' : 'var(--text-muted)',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                Pending Verification ({pendingList.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('verified')}
                style={{
                  padding: '8px 16px',
                  borderRadius: 'var(--radius-sm)',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  background: activeTab === 'verified' ? 'var(--brand-800)' : 'transparent',
                  color: activeTab === 'verified' ? '#FFFFFF' : 'var(--text-muted)',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                Verified History ({verifiedList.length})
              </button>
            </div>
          </div>

          <div className="verify-mobile-cards" style={{ marginBottom: '12px' }}>
            {activeTab === 'pending' ? (
              pendingList.length > 0 ? (
                pendingList.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      background: '#FFFFFF',
                      borderRadius: '16px',
                      border: '1px solid #E2E8F0',
                      padding: '14px',
                      boxShadow: '0 1px 4px rgba(15, 23, 42, 0.04)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                      <div>
                        <div style={{ fontWeight: 800, color: 'var(--brand-900)', fontSize: '0.92rem' }}>
                          {item.receiptNumber}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#64748B', textTransform: 'capitalize' }}>
                          {item.quantity} {item.offerType}
                        </div>
                      </div>
                      <div style={{ fontSize: '1.18rem', fontWeight: 900, color: 'var(--brand-900)', fontFamily: 'var(--font-display)' }}>
                        {formatINRFromPaise(item.amountPaise)}
                      </div>
                    </div>

                    <div style={{ background: '#F8FAFC', borderRadius: '10px', padding: '10px 12px', fontSize: '0.82rem' }}>
                      <strong style={{ color: 'var(--brand-900)', display: 'block' }}>{item.contributorName || 'Well Wisher'}</strong>
                      <div style={{ color: '#475569', fontSize: '0.78rem' }}>
                        +91 {item.contributorPhone} • Collector: {item.collectorName}
                      </div>
                      {item.notes && <div style={{ color: '#64748B', fontSize: '0.75rem', marginTop: '3px' }}>&quot;{item.notes}&quot;</div>}
                    </div>

                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => handleApprove(item.id)}
                        className="btn btn-primary"
                        style={{ flex: 2, padding: '10px 12px', fontSize: '0.86rem', borderRadius: '10px', gap: '6px' }}
                      >
                        <CheckCircle2 size={15} />
                        <span>Verify Cash</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReject(item.id)}
                        style={{
                          flex: 1,
                          padding: '10px 12px',
                          borderRadius: '10px',
                          border: '1px solid #FECACA',
                          color: '#DC2626',
                          fontSize: '0.84rem',
                          fontWeight: 700,
                          background: '#FEF2F2',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          cursor: 'pointer',
                        }}
                      >
                        <XCircle size={15} />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ background: '#FFFFFF', borderRadius: '16px', border: '1px solid var(--border-light)', padding: '40px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <CheckCircle2 size={38} color="var(--status-success)" style={{ margin: '0 auto 8px' }} />
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--brand-900)', margin: 0 }}>
                    No Pending Cash
                  </h3>
                </div>
              )
            ) : (
              verifiedList.map((item) => (
                <div
                  key={item.id}
                  style={{
                    background: '#FFFFFF',
                    borderRadius: '16px',
                    border: '1px solid #E2E8F0',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ color: 'var(--brand-900)' }}>{item.receiptNumber}</strong>
                    <strong style={{ color: 'var(--brand-800)', fontSize: '1.08rem' }}>{formatINRFromPaise(item.amountPaise)}</strong>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#475569' }}>
                    <strong>{item.contributorName || 'Well Wisher'}</strong> • +91 {item.contributorPhone}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <span className="badge badge-success" style={{ fontSize: '0.72rem' }}>
                      {item.verifiedByName || 'Verified'}
                    </span>
                    <a
                      href={`/receipt/${item.erNo || item.receiptNumber || item.id}?donor=${encodeURIComponent(item.contributorName || 'Well Wisher')}&phone=${item.contributorPhone || ''}&amount=${item.amountPaise}&type=${item.offerType}&qty=${item.quantity}&er=${item.erNo || item.receiptNumber || ''}&account=${item.receivingEntity || 'unit'}`}
                      target="_blank"
                      className="btn btn-outline"
                      style={{ padding: '7px 12px', fontSize: '0.78rem', gap: '5px' }}
                    >
                      <Receipt size={14} />
                      <span>View Receipt</span>
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="verify-desktop-table" style={{
            background: '#FFFFFF',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--border-light)',
            overflow: 'hidden',
            boxShadow: 'var(--shadow-sm)',
          }}>
            {activeTab === 'pending' ? (
              pendingList.length > 0 ? (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-base)', color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border-light)' }}>
                        <th style={{ padding: '14px 20px' }}>Receipt #</th>
                        <th style={{ padding: '14px 20px' }}>Contributor</th>
                        <th style={{ padding: '14px 20px' }}>Offer Units</th>
                        <th style={{ padding: '14px 20px' }}>Field Collector</th>
                        <th style={{ padding: '14px 20px', textAlign: 'right' }}>Amount</th>
                        <th style={{ padding: '14px 20px', textAlign: 'center' }}>Verification Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingList.map((item) => (
                        <tr key={item.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                          <td style={{ padding: '16px 20px', fontWeight: 700, color: 'var(--brand-900)' }}>
                            {item.receiptNumber}
                          </td>
                          <td style={{ padding: '16px 20px' }}>
                            <strong style={{ color: 'var(--brand-900)', display: 'block' }}>{item.contributorName || 'Well Wisher'}</strong>
                            <small style={{ color: 'var(--text-muted)' }}>+91 {item.contributorPhone}</small>
                          </td>
                          <td style={{ padding: '16px 20px', textTransform: 'capitalize' }}>
                            {item.quantity} {item.offerType}
                          </td>
                          <td style={{ padding: '16px 20px' }}>
                            <div style={{ color: 'var(--brand-900)' }}>{item.collectorName}</div>
                            {item.notes && <small style={{ color: 'var(--text-muted)' }}>&quot;{item.notes}&quot;</small>}
                          </td>
                          <td style={{
                            padding: '16px 20px',
                            textAlign: 'right',
                            fontFamily: 'var(--font-display)',
                            fontSize: '1.15rem',
                            fontWeight: 800,
                            color: 'var(--brand-900)',
                          }}>
                            {formatINRFromPaise(item.amountPaise)}
                          </td>
                          <td style={{ padding: '16px 20px', textAlign: 'center' }}>
                            <div style={{ display: 'flex', justifyContent: 'center', gap: '8px' }}>
                              <button
                                type="button"
                                onClick={() => handleApprove(item.id)}
                                className="btn btn-primary"
                                style={{
                                  padding: '6px 14px',
                                  fontSize: '0.8rem',
                                  borderRadius: 'var(--radius-sm)',
                                  gap: '6px',
                                }}
                              >
                                <CheckCircle2 size={14} />
                                <span>Verify Cash</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleReject(item.id)}
                                style={{
                                  padding: '6px 12px',
                                  borderRadius: 'var(--radius-sm)',
                                  border: '1px solid var(--status-danger)',
                                  color: 'var(--status-danger)',
                                  fontSize: '0.8rem',
                                  fontWeight: 600,
                                  background: '#FFFFFF',
                                }}
                              >
                                <XCircle size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <CheckCircle2 size={42} color="var(--status-success)" style={{ margin: '0 auto 10px' }} />
                  <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--brand-900)', margin: 0 }}>
                    No Pending Cash
                  </h3>
                </div>
              )
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-base)', color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border-light)' }}>
                      <th style={{ padding: '14px 20px' }}>Receipt #</th>
                      <th style={{ padding: '14px 20px' }}>Contributor</th>
                      <th style={{ padding: '14px 20px' }}>Amount</th>
                      <th style={{ padding: '14px 20px' }}>Collector</th>
                      <th style={{ padding: '14px 20px' }}>Verified By</th>
                      <th style={{ padding: '14px 20px', textAlign: 'center' }}>Official Receipt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verifiedList.map((item) => (
                      <tr key={item.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                        <td style={{ padding: '16px 20px', fontWeight: 700, color: 'var(--brand-900)' }}>
                          {item.receiptNumber}
                        </td>
                        <td style={{ padding: '16px 20px' }}>
                          <strong style={{ color: 'var(--brand-900)', display: 'block' }}>{item.contributorName || 'Well Wisher'}</strong>
                          <small style={{ color: 'var(--text-muted)' }}>+91 {item.contributorPhone}</small>
                        </td>
                        <td style={{
                          padding: '16px 20px',
                          fontFamily: 'var(--font-display)',
                          fontSize: '1.1rem',
                          fontWeight: 800,
                          color: 'var(--brand-800)',
                        }}>
                          {formatINRFromPaise(item.amountPaise)}
                        </td>
                        <td style={{ padding: '16px 20px', color: 'var(--text-muted)' }}>
                          {item.collectorName}
                        </td>
                        <td style={{ padding: '16px 20px' }}>
                          <span className="badge badge-success" style={{ fontSize: '0.75rem' }}>
                            {item.verifiedByName || 'Authorized Verifier'}
                          </span>
                        </td>
                        <td style={{ padding: '16px 20px', textAlign: 'center' }}>
                          <a
                            href={`/receipt/${item.erNo || item.receiptNumber || item.id}?donor=${encodeURIComponent(item.contributorName || 'Well Wisher')}&phone=${item.contributorPhone || ''}&amount=${item.amountPaise}&type=${item.offerType}&qty=${item.quantity}&er=${item.erNo || item.receiptNumber || ''}&account=${item.receivingEntity || 'unit'}`}
                            target="_blank"
                            className="btn btn-outline"
                            style={{ padding: '6px 12px', fontSize: '0.8rem', gap: '6px' }}
                          >
                            <Receipt size={14} />
                            <span>View Receipt</span>
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL: APPROVE UPI PAYMENT (SBI BANK CREDIT CHECK)           */}
      {/* ============================================================ */}
      {approvingPayment && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 999, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div style={{ background: '#FFFFFF', borderRadius: '18px', maxWidth: '480px', width: '100%', padding: '24px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', borderBottom: '1px solid #F1F5F9', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800, color: '#0F172A' }}>
                Verify SBI Credit &amp; Approve
              </h3>
              <button type="button" onClick={() => setApprovingPayment(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B' }}>
                <X size={18} />
              </button>
            </div>

            {actionError && (
              <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', padding: '10px 12px', borderRadius: '10px', fontSize: '0.82rem', fontWeight: 600, marginBottom: '12px' }}>
                {actionError}
              </div>
            )}

            <form onSubmit={handleConfirmUpiApprove} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ background: '#F8FAFC', padding: '12px', borderRadius: '10px', border: '1px solid #E2E8F0', fontSize: '0.84rem' }}>
                <div>
                  <strong>Reference ID:</strong>{' '}
                  <code style={{ fontWeight: 800, color: '#1D4ED8', background: '#EFF6FF', padding: '2px 6px', borderRadius: '4px' }}>
                    {approvingPayment.paymentReference}
                  </code>
                  {' '}• <strong>UTR:</strong>{' '}
                  <code>{approvingPayment.utrNumber || 'Not Submitted by User'}</code>
                </div>
                <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '3px', fontFamily: 'monospace' }}>
                  Attempt ID: {approvingPayment.paymentAttemptId}
                </div>
                <div style={{ marginTop: '4px' }}><strong>Contributor:</strong> {approvingPayment.contributorName} ({approvingPayment.contributorPhone})</div>
                <div style={{ marginTop: '4px' }}>
                  <strong>Expected:</strong> {formatINRFromPaise(approvingPayment.expectedAmountPaise)} •{' '}
                  <strong>Claimed:</strong> {formatINRFromPaise(approvingPayment.actualPaidPaise || approvingPayment.expectedAmountPaise)}
                </div>
              </div>

              {approvingPayment.status === 'initiated' && (
                <div style={{ background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '10px', padding: '10px 12px' }}>
                  <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#1E40AF', textTransform: 'uppercase', marginBottom: '4px' }}>
                    UTR from SBI Statement (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Enter 12-digit UTR if visible in SBI (or leave blank to verify by Reference ID)"
                    value={adminUtrOverride}
                    onChange={(e) => setAdminUtrOverride(e.target.value)}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #93C5FD', fontSize: '0.88rem', fontFamily: 'monospace', textTransform: 'uppercase', background: '#FFFFFF' }}
                  />
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 800, color: '#334155', textTransform: 'uppercase', marginBottom: '4px' }}>
                  Actual Credited Amount in SBI (₹) *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={approveVerifiedRupees}
                  onChange={(e) => setApproveVerifiedRupees(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1.5px solid #CBD5E1', fontSize: '1.05rem', fontWeight: 800 }}
                />
              </div>

              {(Math.round((parseFloat(approveVerifiedRupees) || 0) * 100) !== approvingPayment.expectedAmountPaise ||
                (approvingPayment.actualPaidPaise !== null && approvingPayment.actualPaidPaise !== approvingPayment.expectedAmountPaise)) && (
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', background: '#FEF3C7', border: '1px solid #F59E0B', padding: '10px', borderRadius: '10px', fontSize: '0.8rem', color: '#92400E', fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={mismatchAcknowledged}
                    onChange={(e) => setMismatchAcknowledged(e.target.checked)}
                    style={{ marginTop: '3px' }}
                  />
                  <span>
                    Amount Mismatch Review: I confirm the exact bank credit amount above (₹{approveVerifiedRupees || 0}) should be recorded as the official verified amount.
                  </span>
                </label>
              )}

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', background: '#F0FDF4', border: '1px solid #86EFAC', padding: '10px', borderRadius: '10px', fontSize: '0.82rem', color: '#14532D', fontWeight: 700, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={bankCreditConfirmed}
                  onChange={(e) => setBankCreditConfirmed(e.target.checked)}
                  style={{ marginTop: '3px' }}
                />
                <span>
                  {approvingPayment.utrNumber || adminUtrOverride.trim()
                    ? `I confirm UTR ${(approvingPayment.utrNumber || adminUtrOverride.trim()).toUpperCase()} is credited in SBI Merchant Transaction History (not pending/reversed).`
                    : `I confirm payment of ₹${approveVerifiedRupees || 0} for Reference ID ${approvingPayment.paymentReference} is credited in SBI Merchant Transaction History.`}
                </span>
              </label>

              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                  Admin Verification Note (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Optional remark"
                  value={approveNotes}
                  onChange={(e) => setApproveNotes(e.target.value)}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.86rem' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <button type="button" onClick={() => setApprovingPayment(null)} className="btn btn-outline" style={{ flex: 1 }}>
                  Cancel
                </button>
                <button type="submit" disabled={isProcessing} className="btn btn-primary" style={{ flex: 1.4, fontWeight: 800 }}>
                  {isProcessing ? 'Verifying...' : 'Confirm & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL: MARK REVIEW REQUIRED                                  */}
      {/* ============================================================ */}
      {reviewingPayment && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 999, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div style={{ background: '#FFFFFF', borderRadius: '18px', maxWidth: '440px', width: '100%', padding: '24px' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem', fontWeight: 800 }}>Mark for Further Review</h3>
            {actionError && <div style={{ color: '#DC2626', fontSize: '0.82rem', marginBottom: '8px' }}>{actionError}</div>}
            <form onSubmit={handleConfirmReviewRequired} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <textarea
                required
                rows={3}
                placeholder="Explain discrepancy or verification note..."
                value={reviewNotesInput}
                onChange={(e) => setReviewNotesInput(e.target.value)}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.88rem' }}
              />
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" onClick={() => setReviewingPayment(null)} className="btn btn-outline" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" disabled={isProcessing} className="btn btn-gold" style={{ flex: 1 }}>Save Review Status</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL: REJECT / FAILED / REVERSED                            */}
      {/* ============================================================ */}
      {rejectingPayment && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 999, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div style={{ background: '#FFFFFF', borderRadius: '18px', maxWidth: '440px', width: '100%', padding: '24px' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem', fontWeight: 800, color: '#B91C1C' }}>
              Reject / Mark Failed or Reversed
            </h3>
            {actionError && <div style={{ color: '#DC2626', fontSize: '0.82rem', marginBottom: '8px' }}>{actionError}</div>}
            <form onSubmit={handleConfirmUpiReject} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <select
                value={rejectFailureType}
                onChange={(e) => setRejectFailureType(e.target.value as PaymentFailureType)}
                style={{ padding: '9px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.88rem', fontWeight: 700 }}
              >
                <option value="rejected">Rejected (UTR Not Found / Invalid)</option>
                <option value="failed">Bank Transaction Failed</option>
                <option value="reversed">Payment Reversed / Refunded</option>
              </select>
              <textarea
                required
                rows={3}
                placeholder="Reason for rejection or reversal..."
                value={rejectReasonInput}
                onChange={(e) => setRejectReasonInput(e.target.value)}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.88rem' }}
              />
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" onClick={() => setRejectingPayment(null)} className="btn btn-outline" style={{ flex: 1 }}>Cancel</button>
                <button type="submit" disabled={isProcessing} style={{ flex: 1, padding: '10px', borderRadius: '8px', border: 'none', background: '#DC2626', color: '#FFFFFF', fontWeight: 800, cursor: 'pointer' }}>
                  Confirm Reject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: SCREENSHOT LIGHTBOX */}
      {screenshotModalUrl && (
        <div
          onClick={() => setScreenshotModalUrl(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
        >
          <div style={{ position: 'relative', maxWidth: '640px', maxHeight: '85vh' }} onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setScreenshotModalUrl(null)}
              style={{ position: 'absolute', top: '-12px', right: '-12px', width: '32px', height: '32px', borderRadius: '50%', background: '#FFFFFF', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <X size={18} />
            </button>
            <img src={screenshotModalUrl} alt="Payment proof" style={{ maxWidth: '100%', maxHeight: '80vh', borderRadius: '12px' }} />
          </div>
        </div>
      )}

      <style jsx>{`
        .verify-mobile-cards {
          display: none;
        }
        .verify-desktop-table {
          display: block;
        }
        @media (max-width: 767px) {
          .verify-mobile-cards {
            display: flex;
            flex-direction: column;
            gap: 10px;
          }
          .verify-desktop-table {
            display: none;
          }
        }
      `}</style>
    </div>
  );
}
