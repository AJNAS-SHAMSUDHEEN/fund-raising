import {
  PaymentRecord,
  PaymentSettingsConfig,
  PaymentStatus,
  PaymentType,
  UtrRegistryEntry,
} from '@/lib/types/payment';

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettingsConfig = {
  merchantUpiId: '',
  merchantDisplayName: 'Salafi Masjid Kuppam',
  bankAccountName: '',
  bankAccountNumber: '',
  bankIfsc: '',
  bankBranch: '',
  isUpiEnabled: false,
  instructionsMalayalam:
    'UPI ആപ്പുകൾ വഴി (GPay, PhonePe, Paytm, BHIM) പണം അയച്ച ശേഷം ബാങ്കിൽ നിന്ന് ലഭിക്കുന്ന 12-അക്ക UTR / ബാങ്ക് ട്രാൻസാക്ഷൻ നമ്പർ താഴെ നൽകുക. സൊസൈറ്റി ബാങ്ക് അക്കൗണ്ടിൽ തുക ക്രെഡിറ്റായതായി അഡ്മിൻ പരിശോധിച്ച് ഒഫീഷ്യൽ രസീത് ലഭ്യമാക്കുന്നതാണ്.',
};

export function generatePaymentAttemptId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `ATT-${ts}-${rand}`;
}

export function generatePaymentReference(): string {
  const numPart = Math.floor(1000 + Math.random() * 9000);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let alphaPart = '';
  for (let i = 0; i < 4; i++) {
    alphaPart += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `MF-${numPart}-${alphaPart}`;
}

export function normalizeUtr(raw: string): string {
  return (raw || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function validateUtrFormat(raw: string): { isValid: boolean; normalized: string; error?: string } {
  const normalized = normalizeUtr(raw);
  if (!normalized) {
    return { isValid: false, normalized, error: 'ദയവായി UTR / ട്രാൻസാക്ഷൻ നമ്പർ നൽകുക (Please enter UTR number).' };
  }
  if (!/^[A-Z0-9]{8,30}$/.test(normalized)) {
    return {
      isValid: false,
      normalized,
      error: 'സാധുവായ 12-അക്ക UTR നമ്പർ നൽകുക (Must be 8-30 letters/numbers without special characters).',
    };
  }
  return { isValid: true, normalized };
}

export function validatePaymentAmount(
  amountPaise: number,
  options: {
    hasOffer: boolean;
    remainingOfferPaise?: number;
    minAmountPaise?: number;
  }
): { isValid: boolean; paymentType: PaymentType; error?: string } {
  const minPaise = options.minAmountPaise ?? 100; // minimum ₹1 (100 paise)

  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    return {
      isValid: false,
      paymentType: options.hasOffer ? 'offer_partial' : 'direct',
      error: 'ദയവായി സാധുവായ തുക നൽകുക (Please enter a positive payment amount).',
    };
  }

  if (amountPaise < minPaise) {
    return {
      isValid: false,
      paymentType: options.hasOffer ? 'offer_partial' : 'direct',
      error: `കുറഞ്ഞത് ₹${Math.ceil(minPaise / 100)} എങ്കിലും നൽകണം (Minimum amount is ₹${Math.ceil(minPaise / 100)}).`,
    };
  }

  if (!options.hasOffer) {
    return { isValid: true, paymentType: 'direct' };
  }

  const remaining = Math.max(0, Math.round(options.remainingOfferPaise ?? 0));
  if (remaining <= 0) {
    return {
      isValid: false,
      paymentType: 'offer_full',
      error: 'ഈ ഓഫറിന്റെ മുഴുവൻ തുകയും ഇതിനകം അടച്ചു കഴിഞ്ഞിട്ടുണ്ട് (This offer is already fully paid).',
    };
  }

  if (amountPaise > remaining) {
    return {
      isValid: false,
      paymentType: 'offer_partial',
      error: `നൽകുന്ന തുക ബാക്കി തുകയേക്കാൾ (₹${Math.round(remaining / 100).toLocaleString('en-IN')}) കൂടാൻ പാടില്ല (Cannot exceed remaining offer balance).`,
    };
  }

  return {
    isValid: true,
    paymentType: amountPaise === remaining ? 'offer_full' : 'offer_partial',
  };
}

export function buildUpiIntentUri(params: {
  upiId: string;
  merchantName: string;
  amountPaise: number;
  paymentReference: string;
  note?: string;
}): string {
  const rupeesValue = (Math.max(1, Math.round(params.amountPaise)) / 100).toFixed(2);
  const pa = encodeURIComponent(params.upiId.trim());
  const pn = encodeURIComponent((params.merchantName || 'Salafi Masjid Kuppam').trim());
  const tr = encodeURIComponent(params.paymentReference.trim());
  const tn = encodeURIComponent((params.note || `Masjid Fund ${params.paymentReference}`).trim());
  return `upi://pay?pa=${pa}&pn=${pn}&tr=${tr}&tn=${tn}&am=${rupeesValue}&cu=INR`;
}

export function calculateOfferBalanceBreakdown(params: {
  totalOfferedPaise: number;
  verifiedPaidPaise: number;
  pendingPaise?: number;
  currentAttemptPaise?: number;
}) {
  const totalOfferedPaise = Math.max(0, Math.round(params.totalOfferedPaise || 0));
  const verifiedPaidPaise = Math.max(0, Math.round(params.verifiedPaidPaise || 0));
  const pendingPaise = Math.max(0, Math.round(params.pendingPaise || 0));
  const remainingBalancePaise = Math.max(0, totalOfferedPaise - verifiedPaidPaise);
  const currentAttemptPaise = Math.max(0, Math.round(params.currentAttemptPaise || 0));
  const remainingAfterCurrentPaise = Math.max(0, remainingBalancePaise - currentAttemptPaise);

  return {
    totalOfferedPaise,
    verifiedPaidPaise,
    pendingPaise,
    remainingBalancePaise,
    currentAttemptPaise,
    remainingAfterCurrentPaise,
  };
}

export function isConfirmedPaymentStatus(status: PaymentStatus | string | undefined): boolean {
  return status === 'verified_paid';
}

export function getNextOfferStatusFromPaid(
  totalOfferedPaise: number,
  newPaidPaise: number
): 'pledged' | 'partial' | 'verified' {
  if (totalOfferedPaise > 0 && newPaidPaise >= totalOfferedPaise) return 'verified';
  if (newPaidPaise > 0) return 'partial';
  return 'pledged';
}

export function evaluateAdminApprovalGuard(params: {
  payment: Pick<
    PaymentRecord,
    'id' | 'status' | 'expectedAmountPaise' | 'actualPaidPaise' | 'utrNumber' | 'failureType' | 'offerId'
  > & { paymentReference?: string };
  verifiedAmountPaise?: number;
  existingUtrEntry?: UtrRegistryEntry | null;
  allowAmountMismatchOverride?: boolean;
  bankCreditConfirmed?: boolean;
  adminUtrOverride?: string;
  allowInitiatedDirectApproval?: boolean;
}): {
  allowed: boolean;
  finalVerifiedPaise: number;
  resolvedUtr: string;
  requiresReview?: boolean;
  error?: string;
} {
  const {
    payment,
    existingUtrEntry,
    allowAmountMismatchOverride,
    bankCreditConfirmed,
    adminUtrOverride,
    allowInitiatedDirectApproval,
  } = params;

  if (!bankCreditConfirmed) {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr: '',
      error: 'Please confirm that bank credit has been verified in SBI Merchant Transaction History.',
    };
  }

  if (payment.status === 'verified_paid') {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr: '',
      error: 'Duplicate approval blocked: This payment is already verified and receipted.',
    };
  }

  if (payment.status === 'rejected' || payment.failureType === 'failed' || payment.failureType === 'reversed') {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr: '',
      error: 'Failed, reversed, or rejected payments cannot be approved.',
    };
  }

  if (payment.status === 'initiated' && !allowInitiatedDirectApproval) {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr: '',
      error: 'Cannot approve an initiated payment without submitted UTR proof or explicit admin confirmation.',
    };
  }

  const rawUtr = (payment.utrNumber || adminUtrOverride || '').trim();
  let resolvedUtr = '';

  if (rawUtr) {
    const utrCheck = validateUtrFormat(rawUtr);
    if (!utrCheck.isValid) {
      return {
        allowed: false,
        finalVerifiedPaise: 0,
        resolvedUtr: '',
        error: utrCheck.error || 'Valid UTR number is required before admin verification approval.',
      };
    }
    resolvedUtr = utrCheck.normalized;
  } else if (payment.status === 'initiated' && allowInitiatedDirectApproval) {
    resolvedUtr = normalizeUtr(`ADMINREF${payment.paymentReference || payment.id}`);
  } else {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr: '',
      error: 'Valid UTR number is required before admin verification approval.',
    };
  }

  if (existingUtrEntry && existingUtrEntry.paymentId !== payment.id) {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr,
      error: `Duplicate UTR detected: UTR ${resolvedUtr} is already linked to payment ${existingUtrEntry.paymentReference} (${existingUtrEntry.status}).`,
    };
  }

  if (existingUtrEntry && existingUtrEntry.status === 'verified_paid' && existingUtrEntry.paymentId === payment.id) {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr,
      error: 'Duplicate approval blocked: UTR is already marked verified_paid.',
    };
  }

  const claimedPaise =
    payment.actualPaidPaise !== null && payment.actualPaidPaise !== undefined && payment.actualPaidPaise > 0
      ? payment.actualPaidPaise
      : payment.expectedAmountPaise;

  const finalVerifiedPaise =
    params.verifiedAmountPaise !== undefined && params.verifiedAmountPaise > 0
      ? Math.round(params.verifiedAmountPaise)
      : claimedPaise;

  if (finalVerifiedPaise <= 0) {
    return {
      allowed: false,
      finalVerifiedPaise: 0,
      resolvedUtr,
      error: 'Verified bank credit amount must be greater than zero.',
    };
  }

  const hasMismatch =
    finalVerifiedPaise !== payment.expectedAmountPaise || claimedPaise !== payment.expectedAmountPaise;

  if (hasMismatch && !allowAmountMismatchOverride) {
    return {
      allowed: false,
      finalVerifiedPaise,
      resolvedUtr,
      requiresReview: true,
      error: `Amount mismatch detected (Expected ₹${Math.round(payment.expectedAmountPaise / 100)}, Claimed/Entered ₹${Math.round(finalVerifiedPaise / 100)}). Explicitly acknowledge the mismatch or mark for Further Review.`,
    };
  }

  return {
    allowed: true,
    finalVerifiedPaise,
    resolvedUtr,
  };
}
