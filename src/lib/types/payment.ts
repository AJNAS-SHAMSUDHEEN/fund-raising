export type PaymentStatus =
  | 'initiated'
  | 'pending_verification'
  | 'verified_paid'
  | 'rejected'
  | 'review_required';

export type PaymentType = 'offer_full' | 'offer_partial' | 'direct';

export type PaymentFailureType = 'rejected' | 'failed' | 'reversed';

export interface PaymentSettingsConfig {
  merchantUpiId: string;
  merchantDisplayName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankBranch: string;
  isUpiEnabled: boolean;
  instructionsMalayalam: string;
  updatedBy?: string;
  updatedAt?: any;
}

export interface PaymentRecord {
  id: string;
  paymentAttemptId: string;
  paymentReference: string;
  status: PaymentStatus;
  paymentType: PaymentType;
  paymentMethod: 'UPI';
  currency: 'INR';

  expectedAmountPaise: number;
  actualPaidPaise: number | null;
  verifiedAmountPaise: number | null;
  amountDifferencePaise: number;

  // Offer linkage (null for direct contributions without an Offer)
  offerId: string | null;
  offerNumber: string | null;
  offerTitle?: string | null;
  offerType?: string | null;
  offerTotalPaise?: number | null;

  // Contributor & Payer metadata
  contributorName: string;
  contributorPhone: string;
  contributorPlace: string;
  payerName: string;
  utrNumber: string;
  screenshotUrl: string;

  // Merchant snapshot used during initiation
  merchantUpiId: string;
  merchantDisplayName: string;
  upiIntentUri?: string;

  // Event & Receipt
  eventId: string;
  eventName: string;
  receivingEntity?: 'unit' | 'district' | 'external';
  receiptNumber?: string | null;
  erNo?: number | null;

  // Audit & Verification
  paymentDate: string;
  submittedAt?: any;
  verifiedAt?: any;
  verifiedBy?: string | null;
  rejectedAt?: any;
  rejectedBy?: string | null;
  rejectionReason?: string | null;
  failureType?: PaymentFailureType | null;
  reviewNotes?: string | null;
  amountMismatchAcknowledged?: boolean;
  notes: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface UtrRegistryEntry {
  utrNumber: string;
  paymentId: string;
  paymentReference: string;
  status: PaymentStatus;
  amountPaise: number;
  contributorPhone: string;
  updatedAt?: any;
}
