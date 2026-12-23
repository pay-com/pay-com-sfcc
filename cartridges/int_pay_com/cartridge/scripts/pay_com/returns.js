'use strict';

/**
 * PayDotCom-Return: where the shopper lands after paying (3DS, a provider's page, or straight from the
 * SDK). The token in the URL is the only thing that names the order (its hash is on the order); query
 * parameters say nothing about the payment. The Finalizer reads the API and decides:
 *
 * - paid, authorized, processing, already final, held for review: the confirmation page;
 * - still open: wait a moment (the page reloads, up to WAIT_ROUNDS), then the order is left (session
 *   blocked, order failed, basket back) and the shopper is back at the payment step. A payment the bank
 *   is still processing (for days, for a bank debit) keeps the order: the shopper sees that it was
 *   received and that there is nothing more to pay;
 * - failed: back to the payment step with the basket (the Finalizer failed the order with reopen);
 * - voided, rejected, unknown token: back to the cart.
 *
 * Refreshing the page is harmless: a settled order goes straight to its confirmation.
 */

var Order = require('dw/order/Order');
var Transaction = require('dw/system/Transaction');
var app = require('*/cartridge/scripts/pay_com/app');
var errors = require('*/cartridge/scripts/pay_com/errors');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var states = require('*/cartridge/scripts/pay_com/states');
var util = require('*/cartridge/scripts/pay_com/util');

var WAIT_ROUNDS = 3;
var Outcome = states.Outcome;

/**
 * The order a return token names.
 * @param {string} token - from the URL
 * @returns {dw.order.Order|null} order
 */
function orderFor(token) {
    if (!token || !/^[A-Za-z0-9_-]{20,80}$/.test(String(token))) {
        return null;
    }
    var hash = util.sha256Hex(String(token));
    var orderNo = orderIndex.byTokenHash(hash);
    var order = orderIndex.order(orderNo);
    if (!order || !order.custom.pay_com_return_token_hash || !util.constantTimeEquals(order.custom.pay_com_return_token_hash, hash)) {
        return null;
    }
    return order;
}

/**
 * Whether the order can show its confirmation.
 * @param {dw.order.Order} order - order
 * @returns {boolean} whether it is placed or held with a payment
 */
function confirmable(order) {
    var status = util.enumValue(order.status);
    var state = order.custom.pay_com_payment_state || '';
    return [Order.ORDER_STATUS_NEW, Order.ORDER_STATUS_OPEN, Order.ORDER_STATUS_COMPLETED].indexOf(status) !== -1
        || (status === Order.ORDER_STATUS_CREATED && state === 'review');
}

/**
 * Decides where the shopper goes.
 * @param {string} token - return token
 * @param {number} round - how many times the page waited already
 * @returns {Object} {action, order, message}: action is confirm, wait, payment or cart. A confirm with a
 *     message is an order whose payment is still being processed
 */
function handle(token, round) {
    var order = orderFor(token);
    if (!order) {
        return { action: 'cart', order: null, message: messages.text('order.unknown') };
    }
    var settled = ['paid', 'authorized', 'processing', 'review'].indexOf(order.custom.pay_com_payment_state || '') !== -1;
    if (settled && order.custom.pay_com_return_seen && confirmable(order)) {
        // A refresh or a second tab: nothing to read again.
        return { action: 'confirm', order: order, message: null };
    }
    var result;
    try {
        result = app.finalize(order, 'return_url');
    } catch (e) {
        if (e instanceof errors.LockNotAcquired || e instanceof errors.TransportError || (e instanceof errors.ApiError && e.isRetryable())) {
            return { action: 'wait', order: order, message: null };
        }
        logger.error('Pay.com return failed', { order_id: order.orderNo, error: e });
        return { action: 'wait', order: order, message: null };
    }
    var fresh = orderIndex.order(order.orderNo);
    if (result.isSuccessful() || result.outcome === Outcome.NEEDS_REVIEW) {
        Transaction.wrap(function () {
            fresh.custom.pay_com_return_seen = true;
        });
        sessions.forgetCart();
        return { action: confirmable(fresh) ? 'confirm' : 'wait', order: fresh, message: null };
    }
    if (result.outcome === Outcome.PENDING) {
        if (round < WAIT_ROUNDS && !fresh.custom.pay_com_in_progress_since) {
            return { action: 'wait', order: fresh, message: null };
        }
        var left;
        try {
            left = sessions.abandon(fresh, true);
        } catch (e) {
            logger.warning('Pay.com could not tell whether an order is being paid', { order_id: order.orderNo, error: e });
            return { action: 'wait', order: fresh, message: null };
        }
        if (left.inProgress) {
            sessions.forgetCart();
            return { action: 'confirm', order: fresh, message: messages.text('payment.processing') };
        }
        if (!left.left) {
            // It settled meanwhile.
            if (left.result && (left.result.isSuccessful() || left.result.outcome === Outcome.NEEDS_REVIEW)) {
                return { action: 'confirm', order: orderIndex.order(order.orderNo), message: null };
            }
            return { action: 'wait', order: fresh, message: null };
        }
        // Blocking the session doesn't stop a payment the shopper made a moment ago at their bank or wallet.
        var declined = left.result && left.result.outcome === Outcome.FAILED;
        return { action: 'payment', order: fresh, message: messages.text(declined ? 'payment.declined' : 'payment.notreceived') };
    }
    if (result.outcome === Outcome.FAILED) {
        if (session.privacy[sessions.PENDING_ORDER] === String(order.orderNo)) {
            sessions.store(sessions.CART, null);
            session.privacy[sessions.PENDING_ORDER] = null;
        }
        return { action: 'payment', order: fresh, message: messages.text('payment.declined') };
    }
    if (result.outcome === Outcome.VOIDED) {
        return { action: 'cart', order: fresh, message: messages.text('payment.refunded') };
    }
    return { action: 'cart', order: fresh, message: messages.text('payment.unconfirmed') };
}

module.exports = {
    WAIT_ROUNDS: WAIT_ROUNDS,
    orderFor: orderFor,
    confirmable: confirmable,
    handle: handle
};
