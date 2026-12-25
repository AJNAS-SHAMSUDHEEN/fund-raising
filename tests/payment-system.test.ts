import assert from 'node:assert/strict';
import test from 'node:test';

// Force Local Test Mode so ZERO production Firebase calls occur
process.env.NEXT_PUBLIC_LOCAL_TEST_MODE = 'true';
process.env.LOCAL_TEST_MODE = 'true';

import {
  buildUpiIntentUri,
  calculateOfferBalanceBreakdown,
  evaluateAdminApprovalGuard,
  generatePaymentAttemptId,
  generatePaymentReference,
  isConfirmedPaymentStatus,
  normalizeUtr,
  validatePaymentAmount,
  validateUtrFormat,
} from '../src/lib/payments/paymentLogic';
import {
  readLocalTestDb,
  resetLocalTestDb,
} from '../src/lib/firebase/localTestStore';
import {
  fetchPaymentByIdOrRef,
  fetchUserUpiPayments,
  getPaymentSettings,
  initiateUpiPaymentAttempt,
  markUpiPaymentReviewRequired,
  rejectUpiPaymentByAdmin,
  submitUtrProof,
  verifyUpiPaymentByAdmin,
} from '../src/lib/firebase/payments';
import {
  fetchUserContributionsFromFirebase,
  getDonorHistoryByPhone,
  recordCashToFirebase,
  submitOfferToFirebase,
} from '../src/lib/firebase/db';

test('Scenarios 1-18: End-to-End Local Payment Workflow & Guards (Zero Prod DB Writes)', async () => {
  // Always start with clean seeded local sandbox
  const initial = resetLocalTestDb();
  const initialVerifiedTotal = initial.aggregates.totalVerifiedPaise;
  const settings = await getPaymentSettings();
  assert.equal(settings.merchantUpiId, 'sandbox-merchant@testupi');

  // -----------------------------------------------------------------
  // Scenario 18: Existing Offer-based + Direct Cash workflow intact
  // -----------------------------------------------------------------
  const newOfferId = await submitOfferToFirebase({
    contributorName: 'QA Full Offer User',
    contributorPhone: '9800011111',
    contributorPlace: 'Kuppam',
    offerType: 'musalla',
    quantity: 2,
    totalOfferedPaise: 2072000, // ₹20,720
    unitRatePaise: 1036000,
    commitmentType: 'one_time',
    offerNumber: 'OFF-TEST-FULL-01',
  });
  assert.ok(newOfferId);

  const cashId = await recordCashToFirebase({
    receiptNumber: '1002',
    contributorName: 'QA Counter Cash User',
    contributorPhone: '9800022222',
    contributorPlace: 'Taliparamba',
    offerType: 'cash',
    quantity: 1,
    amountPaise: 500000, // ₹5,000
    collectorName: 'QA Admin',
  });
  assert.ok(cashId);

  const cashContrib = await fetchUserContributionsFromFirebase('+919800022222');
  assert.equal(cashContrib.cashList.length, 1);

  // -----------------------------------------------------------------
  // Scenario 1, 5, 6, 7, 9, 11, 15, 16, 17: Full Offer Payment + UPI Intent + QR + Approval + Receipt
  // -----------------------------------------------------------------
  const fullAttempt = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 2072000,
    contributorName: 'QA Full Offer User',
    contributorPhone: '+919800011111',
    contributorPlace: 'Kuppam',
    offerId: newOfferId,
    offerNumber: 'OFF-TEST-FULL-01',
    offerType: 'musalla',
    offerTotalPaise: 2072000,
    remainingOfferPaise: 2072000,
  });

  assert.equal(fullAttempt.status, 'initiated');
  assert.equal(fullAttempt.paymentType, 'offer_full');
  assert.ok(fullAttempt.paymentAttemptId.startsWith('ATT-'));
  assert.ok(fullAttempt.paymentReference.startsWith('MF-'));
  // Scenario 5 & 6: Valid UPI Intent URI & QR payload
  assert.ok(fullAttempt.upiIntentUri?.startsWith('upi://pay?'));
  assert.ok(fullAttempt.upiIntentUri?.includes(encodeURIComponent(settings.merchantUpiId)));
  assert.ok(fullAttempt.upiIntentUri?.includes(`tr=${encodeURIComponent(fullAttempt.paymentReference)}`));
  assert.ok(fullAttempt.upiIntentUri?.includes('am=20720.00'));
  assert.ok(fullAttempt.upiIntentUri?.includes('cu=INR'));

  // Confirmed total must NOT include initiated payment yet
  assert.equal(
    readLocalTestDb().aggregates.totalVerifiedPaise,
    initialVerifiedTotal + 500000
  );

  // Scenario 7 & 9: User returns & submits UTR
  const fullSubmitted = await submitUtrProof({
    paymentId: fullAttempt.id,
    utrNumber: '432100001111',
    actualPaidPaise: 2072000,
    payerName: 'QA Payer Name',
    screenshotUrl: 'data:image/jpeg;base64,TESTPROOF',
  });
  assert.equal(fullSubmitted.status, 'pending_verification');
  assert.equal(fullSubmitted.utrNumber, '432100001111');
  assert.equal(isConfirmedPaymentStatus(fullSubmitted.status), false);

  // Pending payment MUST NOT increase verified totals
  assert.equal(
    readLocalTestDb().aggregates.totalVerifiedPaise,
    initialVerifiedTotal + 500000
  );

  // Scenario 11: Admin approves after SBI confirmation
  const fullVerified = await verifyUpiPaymentByAdmin({
    paymentId: fullSubmitted.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
  });
  assert.equal(fullVerified.status, 'verified_paid');
  assert.ok(fullVerified.receiptNumber);

  // Duplicate approval blocked!
  await assert.rejects(
    () =>
      verifyUpiPaymentByAdmin({
        paymentId: fullSubmitted.id,
        adminName: 'QA Super Admin',
        bankCreditConfirmed: true,
      }),
    /Duplicate approval blocked/
  );

  // Offer must now be verified with ₹0 remaining
  const offerSnapAfterFull = readLocalTestDb().offers.find((o) => o.id === newOfferId);
  assert.equal(offerSnapAfterFull.paidPaise, 2072000);
  assert.equal(offerSnapAfterFull.status, 'verified');

  // Scenario 15: Receipt lookup works by receiptNumber & paymentReference
  const receiptByEr = await fetchPaymentByIdOrRef(fullVerified.receiptNumber!);
  assert.equal(receiptByEr?.id, fullVerified.id);

  // -----------------------------------------------------------------
  // Scenario 2, 3, 8, 17: Multiple Partial Payments on ₹1,00,000 Offer + Abandon & Resume Later
  // -----------------------------------------------------------------
  // Seeded offer 'test-offer-100k' has ₹1,00,000 (10000000 paise), Phone: 9999900001
  const donorHistoryBefore = await getDonorHistoryByPhone('9999900001');
  assert.equal(donorHistoryBefore.totalOfferedPaise, 10000000);
  assert.equal(donorHistoryBefore.remainingPaise, 10000000);

  // Reject overpayment > remaining balance
  await assert.rejects(
    () =>
      initiateUpiPaymentAttempt({
        expectedAmountPaise: 12000000, // ₹1,20,000 > ₹1,00,000
        contributorName: 'Test Donor A',
        contributorPhone: '9999900001',
        offerId: 'test-offer-100k',
        offerNumber: 'OFF-2026-90001',
        remainingOfferPaise: 10000000,
      }),
    /Cannot exceed remaining offer balance/
  );

  // Partial 1: ₹25,000 (Scenario 2) — user does NOT return from UPI immediately (Scenario 8)
  const partial1 = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 2500000,
    contributorName: 'Test Donor A',
    contributorPhone: '9999900001',
    offerId: 'test-offer-100k',
    offerNumber: 'OFF-2026-90001',
    offerTotalPaise: 10000000,
    remainingOfferPaise: 10000000,
  });
  assert.equal(partial1.status, 'initiated');
  assert.equal(partial1.paymentType, 'offer_partial');

  // User logs in later and finds pending initiated payment (Scenario 8)
  const foundLater = await fetchUserUpiPayments('9999900001');
  assert.equal(foundLater.length, 1);
  assert.equal(foundLater[0].id, partial1.id);
  assert.equal(foundLater[0].status, 'initiated');

  // User submits UTR later
  await submitUtrProof({
    paymentId: partial1.id,
    utrNumber: '432100002222',
    actualPaidPaise: 2500000,
  });
  await verifyUpiPaymentByAdmin({
    paymentId: partial1.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
  });

  // Remaining balance must be ₹75,000
  const offerMid = readLocalTestDb().offers.find((o) => o.id === 'test-offer-100k');
  assert.equal(offerMid.paidPaise, 2500000);
  assert.equal(offerMid.status, 'partial');
  const midBreakdown = calculateOfferBalanceBreakdown({
    totalOfferedPaise: offerMid.totalOfferedPaise,
    verifiedPaidPaise: offerMid.paidPaise,
    currentAttemptPaise: 1500000,
  });
  assert.equal(midBreakdown.remainingBalancePaise, 7500000);
  assert.equal(midBreakdown.remainingAfterCurrentPaise, 6000000);

  // Partial 2: ₹50,000 (Scenario 3)
  const partial2 = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 5000000,
    contributorName: 'Test Donor A',
    contributorPhone: '9999900001',
    offerId: 'test-offer-100k',
    offerNumber: 'OFF-2026-90001',
    offerTotalPaise: 10000000,
    remainingOfferPaise: 7500000,
  });
  await submitUtrProof({
    paymentId: partial2.id,
    utrNumber: '432100003333',
    actualPaidPaise: 5000000,
  });
  await verifyUpiPaymentByAdmin({
    paymentId: partial2.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
  });

  const offerAfterP2 = readLocalTestDb().offers.find((o) => o.id === 'test-offer-100k');
  assert.equal(offerAfterP2.paidPaise, 7500000); // ₹75,000 paid
  assert.equal(offerAfterP2.status, 'partial');

  // -----------------------------------------------------------------
  // Scenario 4 & 16: Direct Contribution without an Offer
  // -----------------------------------------------------------------
  const directAttempt = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 500000, // ₹5,000
    contributorName: 'Direct UPI Donor',
    contributorPhone: '9800033333',
    contributorPlace: 'Ulikkal',
    offerId: null,
  });
  assert.equal(directAttempt.offerId, null);
  assert.equal(directAttempt.offerNumber, null);
  assert.equal(directAttempt.paymentType, 'direct');

  await submitUtrProof({
    paymentId: directAttempt.id,
    utrNumber: '432100004444',
    actualPaidPaise: 500000,
  });
  const directVerified = await verifyUpiPaymentByAdmin({
    paymentId: directAttempt.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
  });
  assert.equal(directVerified.status, 'verified_paid');
  assert.equal(directVerified.offerId, null);

  // Confirm NO dummy offer was created for Direct UPI Donor
  const directUserOffers = (await fetchUserContributionsFromFirebase('9800033333')).offers;
  assert.equal(directUserOffers.length, 0);
  // Yet Direct Contribution appears in contributor payment history
  const directUserUpi = await fetchUserUpiPayments('9800033333');
  assert.equal(directUserUpi.length, 1);
  assert.equal(directUserUpi[0].status, 'verified_paid');

  // -----------------------------------------------------------------
  // Scenario 10: Duplicate UTR Prevention
  // -----------------------------------------------------------------
  const dupAttempt = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 500000,
    contributorName: 'Duplicate Attempt User',
    contributorPhone: '9800044444',
  });
  await assert.rejects(
    () =>
      submitUtrProof({
        paymentId: dupAttempt.id,
        utrNumber: '4321-0000-4444'.replace(/-/g, ''), // same normalized UTR
        actualPaidPaise: 500000,
      }),
    /Duplicate UTR blocked/
  );

  // -----------------------------------------------------------------
  // Scenario 12 & 14: Admin Rejection / Failed / Reversed Payment
  // -----------------------------------------------------------------
  await submitUtrProof({
    paymentId: dupAttempt.id,
    utrNumber: '432100005555',
    actualPaidPaise: 500000,
  });
  await rejectUpiPaymentByAdmin({
    paymentId: dupAttempt.id,
    adminName: 'QA Super Admin',
    reason: 'Reversed in SBI Merchant statement',
    failureType: 'reversed',
  });
  const rejectedRec = await fetchPaymentByIdOrRef(dupAttempt.id);
  assert.equal(rejectedRec?.status, 'rejected');
  assert.equal(rejectedRec?.failureType, 'reversed');

  // Approval of failed/reversed payment MUST be blocked
  await assert.rejects(
    () =>
      verifyUpiPaymentByAdmin({
        paymentId: dupAttempt.id,
        adminName: 'QA Super Admin',
        bankCreditConfirmed: true,
      }),
    /Failed, reversed, or rejected payments cannot be approved/
  );

  // -----------------------------------------------------------------
  // Scenario 13: Incorrect Payment Amount -> review_required -> Explicit Override
  // -----------------------------------------------------------------
  const mismatchAttempt = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 1000000, // Expected ₹10,000
    contributorName: 'Mismatch User',
    contributorPhone: '9800055555',
  });
  const mismatchSubmitted = await submitUtrProof({
    paymentId: mismatchAttempt.id,
    utrNumber: '432100006666',
    actualPaidPaise: 850000, // Paid ₹8,500 instead!
  });
  assert.equal(mismatchSubmitted.status, 'review_required');
  assert.equal(mismatchSubmitted.amountDifferencePaise, -150000);

  // Blind approval without mismatch acknowledgment MUST fail
  await assert.rejects(
    () =>
      verifyUpiPaymentByAdmin({
        paymentId: mismatchAttempt.id,
        adminName: 'QA Super Admin',
        verifiedAmountPaise: 850000,
        bankCreditConfirmed: true,
        allowAmountMismatchOverride: false,
      }),
    /Amount mismatch detected/
  );

  // Mark review note works
  await markUpiPaymentReviewRequired(mismatchAttempt.id, 'QA Super Admin', 'Checking SBI statement for Rs. 8500');

  // Explicit mismatch review approval succeeds with exact credited ₹8,500
  const mismatchVerified = await verifyUpiPaymentByAdmin({
    paymentId: mismatchAttempt.id,
    adminName: 'QA Super Admin',
    verifiedAmountPaise: 850000,
    bankCreditConfirmed: true,
    allowAmountMismatchOverride: true,
    reviewNotes: 'Confirmed Rs. 8500 actual bank credit',
  });
  assert.equal(mismatchVerified.status, 'verified_paid');
  assert.equal(mismatchVerified.verifiedAmountPaise, 850000);

  // -----------------------------------------------------------------
  // Admin Direct Approval of Initiated Payment (User did NOT return to submit UTR)
  // -----------------------------------------------------------------
  // Case A: Admin approves directly using Payment Reference ID (without typing UTR)
  const noReturnAttemptA = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 300000, // ₹3,000
    contributorName: 'Did Not Return Donor A',
    contributorPhone: '9800066666',
  });
  const noReturnVerifiedA = await verifyUpiPaymentByAdmin({
    paymentId: noReturnAttemptA.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
    allowInitiatedDirectApproval: true,
    reviewNotes: 'Confirmed via SBI statement using Reference ID',
  });
  assert.equal(noReturnVerifiedA.status, 'verified_paid');
  assert.equal(noReturnVerifiedA.verifiedAmountPaise, 300000);
  assert.ok(noReturnVerifiedA.receiptNumber);

  // Duplicate approval of that initiated->verified record still blocked
  await assert.rejects(
    () =>
      verifyUpiPaymentByAdmin({
        paymentId: noReturnAttemptA.id,
        adminName: 'QA Super Admin',
        bankCreditConfirmed: true,
        allowInitiatedDirectApproval: true,
      }),
    /Duplicate approval blocked/
  );

  // Case B: Admin enters UTR from SBI statement while approving initiated payment
  const noReturnAttemptB = await initiateUpiPaymentAttempt({
    expectedAmountPaise: 200000, // ₹2,000
    contributorName: 'Did Not Return Donor B',
    contributorPhone: '9800077777',
  });
  const noReturnVerifiedB = await verifyUpiPaymentByAdmin({
    paymentId: noReturnAttemptB.id,
    adminName: 'QA Super Admin',
    bankCreditConfirmed: true,
    allowInitiatedDirectApproval: true,
    adminUtrOverride: '432100009999',
  });
  assert.equal(noReturnVerifiedB.status, 'verified_paid');
  assert.equal(noReturnVerifiedB.utrNumber, '432100009999');

  // -----------------------------------------------------------------
  // Verify Final Aggregates only count verified amounts (never rejected/initiated/pending)
  // Added verified: Cash 500000 + Full 2072000 + P1 2500000 + P2 5000000 + Direct 500000 + Mismatch 850000 + InitiatedDirectA 300000 + InitiatedDirectB 200000
  // = 11922000 paise added on top of initialVerifiedTotal!
  // -----------------------------------------------------------------
  const finalDb = readLocalTestDb();
  assert.equal(
    finalDb.aggregates.totalVerifiedPaise,
    initialVerifiedTotal + 500000 + 2072000 + 2500000 + 5000000 + 500000 + 850000 + 300000 + 200000
  );
  assert.equal(
    finalDb.aggregates.totalOnlinePaise,
    2072000 + 2500000 + 5000000 + 500000 + 850000 + 300000 + 200000
  );
});

test('Unit Helpers Validation (UTR, UPI Intent, Amount Guards)', () => {
  assert.equal(normalizeUtr(' 4321 0000 abcd '), '43210000ABCD');
  assert.equal(validateUtrFormat('12345').isValid, false);
  assert.equal(validateUtrFormat('432109876543').isValid, true);
  assert.ok(generatePaymentAttemptId().startsWith('ATT-'));
  assert.match(generatePaymentReference(), /^MF-\d{4}-[A-Z0-9]{4}$/);

  const uri = buildUpiIntentUri({
    upiId: 'sandbox-merchant@testupi',
    merchantName: 'Sandbox Merchant',
    amountPaise: 500000,
    paymentReference: 'MF-1234-ABCD',
  });
  assert.ok(uri.includes('pa=sandbox-merchant%40testupi'));
  assert.ok(uri.includes('am=5000.00'));
  assert.ok(uri.includes('tr=MF-1234-ABCD'));

  const amtCheckZero = validatePaymentAmount(0, { hasOffer: false });
  assert.equal(amtCheckZero.isValid, false);

  const guardCheck = evaluateAdminApprovalGuard({
    payment: {
      id: 'p1',
      status: 'pending_verification',
      expectedAmountPaise: 100000,
      actualPaidPaise: 100000,
      utrNumber: '432112345678',
      failureType: null,
      offerId: null,
    },
    bankCreditConfirmed: false,
  });
  assert.equal(guardCheck.allowed, false);
});
