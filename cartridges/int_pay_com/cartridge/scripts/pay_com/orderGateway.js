'use strict';

/**
 * The Finalizer's OrderGateway over B2C Commerce orders, and its LatePaymentPolicy. Every mark* is
 * safe to repeat. The mapping of each outcome to order, payment, confirmation and export status is in
 * the platform README ("Finalizer outcomes on B2C Commerce").
 */

var HookMgr = require('dw/system/HookMgr');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var PaymentMgr = require('dw/order/PaymentMgr');
var PaymentTransaction = require('dw/order/PaymentTransaction');
var Status = require('dw/system/Status');
var Transaction = require('dw/system/Transaction');
var config = require('*/cartridge/scripts/pay_com/config');
var logger = require('*/cartridge/scripts/pay_com/logger');
var money = require('*/cartridge/scripts/pay_com/money');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var redact = require('*/cartridge/scripts/pay_com/redact');
var states = require('*/cartridge/scripts/pay_com/states');
var util = require('*/cartridge/scripts/pay_com/util');

var OrderState = states.OrderState;
var METHOD_ID = 'PAY_COM';
var CONFIRMED_HOOK = 'app.pay_com.order.confirmed';
var NOTE_SUBJECT = 'Pay.com';

/** How long the reconciler watches a payment the bank is still processing: a bank debit can take two weeks. */
var PROGRESS_DAYS = 14;

/** Orders being cancelled by a person right now: a payment found meanwhile is refunded, never used to reopen. */
var cancelling = {};

/**
 * The order's Pay.com payment instrument.
 * @param {dw.order.LineItemCtnr} ctnr - order or basket
 * @returns {dw.order.PaymentInstrument|null} instrument
 */
function instrument(ctnr) {
    var found = util.toArray(ctnr.getPaymentInstruments(METHOD_ID));
    return found.length ? found[0] : null;
}

/**
 * The amount the Pay.com instrument pays (the order total, less gift certificates), in minor units.
 * @param {dw.order.LineItemCtnr} ctnr - order or basket
 * @returns {number} minor units
 */
function amountOf(ctnr) {
    var pi = instrument(ctnr);
    var amount = pi && pi.paymentTransaction && pi.paymentTransaction.amount && pi.paymentTransaction.amount.available !== false
        ? pi.paymentTransaction.amount
        : ctnr.totalGrossPrice;
    return money.ofMoney(amount);
}

/**
 * B2C Commerce order -> core OrderState (README table).
 * @param {dw.order.Order} order - order
 * @returns {string} OrderState
 */
function stateOf(order) {
    var status = util.enumValue(order.status);
    var paymentState = order.custom.pay_com_payment_state || '';
    if (status === Order.ORDER_STATUS_FAILED) {
        return OrderState.FAILED;
    }
    if (status === Order.ORDER_STATUS_CANCELLED) {
        return paymentState === 'refunded' ? OrderState.REFUNDED : OrderState.CANCELLED;
    }
    // Past that, the payment's own state decides, whatever status the order was given since.
    switch (paymentState) {
        case 'paid':
            return OrderState.PAID;
        case 'authorized':
            return OrderState.AUTHORIZED;
        case 'processing':
            return OrderState.PROCESSING;
        case 'review':
            return OrderState.ON_HOLD;
        case 'refunded':
            return OrderState.REFUNDED;
        case 'failed':
            return status === Order.ORDER_STATUS_CREATED ? OrderState.PENDING : OrderState.CANCELLED;
        default:
            return OrderState.PENDING;
    }
}

/**
 * The JSON list in a text attribute.
 * @param {string} value - JSON
 * @returns {Array} list
 */
function list(value) {
    var parsed = util.parseJson(value, []);
    return Array.isArray(parsed) ? parsed : [];
}

/**
 * What the Finalizer needs to know about an order, read now.
 * @param {dw.order.Order} order - order
 * @returns {Object} OrderSnapshot
 */
function snapshot(order) {
    return {
        id: String(order.orderNo),
        uuid: String(order.UUID || ''),
        reference: order.custom.pay_com_reference || '',
        amount: amountOf(order),
        currency: String(order.currencyCode).toLowerCase(),
        state: stateOf(order),
        sessionId: order.custom.pay_com_session_id || null,
        paymentId: order.custom.pay_com_payment_id || null,
        voidedPaymentIds: list(order.custom.pay_com_voided_payment_ids),
        chargeId: order.custom.pay_com_charge_id || null,
        customerReference: order.custom.pay_com_customer_reference || null,
        reviewPaymentId: order.custom.pay_com_review_payment_id || null
    };
}

/**
 * The order behind a snapshot.
 * @param {Object} snap - snapshot
 * @returns {dw.order.Order} order
 */
function load(snap) {
    var order = orderIndex.order(snap.id);
    if (!order) {
        throw new Error('Order ' + snap.id + ' not found.');
    }
    return order;
}

/**
 * Adds an order note (redacted).
 * @param {dw.order.Order} order - order
 * @param {string} text - note
 */
function note(order, text) {
    order.addNote(NOTE_SUBJECT, redact.text(text).substring(0, 4000));
}

/**
 * Places a CREATED order: stock and coupons are committed. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @returns {boolean} whether the order is placed now
 */
function place(order) {
    if (util.enumValue(order.status) !== Order.ORDER_STATUS_CREATED) {
        return true;
    }
    var status = OrderMgr.placeOrder(order);
    return !(status && (status.status === Status.ERROR || status.error === true));
}

/**
 * Records the payment on the Pay.com instrument's transaction. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @param {string} paymentId - chrg_… or hld_…
 * @param {string} type - PaymentTransaction type
 * @param {Object|null} session - the session the API returned
 */
function recordTransaction(order, paymentId, type, session) {
    var pi = instrument(order);
    if (!pi) {
        return;
    }
    var transaction = pi.paymentTransaction;
    transaction.setTransactionID(order.custom.pay_com_capture_charge_id || paymentId);
    transaction.setType(type);
    var method = PaymentMgr.getPaymentMethod(METHOD_ID);
    if (method && method.paymentProcessor) {
        transaction.setPaymentProcessor(method.paymentProcessor);
    }
    var details = session && session.raw && session.raw.payment_method_details ? session.raw.payment_method_details : null;
    if (details && details.card) {
        pi.custom.pay_com_card_brand = String(details.card.brand || '');
        pi.custom.pay_com_card_last4 = /^\d{4}$/.test(String(details.card.last4 || '')) ? String(details.card.last4) : '';
        pi.custom.pay_com_wallet = details.card.wallet && details.card.wallet.type ? String(details.card.wallet.type) : '';
    }
}

/**
 * Makes the session a payment came from the order's own: it can be one the order had before its current
 * one. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @param {Object|null} session - the session the API returned
 */
function recordSession(order, session) {
    if (!session || session.id === order.custom.pay_com_session_id) {
        return;
    }
    order.custom.pay_com_session_id = session.id;
    if (session.where) {
        order.custom.pay_com_environment = session.where;
    }
    orderIndex.write(order.orderNo, { sessionId: session.id });
}

/**
 * Whether the shopper bought the same cart again since this order failed and gave it back. A later order
 * that is still unpaid is let go of: this one has the payment.
 * @param {dw.order.Order} order - failed order
 * @returns {boolean} whether a later order has a payment
 */
function boughtAgain(order) {
    var entry = orderIndex.get(order.orderNo);
    if (!entry || !entry.custom.cartKey) {
        return false;
    }
    return orderIndex.laterWithCart(entry).some(function (orderNo) {
        var later = orderIndex.order(orderNo);
        var status = later ? util.enumValue(later.status) : Order.ORDER_STATUS_FAILED;
        if (status === Order.ORDER_STATUS_CREATED) {
            return !require('*/cartridge/scripts/pay_com/sessions').abandon(later, false).left;
        }
        return status !== Order.ORDER_STATUS_FAILED && status !== Order.ORDER_STATUS_CANCELLED;
    });
}

/**
 * Sends the order confirmation once, when the order is first confirmed (paid or authorized), and keeps
 * a card the shopper saved. Outside the order's transaction: a failing email never undoes a payment.
 * @param {dw.order.Order} order - order
 * @param {Object|null} session - the session the API returned
 */
function afterConfirmed(order, session) {
    if (!order.custom.pay_com_email_sent && HookMgr.hasHook(CONFIRMED_HOOK)) {
        try {
            HookMgr.callHook(CONFIRMED_HOOK, 'confirmed', order);
            Transaction.wrap(function () {
                order.custom.pay_com_email_sent = true;
            });
        } catch (e) {
            logger.error('Pay.com order confirmation failed', { order_id: order.orderNo, error: e });
        }
    }
    var method = session && typeof session.savedPaymentMethod === 'function' ? session.savedPaymentMethod() : null;
    if (method) {
        try {
            require('*/cartridge/scripts/pay_com/savedCards').rememberFromOrder(order, method);
        } catch (e) {
            logger.warning('Pay.com could not keep the saved card', { order_id: order.orderNo, error: e });
        }
    }
}

/**
 * Puts a paid order that B2C Commerce refused to place on review. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @param {string} paymentId - the payment
 */
function unplaceable(order, paymentId) {
    order.custom.pay_com_payment_state = 'review';
    order.custom.pay_com_payment_id = paymentId;
    order.custom.pay_com_review_payment_id = paymentId;
    order.custom.pay_com_review_reason = 'Paid, but B2C Commerce could not place the order. Check it, then accept or refund it.';
    note(order, 'Pay.com payment ' + paymentId + ' went through, but the order could not be placed. Check it in Pay.com > Orders.');
    orderIndex.put(order.orderNo, {
        state: 'review', review: true, reviewClosed: false, paymentId: paymentId, watchUntil: null
    });
}

/**
 * Confirms an order whose money is there (paid or authorized), and lets it be exported. One that SFRA's
 * fraud check flagged waits unconfirmed for the merchant, as SFRA leaves it. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 */
function confirm(order) {
    if (order.custom.pay_com_fraud_flag) {
        order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
        note(order, 'The fraud check flagged this order: check it, then confirm it.');
    } else {
        order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
    }
    if (util.enumValue(order.exportStatus) !== Order.EXPORT_STATUS_EXPORTED) {
        order.setExportStatus(Order.EXPORT_STATUS_READY);
    }
}

/**
 * What a settled payment ends: the wait for it, and a review. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 */
function settled(order) {
    order.custom.pay_com_review_payment_id = null;
    order.custom.pay_com_review_reason = null;
    order.custom.pay_com_in_progress_since = null;
}

var gateway = {
    METHOD_ID: METHOD_ID,
    instrument: instrument,
    amountOf: amountOf,
    snapshot: snapshot,
    stateOf: stateOf,
    note: note,

    reload: function (snap) {
        return snapshot(load(snap));
    },

    markPaid: function (snap, paymentId, session) {
        var order = load(snap);
        var placed = true;
        Transaction.wrap(function () {
            recordSession(order, session);
            if (!place(order)) {
                placed = false;
                unplaceable(order, paymentId);
                return;
            }
            order.setPaymentStatus(Order.PAYMENT_STATUS_PAID);
            confirm(order);
            settled(order);
            order.custom.pay_com_payment_id = paymentId;
            order.custom.pay_com_payment_state = 'paid';
            recordTransaction(order, paymentId, PaymentTransaction.TYPE_CAPTURE, session);
            note(order, 'Pay.com payment ' + paymentId + ' succeeded.');
            orderIndex.put(order.orderNo, {
                state: 'paid', paymentId: paymentId, watchUntil: null, review: false
            });
        });
        if (placed) {
            afterConfirmed(order, session);
        }
    },

    markProcessing: function (snap, chargeId, session) {
        var order = load(snap);
        Transaction.wrap(function () {
            recordSession(order, session);
            if (!place(order)) {
                unplaceable(order, chargeId);
                return;
            }
            order.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
            order.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
            order.custom.pay_com_payment_id = chargeId;
            order.custom.pay_com_payment_state = 'processing';
            recordTransaction(order, chargeId, PaymentTransaction.TYPE_CAPTURE, session);
            note(order, 'Pay.com payment ' + chargeId + ' is waiting for the funds to clear. Do not ship yet.');
            orderIndex.put(order.orderNo, {
                state: 'processing', paymentId: chargeId, watchUntil: orderIndex.inDays(PROGRESS_DAYS)
            });
        });
    },

    markAuthorized: function (snap, holdId, session) {
        var order = load(snap);
        var placed = true;
        Transaction.wrap(function () {
            recordSession(order, session);
            if (!place(order)) {
                placed = false;
                unplaceable(order, holdId);
                return;
            }
            order.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
            confirm(order);
            settled(order);
            order.custom.pay_com_payment_id = holdId;
            order.custom.pay_com_payment_state = 'authorized';
            recordTransaction(order, holdId, PaymentTransaction.TYPE_AUTH, session);
            note(order, 'Pay.com authorized ' + holdId + '. Capture it in Pay.com > Orders, or when the order ships.');
            // A hold lasts 7 days by default: watch it a day longer, so an expired one cancels the order.
            orderIndex.put(order.orderNo, {
                state: 'authorized', paymentId: holdId, watchUntil: orderIndex.inDays(8)
            });
        });
        if (placed) {
            afterConfirmed(order, session);
        }
    },

    markFailed: function (snap, reason) {
        var order = load(snap);
        Transaction.wrap(function () {
            var status = util.enumValue(order.status);
            if (status === Order.ORDER_STATUS_CREATED) {
                // The shopper's basket comes back when B2C Commerce can reopen it (in their own session).
                OrderMgr.failOrder(order, true);
            } else if (status === Order.ORDER_STATUS_NEW || status === Order.ORDER_STATUS_OPEN) {
                OrderMgr.cancelOrder(order);
                order.custom.pay_com_payment_state = 'failed';
            }
            order.custom.pay_com_in_progress_since = null;
            note(order, 'Pay.com: ' + reason);
            // Closed orders are watched two more days, for a payment that lands after all.
            orderIndex.put(order.orderNo, { state: 'failed', watchUntil: orderIndex.inDays(2) });
        });
    },

    // paymentId is the payment to check, kept apart from the order's own: until the merchant decides,
    // the Finalizer leaves the order alone.
    markNeedsReview: function (snap, reason, paymentId) {
        var order = load(snap);
        Transaction.wrap(function () {
            if (paymentId) {
                order.custom.pay_com_review_payment_id = paymentId;
            }
            if (order.custom.pay_com_payment_state === 'review') {
                if (order.custom.pay_com_review_reason !== reason) {
                    order.custom.pay_com_review_reason = reason;
                    note(order, reason);
                }
                return;
            }
            var status = util.enumValue(order.status);
            var closed = status === Order.ORDER_STATUS_FAILED || status === Order.ORDER_STATUS_CANCELLED;
            if (status === Order.ORDER_STATUS_CREATED && !place(order)) {
                note(order, 'The order could not be placed for review; it stays unplaced.');
            }
            status = util.enumValue(order.status);
            if (status === Order.ORDER_STATUS_NEW || status === Order.ORDER_STATUS_OPEN || status === Order.ORDER_STATUS_COMPLETED) {
                order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
                if (util.enumValue(order.exportStatus) === Order.EXPORT_STATUS_EXPORTED) {
                    note(order, 'The order was already exported: stop its fulfilment until this is checked.');
                } else {
                    order.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
                }
            }
            order.custom.pay_com_payment_state = 'review';
            order.custom.pay_com_review_reason = reason;
            note(order, 'On hold for review: ' + reason);
            // Cancelling it from now on is a decision (reconciler.js); it wasn't for one closed already.
            orderIndex.put(order.orderNo, {
                state: 'review', review: true, reviewClosed: closed, watchUntil: null
            });
        });
        logger.warning('Pay.com order held for review', { order_id: snap.id });
    },

    recordVoid: function (snap, paymentId, text) {
        var order = load(snap);
        Transaction.wrap(function () {
            var voided = list(order.custom.pay_com_voided_payment_ids);
            if (voided.indexOf(paymentId) === -1) {
                voided.push(paymentId);
            }
            order.custom.pay_com_voided_payment_ids = JSON.stringify(voided);
            if (order.custom.pay_com_payment_state === 'review') {
                // A second payment: whoever decides on the first reads what became of it, or that they
                // have to give it back.
                order.custom.pay_com_review_reason = redact.text([order.custom.pay_com_review_reason, text].filter(Boolean).join(' ')).substring(0, 4000);
            }
            note(order, text);
        });
    },

    // A payment is being processed on the order's session, which still reads "open": noted once, and
    // watched long enough for a bank debit. The order stays as it is: nothing is paid yet.
    markInProgress: function (snap) {
        var order = load(snap);
        if (order.custom.pay_com_in_progress_since) {
            return;
        }
        Transaction.wrap(function () {
            order.custom.pay_com_in_progress_since = new Date();
            note(order, 'A payment for this order is still being processed (a bank payment can take days). The order waits for it.');
            orderIndex.put(order.orderNo, { watchUntil: orderIndex.inDays(PROGRESS_DAYS) });
        });
    },

    addNote: function (snap, text) {
        var order = load(snap);
        Transaction.wrap(function () {
            note(order, text);
        });
    },

    recordCharge: function (snap, chargeId) {
        var order = load(snap);
        Transaction.wrap(function () {
            order.custom.pay_com_charge_id = chargeId;
        });
    },

    // LatePaymentPolicy: a payment on a failed order reopens it when B2C Commerce can reserve its stock
    // again (undoFailOrder); a payment on a cancelled order, or one that can't reopen, is refunded or
    // kept for review (the "Late payments" preference). A person cancelling right now decided: refund. So
    // did a shopper who bought the same cart in a later order.
    latePayment: function (snap, paymentId) {
        var order = load(snap);
        if (order.custom.pay_com_payment_state === 'review') {
            return states.LatePayment.REVIEW;
        }
        var status = util.enumValue(order.status);
        if (status === Order.ORDER_STATUS_FAILED && !cancelling[snap.id]) {
            if (boughtAgain(order)) {
                return states.LatePayment.VOID;
            }
            var reopened = Transaction.wrap(function () {
                var undo = OrderMgr.undoFailOrder(order);
                if (undo && (undo.status === Status.ERROR || undo.error === true)) {
                    return false;
                }
                order.custom.pay_com_payment_state = '';
                note(order, 'Pay.com payment ' + paymentId + ' completed after the order failed. The order is reopened to take it.');
                return true;
            });
            if (reopened) {
                return states.LatePayment.REOPEN;
            }
        }
        return config.latePayment() === 'review' ? states.LatePayment.REVIEW : states.LatePayment.VOID;
    },

    /**
     * Runs fn while a person cancels the order: a payment the Finalizer finds then is refunded.
     * @param {string} orderNo - order number
     * @param {Function} fn - work
     * @returns {*} what fn returns
     */
    whileCancelling: function (orderNo, fn) {
        cancelling[orderNo] = true;
        try {
            return fn();
        } finally {
            delete cancelling[orderNo];
        }
    }
};

module.exports = gateway;
