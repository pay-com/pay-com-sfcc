'use strict';

/**
 * Platform-neutral order payment states, Finalizer outcomes and late-payment decisions.
 * orderGateway.js maps B2C Commerce orders onto them.
 */

var OrderState = {
    PENDING: 'pending',
    PROCESSING: 'processing',
    AUTHORIZED: 'authorized',
    PAID: 'paid',
    ON_HOLD: 'on_hold',
    FAILED: 'failed',
    CANCELLED: 'cancelled',
    REFUNDED: 'refunded'
};
/** States in which a successful payment is unexpected. */
OrderState.CLOSED = [OrderState.FAILED, OrderState.CANCELLED, OrderState.REFUNDED];
/** States that already hold a payment. */
OrderState.SETTLED = [OrderState.PROCESSING, OrderState.AUTHORIZED, OrderState.PAID];

var Outcome = {
    NO_SESSION: 'no_session',
    PENDING: 'pending',
    PROCESSING: 'processing',
    AUTHORIZED: 'authorized',
    PAID: 'paid',
    FAILED: 'failed',
    ALREADY_FINAL: 'already_final',
    VOIDED: 'voided',
    NEEDS_REVIEW: 'needs_review',
    REJECTED: 'rejected'
};

var LatePayment = {
    /** The order is pending again: the Finalizer settles it with the payment. */
    REOPEN: 'reopen',
    /** Refund the charge or cancel the hold. */
    VOID: 'void',
    /** Keep the money and hold the order for review. */
    REVIEW: 'review'
};

/** What became of a session after client.releasePaymentSession(). */
var SessionRelease = {
    /**
     * Nothing was paid on it, and no payment can start: replace it, or cancel its order. One the shopper
     * left unfinished at their bank or wallet could still arrive, rarely: its webhook's session id goes to
     * the Finalizer, which takes the payment or gives it back.
     */
    RELEASED: 'released',
    /**
     * A bank payment on it is waiting for its funds, which can take days, while the session reads "open".
     * Keep it and the order; never let the shopper pay again meanwhile.
     */
    IN_PROGRESS: 'in_progress',
    /** It was paid: finalize its order. */
    COMPLETED: 'completed'
};

module.exports = {
    OrderState: OrderState,
    Outcome: Outcome,
    LatePayment: LatePayment,
    SessionRelease: SessionRelease
};
