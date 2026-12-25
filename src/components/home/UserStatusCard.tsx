'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useUserSession } from '@/lib/state/userSession';
import { formatINR } from '@/lib/calculations/currency';
import { Handshake, CheckCircle2, Hourglass, Coins, Receipt, ArrowRight, QrCode, Clock } from 'lucide-react';
import { fetchUserContributionsFromFirebase } from '@/lib/firebase/db';
import { fetchUserUpiPayments } from '@/lib/firebase/payments';

const BANNER_IMAGES = [
  { src: '/banner_images/banner1.jpg', alt: 'മരണത്തിലും മുറിയാത്ത നന്മക്കായി — Salafi Masjid Kuppam' },
  { src: '/banner_images/banner2.jpg', alt: 'ആരെങ്കിലും അല്ലാഹുവിന് വേണ്ടി ഒരു മസ്ജിദ് നിർമ്മിച്ചാൽ — Salafi Masjid Kuppam' },
  { src: '/banner_images/banner3.jpg', alt: 'ആരെങ്കിലും ഒരു നന്മ കൊണ്ടുവന്നാൽ അവന് അതിന്റെ പത്തിരട്ടി പ്രതിഫലമുണ്ട് — Salafi Masjid Kuppam' },
];

export function MasjidBanner() {
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % BANNER_IMAGES.length);
    }, 4500);
    return () => clearInterval(timer);
  }, []);

  return (
    <div style={{
      position: 'relative',
      borderRadius: '24px',
      overflow: 'hidden',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.08)',
      marginBottom: '20px',
      border: '1px solid #E2E8F0',
      background: '#0F172A',
      width: '100%',
    }}>
      <Link href="/offer" style={{ display: 'block', position: 'relative', width: '100%', aspectRatio: '1600 / 640' }}>
        {BANNER_IMAGES.map((banner, index) => (
          <div
            key={banner.src}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: index === currentIndex ? 1 : 0,
              transition: 'opacity 0.7s ease-in-out',
              pointerEvents: index === currentIndex ? 'auto' : 'none',
            }}
          >
            <Image
              src={banner.src}
              alt={banner.alt}
              fill
              priority={index === 0}
              sizes="(max-width: 768px) 100vw, 820px"
              style={{ objectFit: 'contain' }}
            />
          </div>
        ))}
      </Link>

      {/* Carousel Pagination Dots */}
      <div style={{
        position: 'absolute',
        bottom: '10px',
        left: '50%',
        transform: 'translateX(-50%)',
        display: 'flex',
        gap: '6px',
        alignItems: 'center',
        background: 'rgba(0, 0, 0, 0.45)',
        backdropFilter: 'blur(4px)',
        padding: '4px 10px',
        borderRadius: '9999px',
        zIndex: 10,
      }}>
        {BANNER_IMAGES.map((_, index) => {
          const isActive = index === currentIndex;
          return (
            <button
              key={index}
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCurrentIndex(index);
              }}
              aria-label={`Go to slide ${index + 1}`}
              style={{
                width: isActive ? '18px' : '6px',
                height: '6px',
                borderRadius: '9999px',
                background: isActive ? '#FFFFFF' : 'rgba(255, 255, 255, 0.5)',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                transition: 'all 0.3s ease',
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

export function YourStatusCard() {
  const { session } = useUserSession();

  // Dynamic user data from localStorage or real Firebase
  const [offerAmount, setOfferAmount] = useState<number>(0);
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [pendingUpiCount, setPendingUpiCount] = useState<number>(0);

  useEffect(() => {
    try {
      const rawPhone = (session.phone || '').trim();

      if (rawPhone) {
        // Authoritative live fetch from Firestore + UPI Payments with phone variant normalization
        Promise.all([
          fetchUserContributionsFromFirebase(rawPhone),
          fetchUserUpiPayments(rawPhone),
        ])
          .then(([{ offers, cashList }, upiPayments]) => {
            const remoteOfferTotal = (offers || []).reduce(
              (sum: number, o: any) =>
                o.status === 'cancelled' ? sum : sum + (Number(o.totalOfferedPaise) || 0),
              0
            );

            const verifiedCashTotal = (cashList || []).reduce(
              (sum: number, c: any) =>
                c.status === 'rejected' ? sum : sum + (Number(c.amountPaise) || 0),
              0
            );

            const verifiedUpiPayments = (upiPayments || []).filter(
              (p) => p.status === 'verified_paid'
            );
            const verifiedUpiTotal = verifiedUpiPayments.reduce(
              (sum: number, p) =>
                sum + (Number(p.verifiedAmountPaise ?? p.actualPaidPaise ?? p.expectedAmountPaise) || 0),
              0
            );

            // Reconcile manual admin edits on offers if offer.paidPaise exceeds recorded cash + UPI rows
            const offerTrackedDelta = (offers || []).reduce((deltaSum: number, o: any) => {
              const linkedCash = (cashList || [])
                .filter((c: any) => c.offerId === o.id || c.offerId === o.offerNumber)
                .reduce((s: number, c: any) => s + (Number(c.amountPaise) || 0), 0);
              const linkedUpi = verifiedUpiPayments
                .filter((p) => p.offerId === o.id || p.offerNumber === o.offerNumber)
                .reduce(
                  (s: number, p) =>
                    s + (Number(p.verifiedAmountPaise ?? p.actualPaidPaise ?? p.expectedAmountPaise) || 0),
                  0
                );
              const offerPaid = Number(o.paidPaise) || 0;
              return deltaSum + Math.max(0, offerPaid - (linkedCash + linkedUpi));
            }, 0);

            const pendingCount = (upiPayments || []).filter(
              (p) =>
                p.status === 'initiated' ||
                p.status === 'pending_verification' ||
                p.status === 'review_required'
            ).length;

            setOfferAmount(Math.round(remoteOfferTotal / 100));
            setPaidAmount(Math.round((verifiedCashTotal + verifiedUpiTotal + offerTrackedDelta) / 100));
            setPendingUpiCount(pendingCount);
          })
          .catch((err) => {
            console.warn('Firestore user contribution fetch error:', err);
          });
      } else {
        setOfferAmount(0);
        setPaidAmount(0);
        setPendingUpiCount(0);
      }
    } catch (e) {
      setOfferAmount(0);
      setPaidAmount(0);
      setPendingUpiCount(0);
    }
  }, [session]);

  const remainingAmount = Math.max(0, offerAmount - paidAmount);
  const userName = session.name || 'Donor Profile';
  const isDirectCashOnly = offerAmount === 0 && paidAmount > 0;
  const isFullyPaid = offerAmount > 0 && remainingAmount === 0;

  const whatsappMessage = `അസ്സലാമു അലൈക്കും. സലഫി മസ്ജിദ് കുപ്പം ഫണ്ട് റെയ്സിംഗിലേക്ക് ഞാൻ നൽകാൻ ബാക്കിയുള്ള തുക (₹${remainingAmount.toLocaleString('en-IN')}) നൽകാൻ ആഗ്രഹിക്കുന്നു.\nപേര്: ${userName}\nഫോൺ: ${session.phone ? `+91 ${session.phone}` : 'ലഭ്യമല്ല'}`;
  const whatsappUrl = `https://wa.me/919947748552?text=${encodeURIComponent(whatsappMessage)}`;

  return (
    <div style={{
      background: 'linear-gradient(135deg, #3730A3 0%, #4F46E5 50%, #7C3AED 100%)',
      borderRadius: '24px',
      padding: '24px 20px',
      color: '#FFFFFF',
      boxShadow: '0 12px 30px rgba(79, 70, 229, 0.25)',
      marginBottom: '24px',
    }}>
      {/* Card Header */}
      <div style={{ textAlign: 'center', marginBottom: '18px' }}>
        <h2 style={{
          fontSize: '1.25rem',
          fontWeight: 800,
          color: '#FFFFFF',
          fontFamily: 'var(--font-display)',
          marginBottom: '2px',
        }}>
          Your Status
        </h2>
        <span style={{ fontSize: '0.88rem', color: 'rgba(255, 255, 255, 0.85)', fontWeight: 500 }}>
          {userName} {session.phone ? `(+91 ${session.phone})` : ''}
        </span>
      </div>

      {/* White Pill Cards Grid */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        gap: '10px',
      }}>
        {/* Card 1 */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: '16px',
          padding: '14px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
        }}>
          <div style={{
            width: '36px',
            height: '36px',
            borderRadius: '10px',
            background: isDirectCashOnly ? '#0D9488' : '#10B981',
            color: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}>
            {isDirectCashOnly ? <Coins size={20} /> : <Handshake size={20} />}
          </div>
          <div>
            <span style={{ fontSize: '0.7rem', color: '#64748B', display: 'block', lineHeight: 1.1 }}>
              {isDirectCashOnly ? 'Contribution' : 'Offer Amount'}
            </span>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(0.92rem, 3.2vw, 1.15rem)', color: '#0F172A', fontWeight: 800 }}>
              {isDirectCashOnly ? 'Direct Contribution' : formatINR(offerAmount)}
            </strong>
          </div>
        </div>

        {/* Card 2 */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: '16px',
          padding: '14px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
        }}>
          <div style={{
            width: '36px',
            height: '36px',
            borderRadius: '10px',
            background: '#16A34A',
            color: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}>
            <CheckCircle2 size={20} />
          </div>
          <div>
            <span style={{ fontSize: '0.7rem', color: '#64748B', display: 'block', lineHeight: 1.1 }}>
              {isDirectCashOnly ? 'Verified Paid' : 'Paid Total'}
            </span>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(0.92rem, 3.2vw, 1.15rem)', color: '#16A34A', fontWeight: 800 }}>
              {formatINR(paidAmount)}
            </strong>
          </div>
        </div>

        {/* Card 3: Action & Status Row */}
        <div style={{
          gridColumn: 'span 2',
          background: '#FFFFFF',
          borderRadius: '16px',
          padding: '14px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: isDirectCashOnly ? '#10B981' : isFullyPaid ? '#16A34A' : '#06B6D4',
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}>
              {isDirectCashOnly ? <Receipt size={18} /> : isFullyPaid ? <CheckCircle2 size={18} /> : <Hourglass size={18} />}
            </div>
            <div>
              <span style={{ fontSize: '0.72rem', color: '#64748B', display: 'block', lineHeight: 1.1 }}>
                {isDirectCashOnly ? 'Contribution Status' : isFullyPaid ? 'Offer Status' : 'Remaining Balance'}
              </span>
              <span style={{ fontSize: '0.7rem', color: isDirectCashOnly ? '#15803D' : isFullyPaid ? '#15803D' : '#94A3B8', fontWeight: 600 }}>
                {isDirectCashOnly ? 'Verified & Official Receipt Issued' : isFullyPaid ? 'Fully Paid & Completed' : 'ഇനിയും നല്കാൻ ബാക്കിയുള്ള തുക'}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {isDirectCashOnly ? (
              <Link
                href="/history"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 14px',
                  borderRadius: '8px',
                  background: '#16A34A',
                  color: '#FFFFFF',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  textDecoration: 'none',
                  boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)',
                  whiteSpace: 'nowrap',
                }}
              >
                <Receipt size={14} />
                <span>View Receipt</span>
              </Link>
            ) : isFullyPaid ? (
              <Link
                href="/history"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 14px',
                  borderRadius: '8px',
                  background: '#16A34A',
                  color: '#FFFFFF',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  textDecoration: 'none',
                  boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)',
                  whiteSpace: 'nowrap',
                }}
              >
                <Receipt size={14} />
                <span>View Receipts</span>
              </Link>
            ) : remainingAmount > 0 ? (
              <>
                <strong style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(1rem, 3.5vw, 1.25rem)', color: '#DC2626', fontWeight: 800 }}>
                  {formatINR(remainingAmount)}
                </strong>

                <Link
                  href="/pay"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '7px 12px',
                    borderRadius: '8px',
                    background: '#16A34A',
                    color: '#FFFFFF',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    textDecoration: 'none',
                    boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease',
                  }}
                  title="Pay full or partial amount via UPI"
                >
                  <QrCode size={13} />
                  <span>Pay Now</span>
                </Link>
              </>
            ) : (
              <Link
                href="/offer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 14px',
                  borderRadius: '8px',
                  background: '#4F46E5',
                  color: '#FFFFFF',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  textDecoration: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>Make an Offer</span>
                <ArrowRight size={14} />
              </Link>
            )}
          </div>
        </div>
      </div>

      {pendingUpiCount > 0 && (
        <Link
          href="/history"
          style={{
            marginTop: '10px',
            background: 'rgba(255, 255, 255, 0.16)',
            border: '1px solid rgba(255, 255, 255, 0.3)',
            borderRadius: '12px',
            padding: '9px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            color: '#FFFFFF',
            textDecoration: 'none',
            fontSize: '0.8rem',
            fontWeight: 700,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Clock size={14} color="#FDE047" />
            <span>{pendingUpiCount} UPI Payment{pendingUpiCount > 1 ? 's' : ''} Pending UTR / Admin Verification</span>
          </span>
          <span style={{ color: '#FEF08A' }}>View →</span>
        </Link>
      )}
    </div>
  );
}

// Default export renders both for mobile backward compatibility
export default function UserStatusCard() {
  return (
    <div style={{ marginBottom: '20px' }}>
      <MasjidBanner />
      <YourStatusCard />
    </div>
  );
}
