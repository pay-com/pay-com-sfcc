'use strict';

/**
 * What a merchant does with a Pay.com order from Business Manager (Pay.com > Orders), and capture when
 * the order ships. Each action runs under the order's finalize lock and carries an idempotency key that
 * stays the same when it is tried again (paymentActions.js), so a double click or a retry never captures
 * or refunds twice.
 *
 * - capture: an authorized hold, fully or partly. A capture is a new charge; it becomes the payment
 *   transaction's id and refunds go through it.
 * - void: cancels the hold and the order; an unpaid order's session is blocked first.
 * - refund: online, full or partial, through the capture's charge after a manual capture.
 * - accept / deny: an order held for review. Accept confirms it as it was paid, a partly approved payment
 *   too; deny gives the money back and cancels (or fails) the order. Cancelling the order in Business
 *   Manager's own order page is a deny too: the reconciler finishes it.
 *
 * When Pay.com can't say whether the money moved (UnknownOutcome), nothing is recorded and nothing is
 * repeated: the merchant checks the payment in the Pay.com dashboard.
 */

var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var PaymentTransaction = require('dw/order/PaymentTransaction');
var Status = require('dw/system/Status');
var Transaction = require('dw/system/Transaction');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var errors = require('*/cartridge/scripts/pay_com/errors');
var lock = require('*/cartridge/scripts/pay_com/lock');
var logger = require('*/cartridge/scripts/pay_com/logger');
var money = require('*/cartridge/scripts/pay_com/money');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var paymentActions = require('*/cartridge/scripts/pay_com/paymentActions');
var redact = require('*/cartridge/scripts/pay_com/redact');
var refunds = require('*/cartridge/scripts/pay_com/refunds');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var util = require('*/cartridge/scripts/pay_com/util');

/** For a lost answer: the same action, tried again, is never done twice. */
var NO_ANSWER = 'Pay.com didn\'t answer; try again.';

/**
 * A refused action, with a message safe to show.
 * @constructor
 * @param {string} message - for the merchant
 * @param {boolean} [again] - nothing is decided: the same action can be tried again
 */
function ActionRefused(message, again) {
    this.name = 'ActionRefused';
    this.message = message;
    this.again = !!again;
}
ActionRefused.prototype = Object.create(Error.prototype);

/**
 * What a merchant reads about an error.
 * @param {Error} e - error
 * @returns {Error} an ActionRefused, or the error itself when it isn't Pay.com's
 */
function refusal(e) {
    if (e instanceof errors.LockNotAcquired) {
        return new ActionRefused('The order is being updated right now. Try again in a moment.', true);
    }
    if (e instanceof errors.UnknownOutcome) {
        return new ActionRefused(e.message);
    }
    if (e instanceof errors.TransportError || (e instanceof errors.ApiError && e.isSameKeyRetryable())) {
        return new ActionRefused(NO_ANSWER, true);
    }
    if (e instanceof errors.ApiError) {
        return new ActionRefused('Pay.com refused: ' + redact.text(e.message));
    }
    return e;
}

/**
 * Runs an action under the order's lock and turns API errors into ActionRefused.
 * @param {dw.order.Order} order - order
 * @param {Function} fn - action
 * @returns {*} what fn returns
 */
function guarded(order, fn) {
    try {
        return lock.synchronized('finalize-' + order.orderNo, function () {
            return fn(orderIndex.order(order.orderNo));
        });
    } catch (e) {
        throw refusal(e);
    }
}

/**
 * "12.50 USD".
 * @param {number} minor - minor units
 * @param {dw.order.Order} order - order (currency)
 * @returns {string} text
 */
function shown(minor, order) {
    var currency = String(order.currencyCode).toLowerCase();
    return money.fromMinorUnits(minor, currency) + ' ' + currency.toUpperCase();
}

/**
 * Whether a placed order can be cancelled.
 * @param {dw.order.Order} order - order
 * @returns {boolean} NEW or OPEN
 */
function open(order) {
    var status = util.enumValue(order.status);
    return status === Order.ORDER_STATUS_NEW || status === Order.ORDER_STATUS_OPEN;
}

/**
 * Captures the authorized hold.
 * @param {dw.order.Order} order - order
 * @param {number|null} amount - minor units; null captures it all
 * @returns {string} what happened
 */
function capture(order, amount) {
    return guarded(order, function (fresh) {
        var holdId = String(fresh.custom.pay_com_payment_id || '');
        if (fresh.custom.pay_com_payment_state !== 'authorized' || holdId.indexOf('hld_') !== 0) {
            throw new ActionRefused('Only an authorized payment can be captured.');
        }
        var charge = paymentActions.capture(app.clientFor(fresh), holdId, amount, 'capture-' + holdId + '-' + (amount === null ? 'all' : amount));
        var captured = charge.amount !== undefined ? parseInt(charge.amount, 10) : orderGateway.amountOf(fresh);
        Transaction.wrap(function () {
            fresh.custom.pay_com_capture_charge_id = String(charge.id);
            fresh.custom.pay_com_payment_state = 'paid';
            fresh.setPaymentStatus(Order.PAYMENT_STATUS_PAID);
            var pi = orderGateway.instrument(fresh);
            if (pi) {
                pi.paymentTransaction.setTransactionID(String(charge.id));
                pi.paymentTransaction.setType(PaymentTransaction.TYPE_CAPTURE);
            }
            orderGateway.note(fresh, 'Captured ' + shown(captured, fresh) + ' of hold ' + holdId + ' as charge ' + charge.id + '.');
        });
        orderIndex.put(fresh.orderNo, { state: 'paid', captureChargeId: String(charge.id), watchUntil: null });
        return 'Captured ' + shown(captured, fresh) + '.';
    });
}

/**
 * Fails an order nobody paid, once its session is blocked.
 * @param {dw.order.Order} order - CREATED order
 * @returns {string} what happened
 */
function voidUnpaid(order) {
    var left;
    try {
        left = sessions.abandon(order, false);
    } catch (e) {
        throw refusal(e);
    }
    if (left.inProgress) {
        throw new ActionRefused('A payment for this order is still being processed. Void or refund it once it went through.');
    }
    if (!left.left) {
        throw new ActionRefused('The order was paid meanwhile. Reload it.');
    }
    return 'The order was failed and its Pay.com session blocked.';
}

/**
 * Cancels the hold and the order, or blocks an unpaid order's session and fails it.
 * @param {dw.order.Order} order - order
 * @returns {string} what happened
 */
function voidOrder(order) {
    if (util.enumValue(order.status) === Order.ORDER_STATUS_CREATED) {
        return voidUnpaid(order);
    }
    return guarded(order, function (fresh) {
        var holdId = String(fresh.custom.pay_com_payment_id || '');
        if (fresh.custom.pay_com_payment_state !== 'authorized' || holdId.indexOf('hld_') !== 0) {
            throw new ActionRefused('Only an authorized payment can be voided. Refund a captured one.');
        }
        paymentActions.cancel(app.clientFor(fresh), holdId, 'void-' + holdId);
        Transaction.wrap(function () {
            fresh.custom.pay_com_payment_state = 'voided';
            orderGateway.whileCancelling(fresh.orderNo, function () {
                if (open(fresh)) {
                    OrderMgr.cancelOrder(fresh);
                }
            });
            orderGateway.note(fresh, 'Voided Pay.com hold ' + holdId + '; the order is cancelled.');
        });
        orderIndex.put(fresh.orderNo, { state: 'voided', watchUntil: null });
        return 'The authorization was voided and the order cancelled.';
    });
}

/**
 * Refunds online.
 * @param {dw.order.Order} order - order
 * @param {number|null} amount - minor units; null refunds what is left
 * @returns {string} what happened
 */
function refund(order, amount) {
    return guarded(order, function (fresh) {
        var client = app.clientFor(fresh);
        var chargeId = refunds.chargeOf(fresh, client);
        if (!chargeId || ['paid', 'refunded'].indexOf(fresh.custom.pay_com_payment_state) === -1) {
            throw new ActionRefused('Only a captured payment can be refunded. Void an authorization instead.');
        }
        refunds.settlePending(fresh, client);
        var charge = client.getCharge(chargeId);
        var lost = refunds.recordLost(fresh, client, charge);
        if (lost) {
            // Most likely the one being asked for again.
            return 'Refund ' + lost.id + ' of ' + shown(lost.amount, fresh) + ' was made already, although its answer didn\'t arrive. Nothing more was refunded.';
        }
        var left = refunds.left(fresh, charge);
        var wanted = amount === null ? left : amount;
        if (!(wanted > 0) || wanted > left) {
            throw new ActionRefused('You can refund up to ' + shown(Math.max(0, left), fresh) + '.');
        }
        // A refund whose answer was lost is asked for with the same key again, so the key counts only the
        // refunds this page knows of: not those a webhook recorded meanwhile.
        var key = refunds.keyPrefix(chargeId) + wanted + '-' + refunds.countMade(fresh);
        var made = paymentActions.refund(client, chargeId, wanted, 'refund-' + fresh.custom.pay_com_reference, key, { order_id: String(fresh.orderNo) });
        if (paymentActions.isFailed(made)) {
            throw new ActionRefused('The bank refused the refund.');
        }
        var pending = paymentActions.isPending(made);
        var isNew;
        Transaction.wrap(function () {
            isNew = refunds.record(fresh, wanted, made.id ? String(made.id) : '', 'business_manager', parseInt(charge.amount || 0, 10), pending);
        });
        if (!isNew) {
            return 'Refund ' + made.id + ' of ' + shown(wanted, fresh) + ' was made already: this is the same one.';
        }
        return pending
            ? 'Refund of ' + shown(wanted, fresh) + ' pending at the bank.'
            : 'Refunded ' + shown(wanted, fresh) + '.';
    });
}

/**
 * A payment, from the API, and what it makes of an order.
 * @param {Object} client - client of the order's environment
 * @param {string} id - chrg_… or hld_…
 * @returns {Object} {id, isHold, chargeId, state, disputed}: chargeId is what a refund goes through, state
 *     is authorized, processing, paid, refunded or '' (failed, cancelled, expired)
 */
function paymentAt(client, id) {
    if (id.indexOf('hld_') === 0) {
        var hold = client.getHold(id);
        if (hold.status === 'succeeded') {
            var charge = paymentActions.itemsOf(hold.charges)[0];
            return {
                id: id, isHold: true, chargeId: charge && charge.id ? String(charge.id) : null, state: 'paid', disputed: !!(charge && charge.disputed)
            };
        }
        return {
            id: id, isHold: true, chargeId: null, state: hold.status === 'requires_capture' && !hold.canceled ? 'authorized' : '', disputed: false
        };
    }
    var read = client.getCharge(id);
    var state = '';
    if (read.refunded) {
        state = 'refunded';
    } else if (read.status === 'pending') {
        state = 'processing';
    } else if (read.status === 'succeeded' || read.status === 'succeeded_partially') {
        state = 'paid';
    }
    return {
        id: id, isHold: false, chargeId: id, state: state, disputed: !!read.disputed
    };
}

/**
 * The payments of an order held for review, from the API.
 * @param {dw.order.Order} order - order
 * @param {Object} client - client of the order's environment
 * @returns {Object} {held, own, closedOwn}: the payment to decide on, and the order's own when it is
 *     another one: closedOwn for a failed or cancelled order, which keeps that payment as it is
 */
function reviewedPayments(order, client) {
    var ownId = String(order.custom.pay_com_payment_id || '');
    var heldId = String(order.custom.pay_com_review_payment_id || ownId);
    if (!heldId) {
        // Put on review before the order kept that payment's id.
        heldId = String(client.getPaymentSession(order.custom.pay_com_session_id).paymentId() || '');
    }
    if (!heldId) {
        throw new ActionRefused('Pay.com shows no payment for this order.');
    }
    var status = util.enumValue(order.status);
    var closed = status === Order.ORDER_STATUS_FAILED || status === Order.ORDER_STATUS_CANCELLED;
    var other = ownId && ownId !== heldId ? paymentAt(client, ownId) : null;
    return {
        held: paymentAt(client, heldId),
        own: closed ? null : other,
        closedOwn: closed && other && other.state ? other : null
    };
}

/**
 * Reopens a failed or cancelled order that a reviewed payment pays. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 */
function reopen(order) {
    var status = util.enumValue(order.status);
    var undo = null;
    if (status === Order.ORDER_STATUS_FAILED) {
        undo = OrderMgr.undoFailOrder(order);
    } else if (status === Order.ORDER_STATUS_CANCELLED) {
        undo = OrderMgr.undoCancelOrder(order);
    }
    if (undo && (undo.status === Status.ERROR || undo.error === true)) {
        throw new ActionRefused('B2C Commerce can\'t reopen this order (stock or coupons). Deny the payment to refund it.');
    }
    if (util.enumValue(order.status) === Order.ORDER_STATUS_CREATED) {
        var placed = OrderMgr.placeOrder(order);
        if (placed && (placed.status === Status.ERROR || placed.error === true)) {
            throw new ActionRefused('B2C Commerce can\'t place this order. Deny the payment to refund it.');
        }
    }
}

/**
 * Takes an order off review, with a payment. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @param {Object} payment - paymentAt()
 */
function settle(order, payment) {
    var state = payment.state;
    var taken = state === 'paid' || state === 'refunded';
    order.custom.pay_com_payment_state = state;
    order.custom.pay_com_payment_id = payment.id;
    order.custom.pay_com_review_reason = null;
    order.custom.pay_com_in_progress_since = null;
    if (payment.isHold && payment.chargeId) {
        order.custom.pay_com_capture_charge_id = payment.chargeId;
    }
    order.setPaymentStatus(taken ? Order.PAYMENT_STATUS_PAID : Order.PAYMENT_STATUS_NOTPAID);
    order.setConfirmationStatus(state === 'processing' ? Order.CONFIRMATION_STATUS_NOTCONFIRMED : Order.CONFIRMATION_STATUS_CONFIRMED);
    if (state !== 'processing' && util.enumValue(order.exportStatus) !== Order.EXPORT_STATUS_EXPORTED) {
        order.setExportStatus(Order.EXPORT_STATUS_READY);
    }
    var pi = orderGateway.instrument(order);
    if (pi) {
        pi.paymentTransaction.setTransactionID(payment.chargeId || payment.id);
        pi.paymentTransaction.setType(state === 'authorized' ? PaymentTransaction.TYPE_AUTH : PaymentTransaction.TYPE_CAPTURE);
    }
    var watched = { authorized: 8, processing: 14 }[state];
    orderIndex.put(order.orderNo, {
        state: state, review: false, paymentId: payment.id, watchUntil: watched ? orderIndex.inDays(watched) : null
    });
}

/**
 * Accepts an order held for review: it is confirmed as it was paid. A second payment on an order that
 * has its own stays at Pay.com for the merchant; the order keeps its own.
 * @param {dw.order.Order} order - order
 * @returns {string} what happened
 */
function accept(order) {
    return guarded(order, function (fresh) {
        if (fresh.custom.pay_com_payment_state !== 'review') {
            throw new ActionRefused('The order is not held for review.');
        }
        var payments = reviewedPayments(fresh, app.clientFor(fresh));
        var kept = payments.own || payments.held;
        if (!kept.state || (kept.state === 'refunded' && !payments.own)) {
            throw new ActionRefused('Pay.com has no money for this order any more: payment ' + kept.id + ' was refunded, cancelled or failed. Deny it to close the order.');
        }
        Transaction.wrap(function () {
            reopen(fresh);
            settle(fresh, kept);
            // Kept when a webhook would ask again: for a dispute that is open, or to give back a second
            // payment they keep. Otherwise a dispute opened later has to hold the order again.
            fresh.custom.pay_com_review_payment_id = payments.own || payments.held.disputed ? payments.held.id : null;
            orderGateway.note(fresh, 'Accepted after review in Business Manager: ' + kept.id + ' stays the order\'s payment.'
                + (payments.own ? ' Payment ' + payments.held.id + ' was not refunded.' : ''));
        });
        return 'Accepted.';
    });
}

/**
 * Denies an order held for review: the money goes back and the order is cancelled (or failed). Of an
 * order that has another payment of its own, only the reviewed one goes back.
 * @param {dw.order.Order} order - order
 * @param {boolean} [cancelled] - the merchant cancelled the order instead
 * @returns {string} what happened
 */
function deny(order, cancelled) {
    return guarded(order, function (fresh) {
        if (fresh.custom.pay_com_payment_state !== 'review') {
            throw new ActionRefused('The order is not held for review.');
        }
        var payments = reviewedPayments(fresh, app.clientFor(fresh));
        var held = payments.held;
        var finalizer = app.finalizer(fresh);
        var why = cancelled ? 'the order was cancelled while it waited for review' : 'it was denied after review in Business Manager';
        var text = (cancelled ? 'Cancelled while it waited for review' : 'Denied after review in Business Manager')
            + ': payment ' + held.id + ' has nothing to give back.';
        if (held.state === 'authorized') {
            text = finalizer.cancelHold(held.id, why);
        } else if (held.state === 'paid' || held.state === 'processing') {
            if (!held.chargeId) {
                throw new ActionRefused('Pay.com names no charge for hold ' + held.id + '. Refund it in the Pay.com dashboard, then accept the order.');
            }
            text = finalizer.refundCharge(orderGateway.snapshot(fresh), held.chargeId, why);
        }
        Transaction.wrap(function () {
            var voided = util.parseJson(fresh.custom.pay_com_voided_payment_ids, []);
            [held.id, held.chargeId].forEach(function (id) {
                if (id && voided.indexOf(id) === -1) {
                    voided.push(id);
                }
            });
            fresh.custom.pay_com_voided_payment_ids = JSON.stringify(voided);
            fresh.custom.pay_com_review_payment_id = null;
            orderGateway.note(fresh, text);
            if (payments.own && payments.own.state) {
                settle(fresh, payments.own);
                return;
            }
            var state = payments.closedOwn ? payments.closedOwn.state : 'voided';
            fresh.custom.pay_com_payment_state = state;
            if (util.enumValue(fresh.status) === Order.ORDER_STATUS_CREATED) {
                OrderMgr.failOrder(fresh, false);
            } else if (open(fresh)) {
                orderGateway.whileCancelling(fresh.orderNo, function () {
                    OrderMgr.cancelOrder(fresh);
                });
            }
            // The reconciler releases a hold the order still has.
            orderIndex.put(fresh.orderNo, { state: state, review: false, watchUntil: state === 'authorized' ? orderIndex.inDays(8) : null });
        });
        return payments.own && payments.own.state
            ? 'Denied: payment ' + held.id + ' was given back. The order keeps payment ' + payments.own.id + '.'
            : 'Denied: the payment was given back.';
    });
}

/**
 * The merchant cancelled an order in Business Manager while it waited for review: its payment goes back,
 * as when they deny it. When Pay.com refuses, or can't say, that is noted and not tried again: the order
 * stays in the review list, where it can still be denied.
 * @param {dw.order.Order} order - CANCELLED order
 */
function denyCancelled(order) {
    try {
        deny(order, true);
    } catch (e) {
        if (!(e instanceof ActionRefused) || e.again) {
            throw e;
        }
        Transaction.wrap(function () {
            var reason = 'The order was cancelled while it waited for review, but its payment was not given back: ' + e.message;
            order.custom.pay_com_review_reason = reason;
            orderGateway.note(order, reason);
            orderIndex.put(order.orderNo, { review: false });
        });
    }
}

/**
 * The merchant dealt with a refund that failed at the bank: the order leaves that list.
 * @param {dw.order.Order} order - order
 * @returns {string} what happened
 */
function refundHandled(order) {
    Transaction.wrap(function () {
        orderIndex.put(order.orderNo, { refundFailed: false });
        orderGateway.note(order, 'The failed refund was marked as handled in Business Manager.');
    });
    return 'Marked as handled.';
}

module.exports = {
    ActionRefused: ActionRefused,
    capture: capture,
    voidOrder: voidOrder,
    refund: refund,
    accept: accept,
    deny: deny,
    denyCancelled: denyCancelled,
    refundHandled: refundHandled,

    // Job step: captures authorized orders once their shipping status is SHIPPED, the oldest first and
    // at most limit a run. A failed capture puts the order on review, so nobody ships more of it unpaid, and
    // so does one Pay.com can't tell the outcome of, which must not be repeated; one Pay.com didn't answer
    // is tried again on the next run.
    captureShipped: function (limit) {
        var counts = { captured: 0, failed: 0 };
        if (!config.isConfigured() || !config.captureOnShipment()) {
            return counts;
        }
        orderIndex.allInState('authorized').some(function (orderNo) {
            var order = orderIndex.order(orderNo);
            if (!order || util.enumValue(order.shippingStatus) !== Order.SHIPPING_STATUS_SHIPPED) {
                return false;
            }
            try {
                capture(order, null);
                counts.captured += 1;
            } catch (e) {
                counts.failed += 1;
                logger.error('Pay.com capture on shipment failed', { order_id: orderNo, error: e });
                if (!e.again) {
                    orderGateway.markNeedsReview(orderGateway.snapshot(order), 'Not captured when the order shipped: ' + redact.text(e.message));
                }
            }
            return counts.captured + counts.failed >= limit;
        });
        return counts;
    }
};
