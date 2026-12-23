'use strict';

/**
 * The only code that decides whether an order is paid.
 * PayDotCom-Return, the webhook job and the reconciler job all call finalize(); it is idempotent and
 * serialized per order. It trusts nothing from the browser or the webhook body: it reads the session,
 * charge and hold from the API and checks they belong to this order at this amount.
 *
 * Not ported: setup-session orders (free trials). B2C Commerce has no subscriptions, so no order
 * completes on a setup session.
 */

var errors = require('*/cartridge/scripts/pay_com/errors');
var money = require('*/cartridge/scripts/pay_com/money');
var paymentActions = require('*/cartridge/scripts/pay_com/paymentActions');
var redact = require('*/cartridge/scripts/pay_com/redact');
var states = require('*/cartridge/scripts/pay_com/states');

var OrderState = states.OrderState;
var Outcome = states.Outcome;
var LatePayment = states.LatePayment;

var DISPUTED = 'The payment is disputed. Check the dispute in the Pay.com dashboard before fulfilling.';
var PARTLY_APPROVED = 'Only part of the amount was approved. Check before fulfilling.';

/** The charge took money, or will when its funds arrive. */
var TAKEN = ['succeeded', 'pending', 'succeeded_partially'];

/**
 * A finalize result.
 * @param {string} outcome - one of Outcome
 * @param {string} message - what happened, safe for notes
 * @param {string} [paymentId] - chrg_… or hld_…
 * @returns {Object} result
 */
function result(outcome, message, paymentId) {
    return {
        outcome: outcome,
        message: message,
        paymentId: paymentId || null,
        isSuccessful: function () {
            return [Outcome.PAID, Outcome.PROCESSING, Outcome.AUTHORIZED, Outcome.ALREADY_FINAL].indexOf(outcome) !== -1;
        }
    };
}

/**
 * Whether a value is in a list.
 * @param {*} value - value
 * @param {Array} list - list
 * @returns {boolean} whether it is
 */
function within(value, list) {
    return list.indexOf(value) !== -1;
}

/**
 * Whether the order has a session.
 * @param {Object} order - snapshot
 * @returns {boolean} whether it has
 */
function hasSession(order) {
    return !!order.sessionId;
}

/**
 * Whether the order has a server-to-server charge.
 * @param {Object} order - snapshot
 * @returns {boolean} whether it has
 */
function hasCharge(order) {
    return !!order.chargeId;
}

/**
 * The order recorded this very payment, and was cancelled, refunded or failed afterwards: that was
 * decided on purpose, so the payment is neither a late one nor one to refund again.
 * @param {Object} order - snapshot
 * @param {string} paymentId - chrg_… or hld_…
 * @returns {boolean} whether it was
 */
function closedAfterPaying(order, paymentId) {
    return within(order.state, OrderState.CLOSED) && !!order.paymentId && order.paymentId === paymentId;
}

/**
 * The order was waiting for the funds of this charge.
 * @param {Object} order - snapshot
 * @param {string} chargeId - chrg_…
 * @returns {boolean} whether it was
 */
function awaitsFundsOf(order, chargeId) {
    return order.state === OrderState.PROCESSING && order.paymentId === chargeId;
}

/**
 * A payment that waits for a person's decision, or whose paid order a person put on hold: never decided
 * again here, or every webhook and reconciler run would undo that.
 * @param {Object} order - snapshot
 * @param {string} paymentId - the payment that completed
 * @param {string} recordedAs - the id the order has it under (a captured hold keeps its hld_…)
 * @returns {Object|null} the result, or null when it is still to decide
 */
function heldByAPerson(order, paymentId, recordedAs) {
    var own = !!order.paymentId && order.paymentId === recordedAs;
    if (order.state === OrderState.ON_HOLD && own) {
        return result(Outcome.ALREADY_FINAL, 'The order has this payment, and is on hold.', paymentId);
    }
    var reviewed = !!order.reviewPaymentId && within(order.reviewPaymentId, [paymentId, recordedAs]);
    // A pending order was reopened: it takes the payment. An order that has it was accepted.
    if (reviewed && order.state !== OrderState.PENDING && !own) {
        return result(Outcome.NEEDS_REVIEW, 'This payment waits for a decision.', paymentId);
    }
    return null;
}

/**
 * The order waits for a decision on another payment: this one is a second.
 * @param {Object} order - snapshot
 * @param {Array} payments - this payment's ids
 * @returns {boolean} whether it does
 */
function reviewsAnother(order, payments) {
    return order.state === OrderState.ON_HOLD && !!order.reviewPaymentId && !within(order.reviewPaymentId, payments);
}

/**
 * Why a charge isn't this order's.
 * @param {Object} order - snapshot
 * @param {Object} charge - API charge
 * @returns {string|null} the problem
 */
function chargeOwnershipProblem(order, charge) {
    if (String(charge.id || '') !== order.chargeId) {
        return 'The API returned a different charge than the one on the order.';
    }
    if (!charge.reference || String(charge.reference) !== order.reference) {
        return 'The charge reference does not match the order.';
    }
    var orderId = charge.metadata ? charge.metadata.order_id : undefined;
    return orderId !== undefined && orderId !== null && String(orderId) === order.id ? null : 'The charge metadata does not name this order.';
}

/**
 * Whether an order with both a server-to-server charge and a session is decided by the charge: it took
 * money that wasn't given back, or the order waits for its funds.
 * @param {Object} order - snapshot
 * @param {Object} charge - API charge
 * @returns {boolean} whether it is
 */
function chargeDecides(order, charge) {
    return awaitsFundsOf(order, order.chargeId)
        || (within(charge.status, TAKEN) && !within(order.chargeId, order.voidedPaymentIds) && chargeOwnershipProblem(order, charge) === null);
}

/**
 * What was captured of a hold, in minor units, or null when the API doesn't say.
 * @param {Object} hold - API hold
 * @returns {number|null} the amount
 */
function capturedAmount(hold) {
    var captured = null;
    paymentActions.itemsOf(hold.charges).forEach(function (charge) {
        if (charge.amount !== undefined && charge.amount !== null && within(charge.status || 'succeeded', ['succeeded', 'pending'])) {
            captured = (captured || 0) + parseInt(charge.amount, 10);
        }
    });
    return captured;
}

/**
 * A charge that must not mark an order paid as it is: disputed, or refunded before the order was confirmed.
 * @param {Object} charge - API charge
 * @returns {string|null} the problem
 */
function chargeProblem(charge) {
    if (charge.disputed) {
        return DISPUTED;
    }
    if (charge.refunded || (charge.amount_refunded && parseInt(charge.amount_refunded, 10) > 0)) {
        return 'The payment was refunded at Pay.com before the order was confirmed. Check before fulfilling.';
    }
    return null;
}

/**
 * "12.50 USD" for messages.
 * @param {number} amount - minor units
 * @param {string} currency - ISO 4217
 * @returns {string} text
 */
function amountText(amount, currency) {
    return money.fromMinorUnits(Math.max(0, amount), currency || 'usd') + ' ' + String(currency || '').toUpperCase();
}

/**
 * @constructor
 * @param {Object} client - the API client
 * @param {Object} orders - the platform's OrderGateway
 * @param {Object} lock - synchronized(key, fn)
 * @param {Object} logger - info/warning/error
 */
function Finalizer(client, orders, lock, logger) {
    this.client = client;
    this.orders = orders;
    this.lock = lock;
    this.logger = logger;
}

// trigger: return_url, webhook, reconciler… for the logs. sessionId: the session a webhook is about. When
// the order has moved on to another one, a payment on this one is still taken for the order, or given back
// when it has one already.
Finalizer.prototype.finalize = function (snapshot, trigger, sessionId) {
    var self = this;
    if (!hasSession(snapshot) && !hasCharge(snapshot) && !sessionId) {
        return result(Outcome.NO_SESSION, 'The order has no Pay.com payment session.');
    }
    return this.lock.synchronized('finalize-' + snapshot.id, function () {
        var order = self.orders.reload(snapshot);
        if (sessionId && sessionId !== order.sessionId) {
            var earlier = self.finalizeEarlierSession(order, sessionId, trigger);
            if (earlier !== null) {
                return earlier;
            }
        }
        if (!hasSession(order)) {
            return self.finalizeCharge(order, trigger);
        }
        if (hasCharge(order)) {
            var charge = self.client.getCharge(order.chargeId);
            if (chargeDecides(order, charge)) {
                var decided = self.decideCharge(order, charge);
                self.log(order, trigger, decided, { charge_id: order.chargeId });
                // The session may have taken a payment too, which is then a second one.
                var again = self.finalizeEarlierSession(self.orders.reload(order), order.sessionId, trigger);
                return again !== null && !within(again.outcome, [Outcome.ALREADY_FINAL, Outcome.PENDING, Outcome.FAILED]) ? again : decided;
            }
        }
        return self.finalizeSession(order, trigger);
    });
};

Finalizer.prototype.log = function (order, trigger, decided, context) {
    var fields = { order_id: order.id };
    Object.keys(context).forEach(function (key) {
        fields[key] = context[key];
    });
    fields.trigger = trigger;
    fields.outcome = decided.outcome;
    this.logger.info('Pay.com finalize', fields);
};

// Reads a session; null when Pay.com doesn't know it.
Finalizer.prototype.sessionAt = function (sessionId) {
    try {
        return this.client.getPaymentSession(sessionId);
    } catch (e) {
        if (e instanceof errors.ApiError && e.httpStatus === 404) {
            return null;
        }
        throw e;
    }
};

// Runs inside the lock.
Finalizer.prototype.finalizeSession = function (order, trigger) {
    var session = this.sessionAt(order.sessionId);
    if (session === null) {
        // Pay.com stops showing a session whose payment ended in an error. A key of another account reads
        // the same, so this is no reason to fail the order.
        return result(within(order.state, OrderState.SETTLED) ? Outcome.ALREADY_FINAL : Outcome.PENDING, 'Pay.com does not know the payment session.');
    }
    var decided = this.decide(order, session);
    this.log(order, trigger, decided, { session_id: session.id, session_status: session.status });
    return decided;
};

// A payment on a session the order doesn't wait for: one it had before (the shopper left a payment
// unfinished at their bank, came back and got another session), or the session of an order that a
// server-to-server charge paid. Null when nothing was paid on it, or it isn't this order's. Once this
// payment is the order's, the session the order waited for is ended, unless keepCurrent. Runs inside the
// lock.
Finalizer.prototype.finalizeEarlierSession = function (order, sessionId, trigger, keepCurrent) {
    var session = this.sessionAt(sessionId);
    if (session === null) {
        return null;
    }
    var waitsFor = order.sessionId;
    var on = {};
    Object.keys(order).forEach(function (key) {
        on[key] = order[key];
    });
    on.sessionId = sessionId;
    if (!session.paymentId()) {
        return null;
    }
    var problem = this.ownershipProblem(on, session);
    if (problem !== null) {
        this.logger.error('Pay.com payment on another session does not belong to the order', {
            order_id: order.id, session_id: sessionId, payment_id: session.paymentId(), problem: problem
        });
        return null;
    }
    // Its key's environment, for an order that takes this payment (orderGateway.js).
    session.where = this.client.where;
    var decided = this.decide(on, session);
    this.log(on, trigger, decided, { session_id: session.id, session_status: session.status, current_session_id: waitsFor });
    if (!keepCurrent && waitsFor && waitsFor !== sessionId && within(decided.outcome, [Outcome.PAID, Outcome.AUTHORIZED, Outcome.PROCESSING, Outcome.NEEDS_REVIEW])) {
        this.endCurrent(order, waitsFor, trigger);
    }
    return decided;
};

// The order has its payment: nobody should pay again on the session it waited for.
Finalizer.prototype.endCurrent = function (order, sessionId, trigger) {
    try {
        this.client.blockPaymentSession(sessionId);
    } catch (e) {
        if (!(e instanceof errors.ApiError) || !e.isSessionAlreadyProcessed()) {
            this.logger.warning('Pay.com session of a paid order could not be blocked', { order_id: order.id, session_id: sessionId });
            return;
        }
        // Paid as well: that one is the second payment, and its webhook may never come.
        this.finalizeEarlierSession(this.orders.reload(order), sessionId, trigger, true);
    }
};

Finalizer.prototype.finalizeCharge = function (order, trigger) {
    if (!hasCharge(order)) {
        return result(Outcome.NO_SESSION, 'The order has no Pay.com payment session.');
    }
    var charge = this.client.getCharge(order.chargeId);
    var decided = this.decideCharge(order, charge);
    this.log(order, trigger, decided, { charge_id: order.chargeId, charge_status: charge.status ? String(charge.status) : '' });
    return decided;
};

Finalizer.prototype.decideCharge = function (order, charge) {
    var chargeId = charge.id ? String(charge.id) : '';
    var problem = chargeOwnershipProblem(order, charge);
    if (problem !== null) {
        this.logger.error('Pay.com charge does not belong to the order', { order_id: order.id, charge_id: chargeId, problem: problem });
        return result(Outcome.REJECTED, problem);
    }
    if (within(chargeId, order.voidedPaymentIds)) {
        return result(Outcome.VOIDED, 'This payment was already voided.', chargeId);
    }
    var status = charge.status ? String(charge.status) : '';
    if (within(status, ['failed', 'blocked', 'requires_authentication', 'requires_confirmation'])) {
        var reason;
        if (status === 'requires_authentication') {
            reason = 'The bank asked the customer to authenticate the payment.';
        } else if (charge.failure_message) {
            reason = redact.text(String(charge.failure_message));
        } else {
            reason = 'The charge ' + (status === 'blocked' ? 'was blocked.' : 'failed.');
        }
        if (order.state === OrderState.PENDING || awaitsFundsOf(order, chargeId)) {
            this.orders.markFailed(order, reason);
            return result(Outcome.FAILED, reason, chargeId);
        }
        return result(within(order.state, OrderState.SETTLED) ? Outcome.ALREADY_FINAL : Outcome.FAILED, 'The charge ' + status + '; the order is ' + order.state + '.', chargeId);
    }
    if (!within(status, TAKEN)) {
        return result(Outcome.PENDING, 'Charge status is "' + status + '".', chargeId);
    }
    if (closedAfterPaying(order, chargeId)) {
        return result(Outcome.ALREADY_FINAL, 'The order was paid, then ' + order.state + '.', chargeId);
    }
    var held = heldByAPerson(order, chargeId, chargeId);
    if (held !== null) {
        return held;
    }
    if (order.state === OrderState.PAID && order.paymentId === chargeId) {
        return this.paidAlready(order, chargeId, charge);
    }
    var settledWithOther = (within(order.state, OrderState.SETTLED) && order.paymentId !== chargeId) || reviewsAnother(order, [chargeId]);
    var current = order;
    if (within(order.state, OrderState.CLOSED) || settledWithOther) {
        var late = this.late(order, null, chargeId, settledWithOther);
        if (late.outcome) {
            return late;
        }
        current = late;
    }
    var amount = charge.amount === undefined ? -1 : parseInt(charge.amount, 10);
    var currency = charge.currency ? String(charge.currency).toLowerCase() : '';
    if (amount !== current.amount || currency !== current.currency) {
        return this.review(current, 'Charged ' + amountText(amount, currency || current.currency) + ' but the order total is ' + amountText(current.amount, current.currency) + '. Check before fulfilling.', chargeId);
    }
    return this.settleChargeStatus(current, null, chargeId, charge);
};

Finalizer.prototype.decide = function (order, session) {
    var ownership = this.ownershipProblem(order, session);
    if (ownership !== null) {
        this.logger.error('Pay.com session does not belong to the order', { order_id: order.id, session_id: session.id, problem: ownership });
        return result(Outcome.REJECTED, ownership);
    }
    if (session.status === 'open') {
        return within(order.state, [OrderState.PAID, OrderState.AUTHORIZED])
            ? result(Outcome.ALREADY_FINAL, 'The order is already ' + order.state + '.', order.paymentId)
            : result(Outcome.PENDING, 'The payment has not completed yet.');
    }
    if (session.hasFailed()) {
        // The order's own payment was waiting for its funds, and they didn't come.
        var fundsFailed = order.state === OrderState.PROCESSING && !!order.paymentId;
        if (order.state === OrderState.PENDING || fundsFailed) {
            var reason = redact.text(session.failureReason || (session.expiredUnused() ? 'The time to pay ran out.' : 'The payment failed.'));
            this.orders.markFailed(order, reason);
            return result(Outcome.FAILED, reason);
        }
        return result(within(order.state, OrderState.SETTLED) ? Outcome.ALREADY_FINAL : Outcome.FAILED, 'The session failed; the order is ' + order.state + '.');
    }
    var partly = session.status === 'completed_partially';
    if (session.status !== 'completed' && !partly) {
        // Between two steps, or waiting for the shopper: nothing is decided yet.
        return result(Outcome.PENDING, 'Session status is "' + session.status + '".');
    }
    var paymentId = session.paymentId();
    if (!paymentId) {
        return result(Outcome.PENDING, 'The session completed but has no charge or hold yet.');
    }
    if (within(paymentId, order.voidedPaymentIds)) {
        return result(Outcome.VOIDED, 'This payment was already voided.', paymentId);
    }
    if (partly && this.client.awaitsPartialApproval(session)) {
        return result(Outcome.PENDING, 'The shopper is asked whether to pay the part that was approved.', paymentId);
    }
    // The order's own hold, captured since: the session may name the capture's charge as well as the
    // hold. That is the same payment, never a second one.
    var sameHold = !!session.holdId && order.paymentId === session.holdId;
    if (closedAfterPaying(order, sameHold ? session.holdId : paymentId)) {
        return result(Outcome.ALREADY_FINAL, 'The order was paid, then ' + order.state + '.', paymentId);
    }
    var held = heldByAPerson(order, paymentId, sameHold ? session.holdId : paymentId);
    if (held !== null) {
        return held;
    }
    // A completed payment for an order that was cancelled or failed meanwhile, or a second payment for
    // an order already paid (another payment method, or by hand): give the money back.
    var settledWithOther = (within(order.state, OrderState.SETTLED) && order.paymentId !== paymentId && !sameHold)
        || reviewsAnother(order, [session.chargeId, session.holdId]);
    var current = order;
    if (within(order.state, OrderState.CLOSED) || settledWithOther) {
        var late = this.late(order, session, paymentId, settledWithOther);
        if (late.outcome) {
            return late;
        }
        current = late;
    }
    // The order has this payment already: its amount was checked then, or the merchant accepted it as it
    // is. A total they edited since is not a mismatch.
    var recorded = within(current.state, OrderState.SETTLED) && (sameHold || current.paymentId === paymentId);
    if (partly && !recorded) {
        return this.review(current, PARTLY_APPROVED, paymentId);
    }
    if (!recorded && (session.amount !== current.amount || session.currency !== current.currency)) {
        return this.review(current, 'Paid ' + amountText(session.amount, session.currency) + ' but the order total is ' + amountText(current.amount, current.currency) + '. Check before fulfilling.', paymentId);
    }
    return session.holdId
        ? this.settleHold(current, session, session.holdId)
        : this.settleCharge(current, session, session.chargeId);
};

Finalizer.prototype.settleCharge = function (order, session, chargeId) {
    var charge = this.client.getCharge(chargeId);
    if (order.state === OrderState.PAID && order.paymentId === chargeId) {
        return this.paidAlready(order, chargeId, charge);
    }
    return this.settleChargeStatus(order, session, chargeId, charge);
};

// The amount was checked when the order was paid: a total the merchant edited since is not a mismatch. A
// dispute opened since puts it on hold; refunds are the platform's to record.
Finalizer.prototype.paidAlready = function (order, chargeId, charge) {
    return charge.disputed && order.reviewPaymentId !== chargeId
        ? this.review(order, DISPUTED, chargeId)
        : result(Outcome.ALREADY_FINAL, 'The order is already paid.', chargeId);
};

Finalizer.prototype.review = function (order, reason, paymentId) {
    if (order.state !== OrderState.ON_HOLD || order.reviewPaymentId !== paymentId) {
        this.orders.markNeedsReview(order, reason, paymentId);
    }
    return result(Outcome.NEEDS_REVIEW, reason, paymentId);
};

Finalizer.prototype.settleChargeStatus = function (order, session, chargeId, charge) {
    var status = charge.status ? String(charge.status) : '';
    var problem = within(status, TAKEN) ? chargeProblem(charge) : null;
    if (problem !== null) {
        return this.review(order, problem, chargeId);
    }
    switch (status) {
        case 'succeeded':
            this.orders.markPaid(order, chargeId, session);
            return result(Outcome.PAID, 'Payment captured.', chargeId);
        case 'pending':
            if (order.state === OrderState.PROCESSING && order.paymentId === chargeId) {
                return result(Outcome.ALREADY_FINAL, 'Still waiting for the funds.', chargeId);
            }
            this.orders.markProcessing(order, chargeId, session);
            return result(Outcome.PROCESSING, 'Waiting for the funds to clear.', chargeId);
        case 'failed':
            if (order.state === OrderState.PENDING || awaitsFundsOf(order, chargeId)) {
                this.orders.markFailed(order, 'The charge failed.');
            }
            return result(Outcome.FAILED, 'The charge failed.', chargeId);
        case 'succeeded_partially':
            return this.review(order, PARTLY_APPROVED, chargeId);
        default:
            return result(Outcome.PENDING, 'Charge status is "' + status + '".', chargeId);
    }
};

Finalizer.prototype.settleHold = function (order, session, holdId) {
    var hold = this.client.getHold(holdId);
    var status = hold.status ? String(hold.status) : '';
    // An authorization that expired is cancelled by Pay.com but keeps requires_capture; canceled tells.
    var expired = status === 'expired'
        || (!!hold.canceled && within(status, ['requires_capture', '']))
        || hold.cancellation_reason === 'hold_on_funds_expired';
    if (expired) {
        if (order.state === OrderState.PENDING || order.state === OrderState.AUTHORIZED) {
            this.orders.markFailed(order, 'The authorization expired before it was captured.');
        }
        return result(Outcome.FAILED, 'The authorization expired.', holdId);
    }
    switch (status) {
        case 'requires_capture':
            if (within(order.state, [OrderState.AUTHORIZED, OrderState.PAID]) && order.paymentId === holdId) {
                return result(Outcome.ALREADY_FINAL, 'The order is already ' + order.state + '.', holdId);
            }
            this.orders.markAuthorized(order, holdId, session);
            return result(Outcome.AUTHORIZED, 'Funds held; capture on fulfilment.', holdId);
        case 'succeeded':
            if (order.state === OrderState.PAID && order.paymentId === holdId) {
                return result(Outcome.ALREADY_FINAL, 'The order is already paid.', holdId);
            }
            var captured = capturedAmount(hold);
            // The whole of a hold the order has: the merchant may have accepted it at another amount.
            var wholeHold = order.state === OrderState.AUTHORIZED && order.paymentId === holdId && captured === session.amount;
            if (captured !== null && captured !== order.amount && !wholeHold) {
                return this.review(order, 'Captured ' + amountText(captured, session.currency) + ' but the order total is ' + amountText(order.amount, order.currency) + '. Check before fulfilling.', holdId);
            }
            if (paymentActions.itemsOf(hold.charges).some(function (charge) { return !!charge.disputed; })) {
                return this.review(order, DISPUTED, holdId);
            }
            this.orders.markPaid(order, holdId, session);
            return result(Outcome.PAID, 'Hold captured.', holdId);
        case 'canceled':
        case 'failed':
            if (order.state === OrderState.PENDING || order.state === OrderState.AUTHORIZED) {
                this.orders.markFailed(order, 'The hold was ' + status + '.');
            }
            return result(Outcome.FAILED, 'The hold was ' + status + '.', holdId);
        default:
            return result(Outcome.PENDING, 'Hold status is "' + status + '".', holdId);
    }
};

// A completed payment for a closed order, or a second payment for a settled one. A failed or
// cancelled order's own payment goes to the platform's latePayment() policy; anything else is given back.
// Returns a result, or the reopened order to settle.
Finalizer.prototype.late = function (order, session, paymentId, settledWithOther) {
    var decision = LatePayment.VOID;
    if (!settledWithOther && typeof this.orders.latePayment === 'function' && within(order.state, [OrderState.FAILED, OrderState.CANCELLED])) {
        decision = this.orders.latePayment(order, paymentId);
    }
    if (decision === LatePayment.REOPEN) {
        var reopened = this.orders.reload(order);
        if (reopened.state === OrderState.PENDING) {
            this.logger.info('Pay.com late payment reopened the order', { order_id: order.id, payment_id: paymentId, order_state: order.state });
            return reopened;
        }
        // Said reopened, but isn't: never keep the money silently.
        decision = LatePayment.REVIEW;
    }
    if (decision === LatePayment.REVIEW) {
        var reason = 'Pay.com payment ' + paymentId + ' completed after the order was ' + order.state + '. Check it, then reopen the order or refund the payment.';
        this.orders.markNeedsReview(order, reason, paymentId);
        this.logger.warning('Pay.com late payment kept for review', { order_id: order.id, payment_id: paymentId, order_state: order.state });
        return result(Outcome.NEEDS_REVIEW, reason, paymentId);
    }
    return this.voidPayment(order, session, paymentId);
};

Finalizer.prototype.voidPayment = function (order, session, paymentId) {
    var isHold = !!session && !!session.holdId && !session.chargeId;
    var why = within(order.state, OrderState.CLOSED)
        ? 'the order was already ' + order.state
        : 'the order was already paid with ' + (order.paymentId || 'another payment method');
    var note;
    try {
        note = isHold ? this.cancelHold(paymentId, why) : this.refundCharge(order, paymentId, why);
    } catch (e) {
        if (e instanceof errors.UnknownOutcome) {
            return this.notGivenBack(order, 'Pay.com payment ' + paymentId + ' must be given back because ' + why + ', but Pay.com could not confirm the refund.'
                + ' Check it in the Pay.com dashboard, and refund it there if needed.', paymentId);
        }
        if (!(e instanceof errors.ApiError) || e.isRetryable()) {
            // The next webhook or reconciler run tries again.
            throw e;
        }
        return this.notGivenBack(order, 'Pay.com payment ' + paymentId + ' must be given back because ' + why + ', but Pay.com refused: '
            + redact.text(e.message).replace(/\.+$/, '') + '. Refund it in the Pay.com dashboard.', paymentId);
    }
    this.orders.recordVoid(order, paymentId, note);
    this.logger.warning('Pay.com payment voided', { order_id: order.id, payment_id: paymentId, order_state: order.state });
    return result(Outcome.VOIDED, note, paymentId);
};

// A person has to give it back.
Finalizer.prototype.notGivenBack = function (order, reason, paymentId) {
    if (!reviewsAnother(order, [paymentId])) {
        return this.review(order, reason, paymentId);
    }
    // The order waits for a decision on its first payment, which must stay the one they decide on.
    this.orders.recordVoid(order, paymentId, reason);
    return result(Outcome.NEEDS_REVIEW, reason, paymentId);
};

Finalizer.prototype.cancelHold = function (holdId, why) {
    paymentActions.cancel(this.client, holdId, 'void-' + holdId);
    return 'Cancelled Pay.com hold ' + holdId + ' because ' + why + '.';
};

// Throws an ApiError when it can't be refunded, unless someone refunded it already.
Finalizer.prototype.refundCharge = function (order, chargeId, why) {
    var refund;
    try {
        refund = paymentActions.refund(this.client, chargeId, null, 'void-' + order.reference, 'void-' + chargeId, { order_id: order.id, reason: 'late_or_duplicate_payment' });
    } catch (e) {
        if (!(e instanceof errors.ApiError) || e.isRetryable() || !this.client.getCharge(chargeId).refunded) {
            throw e;
        }
        return 'Pay.com charge ' + chargeId + ' was refunded already; it had to be, because ' + why + '.';
    }
    return paymentActions.isPending(refund)
        ? 'Refunding Pay.com charge ' + chargeId + ' because ' + why + '. The refund is pending at the bank.'
        : 'Refunded Pay.com charge ' + chargeId + ' because ' + why + '.';
};

Finalizer.prototype.ownershipProblem = function (order, session) {
    if (session.id !== order.sessionId) {
        return 'The API returned a different session than the one on the order.';
    }
    if (!session.reference || session.reference !== order.reference) {
        return 'The session reference does not match the order.';
    }
    var metadataOrderId = session.metadata ? session.metadata.order_id : undefined;
    if (metadataOrderId === undefined || metadataOrderId === null || String(metadataOrderId) !== order.id) {
        return 'The session metadata does not name this order.';
    }
    // Webhooks reach every shop on the account, and two of them (a site's staging instance, say) can use
    // the same order numbers.
    var uuid = session.metadata.order_uuid;
    if (uuid && order.uuid && String(uuid) !== order.uuid) {
        return 'The session is for an order of another shop.';
    }
    return null;
};

module.exports = Finalizer;
module.exports.result = result;
