'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Coins,
  Copy,
  Download,
  FileCheck2,
  Handshake,
  Image as ImageIcon,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useUserSession } from '@/lib/state/userSession';
import { formatINR, formatINRFromPaise } from '@/lib/calculations/currency';
import { fetchUserContributionsFromFirebase } from '@/lib/firebase/db';
import {
  fetchPaymentByIdOrRef,
  fetchUserUpiPayments,
  getPaymentSettings,
  initiateUpiPaymentAttempt,
  submitUtrProof,
} from '@/lib/firebase/payments';
import {
  calculateOfferBalanceBreakdown,
  DEFAULT_PAYMENT_SETTINGS,
  validateUtrFormat,
} from '@/lib/payments/paymentLogic';
import { PaymentRecord, PaymentSettingsConfig } from '@/lib/types/payment';
import CountryCodeSelect from '@/components/common/CountryCodeSelect';
import { buildStoredPhoneNumber, validatePhoneNumber } from '@/lib/utils/phone';

interface OfferSummaryItem {
  id: string;
  offerNumber: string;
  offerType: string;
  quantity: number;
  totalOfferedPaise: number;
  paidPaise: number;
  eventId?: string;
  eventName?: string;
  receivingEntity?: 'unit' | 'district' | 'external';
  status?: string;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const maxWidth = 900;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function PayWorkflowContent() {
  const searchParams = useSearchParams();
  const { session } = useUserSession();

  const offerIdParam = searchParams.get('offerId') || '';
  const attemptIdParam = searchParams.get('attemptId') || '';
  const amountParam = searchParams.get('amount') || '';
  const nameParam = searchParams.get('name') || '';
  const phoneParam = searchParams.get('phone') || '';

  const [settings, setSettings] = useState<PaymentSettingsConfig>(DEFAULT_PAYMENT_SETTINGS);
  const [userOffers, setUserOffers] = useState<OfferSummaryItem[]>([]);
  const [userPayments, setUserPayments] = useState<PaymentRecord[]>([]);
  const [isLoadingContext, setIsLoadingContext] = useState(true);

  // Payment mode: 'offer' | 'direct'
  const [mode, setMode] = useState<'offer' | 'direct'>(offerIdParam ? 'offer' : 'direct');
  const [selectedOfferId, setSelectedOfferId] = useState<string>(offerIdParam);

  // Contributor & Amount inputs
  const [contributorName, setContributorName] = useState(nameParam || session.name || '');
  const [countryCode, setCountryCode] = useState('+91');
  const [phoneInput, setPhoneInput] = useState(phoneParam || session.phone || '');
  const [placeInput, setPlaceInput] = useState('');
  const [amountRupeesInput, setAmountRupeesInput] = useState(amountParam || '');
  const [notesInput, setNotesInput] = useState('');

  // Active Attempt & Steps: 'configure' | 'upi_pay' | 'submitted'
  const [stage, setStage] = useState<'configure' | 'upi_pay' | 'submitted'>('configure');
  const [activeAttempt, setActiveAttempt] = useState<PaymentRecord | null>(null);

  // UTR Proof form
  const [utrInput, setUtrInput] = useState('');
  const [actualPaidRupeesInput, setActualPaidRupeesInput] = useState('');
  const [payerNameInput, setPayerNameInput] = useState('');
  const [screenshotDataUrl, setScreenshotDataUrl] = useState('');
  const [copiedField, setCopiedField] = useState<'upi' | 'ref' | 'acc' | 'ifsc' | null>(null);
  const [showRefPopup, setShowRefPopup] = useState(false);
  const qrWrapperRef = React.useRef<HTMLDivElement | null>(null);

  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Populate session details when loaded
  useEffect(() => {
    if (!contributorName && session.name) setContributorName(session.name);
    if (!phoneInput && session.phone) {
      if (session.phone.startsWith('+')) {
        setPhoneInput(session.phone.replace(/^\+91/, ''));
      } else {
        setPhoneInput(session.phone);
      }
    }
  }, [session, contributorName, phoneInput]);

  // Load Merchant Settings, Existing Offers, and Existing Attempt (if attemptIdParam)
  useEffect(() => {
    let mounted = true;
    async function load() {
      setIsLoadingContext(true);
      try {
        const cfg = await getPaymentSettings();
        if (mounted) setSettings(cfg);

        // Resume attempt if ?attemptId=... is present
        if (attemptIdParam) {
          const existing = await fetchPaymentByIdOrRef(attemptIdParam);
          if (existing && mounted) {
            setActiveAttempt(existing);
            setActualPaidRupeesInput(
              String(
                Math.round(
                  (existing.actualPaidPaise || existing.expectedAmountPaise) / 100
                )
              )
            );
            setUtrInput(existing.utrNumber || '');
            setPayerNameInput(existing.payerName || existing.contributorName || '');
            setScreenshotDataUrl(existing.screenshotUrl || '');
            setMode(existing.offerId ? 'offer' : 'direct');
            if (existing.status === 'pending_verification' || existing.status === 'verified_paid') {
              setStage('submitted');
            } else {
              setStage('upi_pay');
            }
          }
        }

        const lookupPhone = (phoneParam || session.phone || '').trim();
        if (lookupPhone) {
          const [{ offers }, payments] = await Promise.all([
            fetchUserContributionsFromFirebase(lookupPhone),
            fetchUserUpiPayments(lookupPhone),
          ]);

          if (mounted) {
            const mappedOffers: OfferSummaryItem[] = (offers || []).map((o: any) => ({
              id: o.id,
              offerNumber: o.offerNumber || o.id,
              offerType: o.offerType || 'cash',
              quantity: o.quantity || 1,
              totalOfferedPaise: Number(o.totalOfferedPaise) || 0,
              paidPaise: Number(o.paidPaise) || 0,
              eventId: o.eventId || 'general',
              eventName: o.eventName || 'General Campaign',
              receivingEntity: o.receivingEntity || 'unit',
              status: o.status || 'pledged',
            }));
            setUserOffers(mappedOffers);
            setUserPayments(payments || []);

            const unpaid = mappedOffers.filter(
              (o) => o.totalOfferedPaise - o.paidPaise > 0 && o.status !== 'cancelled'
            );

            if (offerIdParam) {
              const found = mappedOffers.find(
                (o) => o.id === offerIdParam || o.offerNumber === offerIdParam
              );
              if (found) {
                setMode('offer');
                setSelectedOfferId(found.id);
                if (!amountParam) {
                  const remRupees = Math.max(
                    1,
                    Math.round((found.totalOfferedPaise - found.paidPaise) / 100)
                  );
                  setAmountRupeesInput(String(remRupees));
                }
              }
            } else if (!amountParam && unpaid.length > 0 && !attemptIdParam) {
              setMode('offer');
              setSelectedOfferId(unpaid[0].id);
            }
          }
        }
      } catch (err) {
        console.warn('Error loading pay context:', err);
      } finally {
        if (mounted) setIsLoadingContext(false);
      }
    }
    load();
    return () => {
      mounted = false;
    };
  }, [attemptIdParam, offerIdParam, amountParam, phoneParam, session.phone]);

  const unpaidOffers = useMemo(
    () =>
      userOffers.filter(
        (o) => o.totalOfferedPaise - o.paidPaise > 0 && o.status !== 'cancelled'
      ),
    [userOffers]
  );

  const selectedOffer = useMemo(
    () =>
      userOffers.find(
        (o) => o.id === selectedOfferId || o.offerNumber === selectedOfferId
      ) || null,
    [userOffers, selectedOfferId]
  );

  const offerPendingPaise = useMemo(() => {
    if (!selectedOffer) return 0;
    return userPayments
      .filter(
        (p) =>
          (p.offerId === selectedOffer.id || p.offerNumber === selectedOffer.offerNumber) &&
          (p.status === 'pending_verification' || p.status === 'review_required')
      )
      .reduce((sum, p) => sum + (p.actualPaidPaise || p.expectedAmountPaise), 0);
  }, [selectedOffer, userPayments]);

  const currentEnteredPaise = Math.round((parseFloat(amountRupeesInput) || 0) * 100);

  const offerBreakdown = useMemo(() => {
    if (!selectedOffer) return null;
    return calculateOfferBalanceBreakdown({
      totalOfferedPaise: selectedOffer.totalOfferedPaise,
      verifiedPaidPaise: selectedOffer.paidPaise,
      pendingPaise: offerPendingPaise,
      currentAttemptPaise: currentEnteredPaise,
    });
  }, [selectedOffer, offerPendingPaise, currentEnteredPaise]);

  // Quick partial chips for Offer mode
  const offerQuickAmounts = useMemo(() => {
    if (!offerBreakdown || offerBreakdown.remainingBalancePaise <= 0) return [];
    const remRupees = Math.round(offerBreakdown.remainingBalancePaise / 100);
    const halfRupees = Math.round(remRupees / 2);
    const candidates = [remRupees, halfRupees, 50000, 25000, 10000, 5000, 2000, 1000];
    const unique = Array.from(new Set(candidates)).filter((r) => r >= 1 && r <= remRupees);
    return unique.slice(0, 5);
  }, [offerBreakdown]);

  // Initiate Payment Attempt (before opening UPI)
  const handleInitiatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const parsedRupees = parseFloat(amountRupeesInput);
    if (isNaN(parsedRupees) || parsedRupees <= 0) {
      setErrorMsg('ദയവായി സാധുവായ തുക നൽകുക (Please enter a valid payment amount in Rupees).');
      return;
    }
    const expectedAmountPaise = Math.round(parsedRupees * 100);

    const phoneValidation = validatePhoneNumber(phoneInput, countryCode);
    if (!phoneValidation.isValid) {
      setErrorMsg(phoneValidation.error || 'Please enter a valid mobile number.');
      return;
    }
    const cleanPhone = buildStoredPhoneNumber(phoneInput, countryCode);

    if (mode === 'offer' && !selectedOffer) {
      setErrorMsg('Please select an Offer to pay towards, or switch to Direct Contribution.');
      return;
    }

    try {
      setIsBusy(true);
      const attempt = await initiateUpiPaymentAttempt({
        expectedAmountPaise,
        contributorName: contributorName.trim() || 'Well Wisher',
        contributorPhone: cleanPhone,
        contributorPlace: placeInput.trim(),
        offerId: mode === 'offer' && selectedOffer ? selectedOffer.id : null,
        offerNumber: mode === 'offer' && selectedOffer ? selectedOffer.offerNumber : null,
        offerTitle:
          mode === 'offer' && selectedOffer
            ? `${selectedOffer.quantity} ${selectedOffer.offerType.toUpperCase()} Offer`
            : null,
        offerType: mode === 'offer' && selectedOffer ? selectedOffer.offerType : 'cash',
        offerTotalPaise: mode === 'offer' && selectedOffer ? selectedOffer.totalOfferedPaise : null,
        remainingOfferPaise:
          mode === 'offer' && offerBreakdown ? offerBreakdown.remainingBalancePaise : undefined,
        eventId: selectedOffer?.eventId || 'general',
        eventName: selectedOffer?.eventName || 'General Campaign',
        receivingEntity: selectedOffer?.receivingEntity || 'unit',
        notes: notesInput.trim(),
      });

      setActiveAttempt(attempt);
      setActualPaidRupeesInput(String(Math.round(attempt.expectedAmountPaise / 100)));
      setPayerNameInput(attempt.contributorName);
      setUtrInput('');
      setScreenshotDataUrl('');
      setStage('upi_pay');
      setShowRefPopup(true);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not initiate payment attempt.');
    } finally {
      setIsBusy(false);
    }
  };

  // Screenshot upload handler
  const handleScreenshotChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setScreenshotDataUrl(dataUrl);
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not load screenshot image.');
    }
  };

  // Submit UTR proof
  const handleSubmitUtr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAttempt) return;
    setErrorMsg(null);

    const utrCheck = validateUtrFormat(utrInput);
    if (!utrCheck.isValid) {
      setErrorMsg(utrCheck.error || 'Invalid UTR number.');
      return;
    }

    const actualRupees = parseFloat(actualPaidRupeesInput);
    if (isNaN(actualRupees) || actualRupees <= 0) {
      setErrorMsg('ദയവായി നൽകിയ യഥാർത്ഥ തുക രേഖപ്പെടുത്തുക (Please enter actual paid amount).');
      return;
    }

    try {
      setIsBusy(true);
      const updated = await submitUtrProof({
        paymentId: activeAttempt.id,
        utrNumber: utrCheck.normalized,
        actualPaidPaise: Math.round(actualRupees * 100),
        payerName: payerNameInput.trim(),
        screenshotUrl: screenshotDataUrl,
      });

      setActiveAttempt(updated);
      setStage('submitted');
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to submit UTR.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopyText = async (field: 'upi' | 'ref' | 'acc' | 'ifsc', text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2500);
    } catch {}
  };

  const handleDownloadQr = () => {
    if (!qrWrapperRef.current || !activeAttempt) return;
    const svg = qrWrapperRef.current.querySelector('svg');
    if (!svg) return;
    try {
      const serializer = new XMLSerializer();
      const svgStr = serializer.serializeToString(svg);
      const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = () => {
        const pad = 28;
        const canvas = document.createElement('canvas');
        canvas.width = img.width + pad * 2;
        canvas.height = img.height + pad * 2;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, pad, pad);
          const pngUrl = canvas.toDataURL('image/png');
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = `Masjid-Fund-QR-${activeAttempt.paymentReference}.png`;
          a.click();
        }
        URL.revokeObjectURL(url);
      };
      img.src = url;
    } catch {}
  };

  const claimedDiffPaise =
    activeAttempt && actualPaidRupeesInput
      ? Math.round((parseFloat(actualPaidRupeesInput) || 0) * 100) - activeAttempt.expectedAmountPaise
      : 0;

  return (
    <div style={{ padding: '14px 0 var(--space-12)', background: 'var(--bg-base)', minHeight: '85vh' }}>
      <div className="container" style={{ maxWidth: '780px' }}>
        {/* Back Link */}
        <div style={{ marginBottom: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <Link
            href={attemptIdParam ? '/history' : '/'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '0.84rem',
              fontWeight: 700,
              color: 'var(--brand-800)',
              textDecoration: 'none',
            }}
          >
            <ArrowLeft size={15} />
            <span>{attemptIdParam ? 'Back to Payment History' : 'Back to Home'}</span>
          </Link>

          <Link
            href="/history"
            style={{
              fontSize: '0.82rem',
              fontWeight: 700,
              color: '#4F46E5',
              textDecoration: 'none',
            }}
          >
            View My Payments &amp; Pending Proofs →
          </Link>
        </div>

        {/* Compact Page Header */}
        <div style={{ textAlign: 'center', marginBottom: stage === 'upi_pay' ? '10px' : '18px' }}>
          {stage !== 'upi_pay' && (
            <h1 style={{ fontSize: 'clamp(1.35rem, 3.2vw, 1.85rem)', fontWeight: 900, color: 'var(--brand-900)', margin: '0 0 2px' }}>
              Salafi Masjid Contribution Payment
            </h1>
          )}
          <div style={{ fontSize: '0.92rem', fontWeight: 800, color: 'var(--brand-800)', letterSpacing: '0.02em' }}>
            Self-Assisted Contribution (സെൽഫ് അസിസ്റ്റഡ് കോൺട്രിബ്യൂഷൻ)
          </div>
        </div>

        {errorMsg && (
          <div
            style={{
              background: '#FEF2F2',
              border: '1.5px solid #FECACA',
              color: '#B91C1C',
              borderRadius: '14px',
              padding: '14px 16px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '10px',
              fontSize: '0.9rem',
              fontWeight: 600,
            }}
          >
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* ============================================================ */}
        {/* STAGE 1: CONFIGURE PAYMENT AMOUNT (OFFER OR DIRECT)          */}
        {/* ============================================================ */}
        {stage === 'configure' && (
          <form
            onSubmit={handleInitiatePayment}
            style={{
              background: '#FFFFFF',
              borderRadius: '24px',
              padding: 'clamp(20px, 4vw, 32px)',
              border: '1px solid var(--border-light)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            {/* Mode Switcher */}
            <div style={{ marginBottom: '22px' }}>
              <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 800, color: 'var(--brand-900)', marginBottom: '8px', textTransform: 'uppercase' }}>
                1. Contribution Mode (പേയ്‌മെന്റ് രീതി)
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setMode('offer');
                    setErrorMsg(null);
                    if (!selectedOfferId && unpaidOffers.length > 0) {
                      setSelectedOfferId(unpaidOffers[0].id);
                    }
                  }}
                  style={{
                    padding: '14px 12px',
                    borderRadius: '14px',
                    border: mode === 'offer' ? '2.5px solid var(--brand-800)' : '1px solid var(--border-medium)',
                    background: mode === 'offer' ? 'var(--brand-50)' : '#FFFFFF',
                    color: mode === 'offer' ? 'var(--brand-900)' : 'var(--text-muted)',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <Handshake size={20} color={mode === 'offer' ? 'var(--brand-800)' : 'currentColor'} />
                  <span>Pay Against Offer</span>
                  <small style={{ fontSize: '0.74rem', fontWeight: 600 }}>
                    Full or Partial ({unpaidOffers.length} active)
                  </small>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode('direct');
                    setErrorMsg(null);
                  }}
                  style={{
                    padding: '14px 12px',
                    borderRadius: '14px',
                    border: mode === 'direct' ? '2.5px solid #059669' : '1px solid var(--border-medium)',
                    background: mode === 'direct' ? '#ECFDF5' : '#FFFFFF',
                    color: mode === 'direct' ? '#064E3B' : 'var(--text-muted)',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <Coins size={20} color={mode === 'direct' ? '#059669' : 'currentColor'} />
                  <span>Direct Contribution</span>
                  <small style={{ fontSize: '0.74rem', fontWeight: 600 }}>
                    No Offer required
                  </small>
                </button>
              </div>
            </div>

            {/* OFFER MODE PANEL */}
            {mode === 'offer' && (
              <div
                style={{
                  background: '#F8FAFC',
                  borderRadius: '16px',
                  padding: '18px',
                  border: '1px solid #E2E8F0',
                  marginBottom: '22px',
                }}
              >
                {isLoadingContext ? (
                  <p style={{ margin: 0, color: '#64748B', fontSize: '0.88rem' }}>Loading your offers...</p>
                ) : unpaidOffers.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '12px 0' }}>
                    <p style={{ margin: '0 0 12px', color: '#475569', fontSize: '0.9rem', fontWeight: 600 }}>
                      No pending offers found under mobile number {phoneInput || 'not set'}.
                    </p>
                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setMode('direct')}
                        className="btn btn-primary"
                        style={{ padding: '9px 18px', fontSize: '0.86rem' }}
                      >
                        Switch to Direct Contribution
                      </button>
                      <Link
                        href="/offer"
                        className="btn btn-outline"
                        style={{ padding: '9px 18px', fontSize: '0.86rem' }}
                      >
                        Create New Offer
                      </Link>
                    </div>
                  </div>
                ) : (
                  <>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
                      Select Active Offer
                    </label>
                    <select
                      value={selectedOffer?.id || ''}
                      onChange={(e) => {
                        setSelectedOfferId(e.target.value);
                        const found = unpaidOffers.find((o) => o.id === e.target.value);
                        if (found) {
                          const rem = Math.max(1, Math.round((found.totalOfferedPaise - found.paidPaise) / 100));
                          setAmountRupeesInput(String(rem));
                        }
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1.5px solid #CBD5E1',
                        fontSize: '0.92rem',
                        fontWeight: 700,
                        background: '#FFFFFF',
                        marginBottom: '14px',
                      }}
                    >
                      {unpaidOffers.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.offerNumber} — {o.quantity} {o.offerType.toUpperCase()} (Remaining: {formatINRFromPaise(o.totalOfferedPaise - o.paidPaise)})
                        </option>
                      ))}
                    </select>

                    {offerBreakdown && (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                          gap: '10px',
                          background: '#FFFFFF',
                          padding: '14px',
                          borderRadius: '12px',
                          border: '1px solid #CBD5E1',
                        }}
                      >
                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#64748B', display: 'block' }}>
                            Original Offer
                          </span>
                          <strong style={{ fontSize: '1.05rem', color: '#0F172A' }}>
                            {formatINRFromPaise(offerBreakdown.totalOfferedPaise)}
                          </strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#64748B', display: 'block' }}>
                            Verified Paid
                          </span>
                          <strong style={{ fontSize: '1.05rem', color: '#16A34A' }}>
                            {formatINRFromPaise(offerBreakdown.verifiedPaidPaise)}
                          </strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#64748B', display: 'block' }}>
                            Current Payment
                          </span>
                          <strong style={{ fontSize: '1.05rem', color: '#2563EB' }}>
                            {formatINRFromPaise(offerBreakdown.currentAttemptPaise)}
                          </strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#64748B', display: 'block' }}>
                            Remaining After
                          </span>
                          <strong style={{ fontSize: '1.05rem', color: offerBreakdown.remainingAfterCurrentPaise > 0 ? '#D97706' : '#16A34A' }}>
                            {formatINRFromPaise(offerBreakdown.remainingAfterCurrentPaise)}
                          </strong>
                        </div>
                      </div>
                    )}

                    {offerPendingPaise > 0 && (
                      <div
                        style={{
                          marginTop: '10px',
                          padding: '8px 12px',
                          borderRadius: '8px',
                          background: '#FEF3C7',
                          color: '#92400E',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                        }}
                      >
                        ℹ️ Note: You currently have {formatINRFromPaise(offerPendingPaise)} awaiting admin verification on this offer.
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* AMOUNT INPUT */}
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '0.86rem', fontWeight: 800, color: 'var(--brand-900)', marginBottom: '6px' }}>
                {mode === 'offer'
                  ? '2. Payment Amount (₹) — Full or Partial Allowed *'
                  : '2. Direct Contribution Amount (₹) *'}
              </label>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'stretch',
                  background: '#FFFFFF',
                  borderRadius: '14px',
                  border: '2px solid var(--brand-700)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '12px 18px',
                    background: 'var(--brand-800)',
                    color: '#FFFFFF',
                    fontSize: '1.4rem',
                    fontWeight: 900,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  ₹
                </div>
                <input
                  type="number"
                  required
                  min={1}
                  max={
                    mode === 'offer' && offerBreakdown
                      ? Math.max(1, Math.round(offerBreakdown.remainingBalancePaise / 100))
                      : undefined
                  }
                  placeholder="Enter amount to pay now"
                  value={amountRupeesInput}
                  onChange={(e) => setAmountRupeesInput(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '12px 16px',
                    fontSize: '1.45rem',
                    fontWeight: 900,
                    border: 'none',
                    outline: 'none',
                    color: '#0F172A',
                  }}
                />
              </div>

              {/* Quick Chips */}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
                {mode === 'offer'
                  ? offerQuickAmounts.map((amt, idx) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setAmountRupeesInput(String(amt))}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          border:
                            amountRupeesInput === String(amt)
                              ? '2px solid var(--brand-800)'
                              : '1px solid #CBD5E1',
                          background:
                            amountRupeesInput === String(amt) ? 'var(--brand-800)' : '#F8FAFC',
                          color: amountRupeesInput === String(amt) ? '#FFFFFF' : '#334155',
                          cursor: 'pointer',
                        }}
                      >
                        {idx === 0 ? `Full (${formatINR(amt)})` : formatINR(amt)}
                      </button>
                    ))
                  : [25000, 10000, 5000, 2000, 1000, 500].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setAmountRupeesInput(String(amt))}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          border:
                            amountRupeesInput === String(amt)
                              ? '2px solid var(--brand-800)'
                              : '1px solid #CBD5E1',
                          background:
                            amountRupeesInput === String(amt) ? 'var(--brand-800)' : '#F8FAFC',
                          color: amountRupeesInput === String(amt) ? '#FFFFFF' : '#334155',
                          cursor: 'pointer',
                        }}
                      >
                        {formatINR(amt)}
                      </button>
                    ))}
              </div>
            </div>

            {/* CONTRIBUTOR DETAILS */}
            <div
              style={{
                background: '#F8FAFC',
                borderRadius: '16px',
                padding: '16px',
                border: '1px solid #E2E8F0',
                marginBottom: '22px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#334155', textTransform: 'uppercase' }}>
                3. Contributor Details (രസീതിനുള്ള വിവരങ്ങൾ)
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                    Full Name
                  </label>
                  <input
                    type="text"
                    placeholder="Contributor Name"
                    value={contributorName}
                    onChange={(e) => setContributorName(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      background: '#FFFFFF',
                      fontSize: '0.92rem',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                    Mobile Number *
                  </label>
                  <div style={{ display: 'flex', width: '100%' }}>
                    <CountryCodeSelect
                      value={countryCode}
                      onChange={setCountryCode}
                      style={{ borderRadius: '10px 0 0 10px', height: '42px' }}
                    />
                    <input
                      type="tel"
                      required
                      maxLength={15}
                      placeholder="10-digit mobile"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: '10px 12px',
                        borderRadius: '0 10px 10px 0',
                        border: '1px solid #CBD5E1',
                        borderLeft: 'none',
                        background: '#FFFFFF',
                        fontSize: '0.92rem',
                        fontWeight: 700,
                      }}
                    />
                  </div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                    Place / Locality
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Kuppam, Taliparamba"
                    value={placeInput}
                    onChange={(e) => setPlaceInput(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      background: '#FFFFFF',
                      fontSize: '0.9rem',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                    Note (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Optional remark"
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      background: '#FFFFFF',
                      fontSize: '0.9rem',
                    }}
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={isBusy || (mode === 'offer' && unpaidOffers.length === 0)}
              className="btn btn-primary"
              style={{
                width: '100%',
                padding: '14px 20px',
                fontSize: '1.02rem',
                fontWeight: 800,
                borderRadius: '14px',
                gap: '8px',
                opacity: isBusy || (mode === 'offer' && unpaidOffers.length === 0) ? 0.6 : 1,
              }}
            >
              <span>{isBusy ? 'Generating Payment Reference...' : 'Proceed to Pay (QR / Bank Transfer)'}</span>
              <ArrowRight size={18} />
            </button>
          </form>
        )}

        {/* ============================================================ */}
        {/* STAGE 2: MERCHANT QR CODE, BANK DETAILS & UTR SUBMISSION     */}
        {/* ============================================================ */}
        {stage === 'upi_pay' && activeAttempt && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {/* Compact Payment Reference Card */}
            <div
              style={{
                background: 'linear-gradient(135deg, #064E3B 0%, #065F46 100%)',
                color: '#FFFFFF',
                borderRadius: '14px',
                padding: '12px 16px',
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
                  <div style={{ fontSize: '1.55rem', fontWeight: 900, fontFamily: 'var(--font-display)', lineHeight: 1.1 }}>
                    {formatINRFromPaise(activeAttempt.expectedAmountPaise)}
                  </div>
                  <span style={{ fontSize: '0.72rem', color: '#A7F3D0', fontWeight: 700, textTransform: 'uppercase' }}>
                    {activeAttempt.offerId ? `Offer (${activeAttempt.offerNumber})` : 'Direct Contribution'}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontSize: '0.72rem', color: '#A7F3D0', fontWeight: 600 }}>Ref:</span>
                  <code
                    style={{
                      background: 'rgba(255,255,255,0.16)',
                      padding: '4px 9px',
                      borderRadius: '7px',
                      fontSize: '0.88rem',
                      fontWeight: 800,
                      color: '#FEF08A',
                    }}
                  >
                    {activeAttempt.paymentReference}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopyText('ref', activeAttempt.paymentReference)}
                    style={{
                      background: 'rgba(255,255,255,0.18)',
                      border: 'none',
                      color: '#FFFFFF',
                      padding: '5px 7px',
                      borderRadius: '7px',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                    title="Copy Payment Reference"
                  >
                    {copiedField === 'ref' ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              </div>
            </div>

            {/* Highlighted Instructions Strip between Card and QR Code */}
            <div
              style={{
                background: 'linear-gradient(135deg, #FFFBEB 0%, #FEF3C7 100%)',
                border: '1.5px solid #F59E0B',
                borderRadius: '14px',
                padding: '10px 14px',
                fontSize: '0.82rem',
                color: '#78350F',
                lineHeight: 1.45,
                fontWeight: 600,
                boxShadow: '0 2px 8px rgba(245, 158, 11, 0.12)',
              }}
            >
              <div style={{ fontWeight: 800, color: '#92400E', marginBottom: '2px', fontSize: '0.84rem' }}>
                📌 പണമയക്കേണ്ട വിധം (Quick Steps):
              </div>
              <div>
                1) താഴെയുള്ള <strong>QR Code സ്കാൻ</strong> ചെയ്യുക (അല്ലെങ്കിൽ <strong>Save QR</strong> ക്ലിക്ക് ചെയ്ത് UPI ആപ്പിൽ Upload ചെയ്യുക) <strong>അല്ലെങ്കിൽ Bank Account / UPI ID</strong> കോപ്പി ചെയ്ത് പണമയക്കുക.
                {' '}2) ശേഷം <strong>12-അക്ക UTR നമ്പർ</strong> താഴെ നൽകി Submit ചെയ്യുക.
              </div>
            </div>

            {/* Merchant QR & Bank Details Card */}
            <div
              style={{
                background: '#FFFFFF',
                borderRadius: '18px',
                padding: 'clamp(14px, 3vw, 22px)',
                border: '1px solid var(--border-light)',
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                  gap: '16px',
                  alignItems: 'center',
                }}
              >
                {/* Left: QR Code + Download for Gallery Scan */}
                <div
                  style={{
                    textAlign: 'center',
                    background: '#F8FAFC',
                    padding: '14px',
                    borderRadius: '14px',
                    border: '1px solid #E2E8F0',
                  }}
                >
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
                    <QrCode size={15} color="#059669" />
                    <span>Scan Merchant QR Code</span>
                  </div>

                  <div
                    ref={qrWrapperRef}
                    style={{
                      background: '#FFFFFF',
                      padding: '10px',
                      borderRadius: '12px',
                      display: 'inline-block',
                      border: '1px solid #CBD5E1',
                    }}
                  >
                    <QRCodeSVG
                      value={activeAttempt.upiIntentUri || `upi://pay?pa=${settings.merchantUpiId}`}
                      size={148}
                      level="M"
                    />
                  </div>

                  <div style={{ marginTop: '8px' }}>
                    <button
                      type="button"
                      onClick={handleDownloadQr}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '6px 12px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        background: '#FFFFFF',
                        color: '#0F172A',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <Download size={13} color="#059669" />
                      <span>Save QR to Scan in UPI App</span>
                    </button>
                  </div>
                </div>

                {/* Right: Manual Bank Account Details & Copyable UPI ID */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div>
                    <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase' }}>
                      Bank Account &amp; UPI Details
                    </span>
                    <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#0F172A', marginTop: '2px' }}>
                      {settings.merchantDisplayName || 'Salafi Masjid Kuppam'}
                    </div>
                  </div>

                  {/* Direct Bank Transfer Card (Account Number + IFSC from Admin Settings) */}
                  {(settings.bankAccountNumber || settings.bankIfsc || settings.bankAccountName) && (
                    <div
                      style={{
                        background: '#F8FAFC',
                        border: '1px solid #CBD5E1',
                        borderRadius: '14px',
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                      }}
                    >
                      {settings.bankAccountName && (
                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>
                            Account Holder Name
                          </span>
                          <span style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0F172A' }}>
                            {settings.bankAccountName}
                          </span>
                        </div>
                      )}

                      {settings.bankAccountNumber && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div style={{ overflow: 'hidden' }}>
                            <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>
                              Account Number
                            </span>
                            <code style={{ fontSize: '0.96rem', fontWeight: 900, color: '#0F172A', letterSpacing: '0.5px' }}>
                              {settings.bankAccountNumber}
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyText('acc', settings.bankAccountNumber)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '6px 10px',
                              borderRadius: '8px',
                              border: '1px solid #CBD5E1',
                              background: copiedField === 'acc' ? '#0F172A' : '#FFFFFF',
                              color: copiedField === 'acc' ? '#FFFFFF' : '#334155',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            {copiedField === 'acc' ? <Check size={13} /> : <Copy size={13} />}
                            <span>{copiedField === 'acc' ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      )}

                      {settings.bankIfsc && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div style={{ overflow: 'hidden' }}>
                            <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>
                              IFSC Code
                            </span>
                            <code style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0F172A' }}>
                              {settings.bankIfsc}
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyText('ifsc', settings.bankIfsc)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '6px 10px',
                              borderRadius: '8px',
                              border: '1px solid #CBD5E1',
                              background: copiedField === 'ifsc' ? '#0F172A' : '#FFFFFF',
                              color: copiedField === 'ifsc' ? '#FFFFFF' : '#334155',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            {copiedField === 'ifsc' ? <Check size={13} /> : <Copy size={13} />}
                            <span>{copiedField === 'ifsc' ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      )}

                      {settings.bankBranch && (
                        <div style={{ fontSize: '0.78rem', color: '#475569', display: 'flex', alignItems: 'center', gap: '5px' }}>
                          <Building2 size={13} />
                          <span>Branch: <strong>{settings.bankBranch}</strong></span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* UPI ID Box with Copy */}
                  {settings.merchantUpiId && (
                    <div
                      style={{
                        background: '#F0FDF4',
                        border: '1px solid #BBF7D0',
                        borderRadius: '12px',
                        padding: '10px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                      }}
                    >
                      <div style={{ overflow: 'hidden' }}>
                        <span style={{ fontSize: '0.7rem', color: '#166534', display: 'block', fontWeight: 700 }}>
                          Merchant UPI ID
                        </span>
                        <code style={{ fontSize: '0.88rem', fontWeight: 800, color: '#14532D', wordBreak: 'break-all' }}>
                          {settings.merchantUpiId}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyText('upi', settings.merchantUpiId)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '7px 12px',
                          borderRadius: '8px',
                          border: '1px solid #86EFAC',
                          background: copiedField === 'upi' ? '#16A34A' : '#FFFFFF',
                          color: copiedField === 'upi' ? '#FFFFFF' : '#15803D',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {copiedField === 'upi' ? <Check size={14} /> : <Copy size={14} />}
                        <span>{copiedField === 'upi' ? 'Copied' : 'Copy UPI ID'}</span>
                      </button>
                    </div>
                  )}

                </div>
              </div>
            </div>

            {/* UTR SUBMISSION FORM */}
            <form
              onSubmit={handleSubmitUtr}
              style={{
                background: '#FFFFFF',
                borderRadius: '22px',
                padding: 'clamp(18px, 3.5vw, 28px)',
                border: '1.5px solid #BBF7D0',
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              <div style={{ marginBottom: '16px' }}>
                <h2 style={{ fontSize: '1.18rem', fontWeight: 800, color: 'var(--brand-900)', margin: '0 0 4px' }}>
                  Submit Payment Proof / UTR (പേയ്‌മെന്റ് സ്ഥിരീകരണം)
                </h2>
                <p style={{ fontSize: '0.84rem', color: '#64748B', margin: 0 }}>
                  {settings.instructionsMalayalam}
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                    12-Digit UTR / Transaction Reference *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. 432198765432"
                    value={utrInput}
                    onChange={(e) => setUtrInput(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '11px 12px',
                      borderRadius: '10px',
                      border: '1.5px solid #CBD5E1',
                      fontSize: '0.96rem',
                      fontWeight: 700,
                      fontFamily: 'monospace',
                      textTransform: 'uppercase',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 800, color: '#334155', marginBottom: '5px' }}>
                    Actual Amount Paid (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={actualPaidRupeesInput}
                    onChange={(e) => setActualPaidRupeesInput(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '11px 12px',
                      borderRadius: '10px',
                      border: '1.5px solid #CBD5E1',
                      fontSize: '0.96rem',
                      fontWeight: 800,
                    }}
                  />
                </div>
              </div>

              {claimedDiffPaise !== 0 && (
                <div
                  style={{
                    background: '#FEF3C7',
                    border: '1px solid #F59E0B',
                    color: '#92400E',
                    borderRadius: '10px',
                    padding: '10px 12px',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    marginBottom: '14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <ShieldAlert size={16} />
                  <span>
                    Actual paid amount differs from expected ({formatINRFromPaise(activeAttempt.expectedAmountPaise)}). This submission will be flagged for <strong>Admin Review Required</strong>.
                  </span>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '14px', marginBottom: '18px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: '5px' }}>
                    Payer Name in UPI App (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="If paid from another person's account"
                    value={payerNameInput}
                    onChange={(e) => setPayerNameInput(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      fontSize: '0.9rem',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#475569', marginBottom: '5px' }}>
                    Payment Screenshot (Optional)
                  </label>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px dashed #94A3B8',
                      background: '#F8FAFC',
                      cursor: 'pointer',
                      fontSize: '0.84rem',
                      fontWeight: 600,
                      color: '#334155',
                    }}
                  >
                    <Upload size={16} />
                    <span>{screenshotDataUrl ? 'Screenshot Attached (Change)' : 'Upload Screenshot Image'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleScreenshotChange}
                      style={{ display: 'none' }}
                    />
                  </label>
                </div>
              </div>

              {screenshotDataUrl && (
                <div style={{ marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <img
                    src={screenshotDataUrl}
                    alt="Payment proof preview"
                    style={{ width: '72px', height: '72px', objectFit: 'cover', borderRadius: '10px', border: '1px solid #CBD5E1' }}
                  />
                  <button
                    type="button"
                    onClick={() => setScreenshotDataUrl('')}
                    style={{
                      fontSize: '0.78rem',
                      color: '#DC2626',
                      fontWeight: 700,
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    Remove Screenshot
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  disabled={isBusy}
                  className="btn btn-primary"
                  style={{ flex: 2, minWidth: '220px', padding: '13px 20px', fontWeight: 800, borderRadius: '12px', gap: '8px' }}
                >
                  <FileCheck2 size={18} />
                  <span>{isBusy ? 'Submitting UTR...' : 'Submit UTR for Verification'}</span>
                </button>

                <Link
                  href="/history"
                  className="btn btn-outline"
                  style={{ flex: 1, minWidth: '170px', padding: '13px 16px', fontWeight: 700, borderRadius: '12px' }}
                >
                  Submit UTR Later
                </Link>
              </div>
            </form>
          </div>
        )}

        {/* ============================================================ */}
        {/* STAGE 3: PENDING VERIFICATION CONFIRMATION                   */}
        {/* ============================================================ */}
        {stage === 'submitted' && activeAttempt && (
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: '24px',
              padding: 'clamp(24px, 4vw, 40px)',
              border: `2px solid ${activeAttempt.status === 'verified_paid' ? '#86EFAC' : '#FDE68A'}`,
              boxShadow: 'var(--shadow-md)',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '50%',
                background: activeAttempt.status === 'verified_paid' ? '#DCFCE7' : '#FEF3C7',
                color: activeAttempt.status === 'verified_paid' ? '#15803D' : '#D97706',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 14px',
              }}
            >
              {activeAttempt.status === 'verified_paid' ? <CheckCircle2 size={34} /> : <Clock size={34} />}
            </div>

            <span
              className="badge"
              style={{
                background: activeAttempt.status === 'verified_paid' ? '#DCFCE7' : '#FEF3C7',
                color: activeAttempt.status === 'verified_paid' ? '#15803D' : '#92400E',
                marginBottom: '8px',
              }}
            >
              STATUS: {activeAttempt.status.replace('_', ' ').toUpperCase()}
            </span>

            <h2 style={{ fontSize: '1.55rem', fontWeight: 900, color: 'var(--brand-900)', margin: '6px 0' }}>
              {activeAttempt.status === 'verified_paid'
                ? 'പേയ്‌മെന്റ് വിജയകരമായി സ്ഥിരീകരിച്ചു!'
                : 'UTR രേഖപ്പെടുത്തി — അഡ്മിൻ പരിശോധനയിലാണ്'}
            </h2>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.92rem', maxWidth: '520px', margin: '0 auto 22px' }}>
              {activeAttempt.status === 'verified_paid'
                ? 'Your payment has been verified in the SBI Merchant statement and your official receipt is ready.'
                : 'Your UTR proof is saved. Once the committee confirms credit in the SBI Merchant Transaction History, your official receipt will appear in Payments & History.'}
            </p>

            <div
              style={{
                background: '#F8FAFC',
                borderRadius: '16px',
                padding: '18px',
                border: '1px solid #E2E8F0',
                textAlign: 'left',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                marginBottom: '24px',
                fontSize: '0.9rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748B' }}>Payment Reference:</span>
                <strong style={{ fontFamily: 'monospace' }}>{activeAttempt.paymentReference}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748B' }}>UTR Number:</span>
                <strong style={{ fontFamily: 'monospace', color: '#0F172A' }}>{activeAttempt.utrNumber}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748B' }}>Expected Amount:</span>
                <strong>{formatINRFromPaise(activeAttempt.expectedAmountPaise)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748B' }}>Claimed Paid Amount:</span>
                <strong style={{ color: '#15803D' }}>
                  {formatINRFromPaise(activeAttempt.actualPaidPaise || activeAttempt.expectedAmountPaise)}
                </strong>
              </div>
              {activeAttempt.offerNumber && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64748B' }}>Linked Offer:</span>
                  <strong>{activeAttempt.offerNumber}</strong>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap' }}>
              {activeAttempt.status === 'verified_paid' && activeAttempt.receiptNumber && (
                <Link
                  href={`/receipt/${activeAttempt.receiptNumber}`}
                  className="btn btn-primary"
                  style={{ padding: '12px 22px', fontWeight: 700 }}
                >
                  View Official Receipt
                </Link>
              )}
              <Link href="/history" className="btn btn-primary" style={{ padding: '12px 22px', fontWeight: 700 }}>
                Go to Payments &amp; History
              </Link>
              <Link href="/" className="btn btn-outline" style={{ padding: '12px 20px', fontWeight: 700 }}>
                Back to Home
              </Link>
            </div>
          </div>
        )}
      </div>

      {/* ============================================================ */}
      {/* REFERENCE CODE NOTES REMINDER POPUP MODAL                    */}
      {/* ============================================================ */}
      {showRefPopup && activeAttempt && stage === 'upi_pay' && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 9999,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '420px',
              background: '#FFFFFF',
              borderRadius: '22px',
              padding: '24px 20px',
              border: '2px solid #F59E0B',
              boxShadow: '0 24px 48px rgba(15, 23, 42, 0.28)',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '50%',
                background: '#FEF3C7',
                color: '#D97706',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 12px',
              }}
            >
              <Copy size={22} />
            </div>

            <h3 style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0F172A', margin: '0 0 8px' }}>
              പ്രധാന നിർദ്ദേശം (Payment Note)
            </h3>

            <p style={{ fontSize: '0.88rem', color: '#334155', lineHeight: 1.55, margin: '0 0 14px' }}>
              GPay / PhonePe / Bank ആപ്പിൽ പണമയക്കുമ്പോൾ <strong>&quot;Add a note&quot;</strong> അല്ലെങ്കിൽ <strong>&quot;Remarks&quot;</strong> എന്ന ഭാഗത്ത് ഈ കോഡ് നിർബന്ധമായും പേസ്റ്റ് ചെയ്യുക:
            </p>

            <div
              style={{
                background: '#ECFDF5',
                border: '1.5px dashed #10B981',
                borderRadius: '12px',
                padding: '12px 16px',
                marginBottom: '16px',
              }}
            >
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#047857', marginBottom: '4px', textTransform: 'uppercase' }}>
                Unique Payment Reference Code
              </div>
              <code style={{ fontSize: '1.35rem', fontWeight: 900, color: '#064E3B', letterSpacing: '1px' }}>
                {activeAttempt.paymentReference}
              </code>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                onClick={async () => {
                  await handleCopyText('ref', activeAttempt.paymentReference);
                  setShowRefPopup(false);
                }}
                className="btn btn-primary"
                style={{
                  width: '100%',
                  padding: '13px 16px',
                  borderRadius: '12px',
                  fontSize: '0.94rem',
                  fontWeight: 800,
                  gap: '8px',
                }}
              >
                <Copy size={16} />
                <span>Copy Code &amp; Continue (കോപ്പി ചെയ്ത് തുടരുക)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowRefPopup(false)}
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: '10px',
                  border: '1px solid #E2E8F0',
                  background: '#F8FAFC',
                  color: '#475569',
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                മനസ്സിലായി, തുടരുക (Continue)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PayPage() {
  return (
    <Suspense fallback={<div style={{ padding: '60px', textAlign: 'center' }}>Loading Payment Portal...</div>}>
      <PayWorkflowContent />
    </Suspense>
  );
}
