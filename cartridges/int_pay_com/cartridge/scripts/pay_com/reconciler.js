'use strict';

/**
 * The reconciler (job "Pay.com: reconcile orders", every 15 minutes): finalizes what the return page
 * and the webhook both missed, from the PayComOrder index's watch list.
 *
 * - CREATED orders: finalized; one still unpaid after the unpaid timeout is left (session blocked
 *   first, failed only if still unpaid). An order with a payment in progress is kept, and watched for 14
 *   days: a bank debit's session reads "open" until its funds arrive.
 * - Funds-pending (14 days) and authorized orders (8 days: an expired hold cancels the order): finalized
 *   until they settle.
 * - Failed and cancelled orders of the last 2 days: a session that paid after all goes to the late
 *   payment policy; one still open is blocked, and then nothing is left to watch. A hold on an order
 *   cancelled in Business Manager is released.
 * - Orders held for review are left to the merchant. One they cancel in Business Manager meanwhile gets its
 *   payment given back, as when they deny it.
 *
 * Each run starts with the orders it never checked, then the ones it checked longest ago, so a busy shop's
 * orders all get their turn however many are watched.
 */

var Order = require('dw/order/Order');
var Transaction = require('dw/system/Transaction');
var adminActions = require('*/cartridge/scripts/pay_com/adminActions');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var errors = require('*/cartridge/scripts/pay_com/errors');
var logger = require('*/cartridge/scripts/pay_com/logger');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var paymentActions = require('*/cartridge/scripts/pay_com/paymentActions');
var redact = require('*/cartridge/scripts/pay_com/redact');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var states = require('*/cartridge/scripts/pay_com/states');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * Stops watching an order.
 * @param {string} orderNo - order number
 */
function unwatch(orderNo) {
    orderIndex.put(orderNo, { watchUntil: null });
}

/**
 * An order cancelled in Business Manager while authorized: the shopper's funds are released.
 * @param {dw.order.Order} order - order
 */
function releaseHold(order) {
    var holdId = String(order.custom.pay_com_payment_id || '');
    if (holdId.indexOf('hld_') !== 0) {
        unwatch(order.orderNo);
        return;
    }
    var client = app.clientFor(order);
    try {
        paymentActions.cancel(client, holdId, 'release-' + holdId);
    } catch (e) {
        if (!(e instanceof errors.ApiError) || e.isRetryable()) {
            throw e;
        }
        var hold = client.getHold(holdId);
        if (hold.status === 'requires_capture' && !hold.canceled) {
            // The provider refused to release it: tried again on the next run, while the hold is watched.
            var problem = 'The order was cancelled, but Pay.com hold ' + holdId + ' could not be released: ' + redact.text(e.message);
            if (order.custom.pay_com_review_reason !== problem) {
                Transaction.wrap(function () {
                    order.custom.pay_com_review_reason = problem;
                    orderGateway.note(order, problem);
                });
            }
            throw e;
        }
        if (hold.status === 'succeeded') {
            Transaction.wrap(function () {
                order.custom.pay_com_payment_state = 'paid';
                orderGateway.note(order, 'The order was cancelled, but Pay.com hold ' + holdId + ' was captured already. Refund it in Pay.com > Orders if the shopper should not pay.');
            });
            orderIndex.put(order.orderNo, { state: 'paid', watchUntil: null });
            return;
        }
        // Expired: the shopper's funds are free already.
    }
    Transaction.wrap(function () {
        order.custom.pay_com_payment_state = 'released';
        order.custom.pay_com_review_reason = null;
        orderGateway.note(order, 'Pay.com hold ' + holdId + ' released because the order was cancelled.');
    });
    orderIndex.put(order.orderNo, { state: 'released', watchUntil: null });
}

/**
 * Reconciles one order.
 * @param {dw.order.Order} order - order
 * @returns {string} what happened
 */
function reconcile(order) {
    var status = util.enumValue(order.status);
    var state = order.custom.pay_com_payment_state || '';
    if (state === 'review' || state === 'paid' || state === 'refunded') {
        unwatch(order.orderNo);
        return 'settled';
    }
    if (status === Order.ORDER_STATUS_CREATED) {
        var result = app.finalize(order, 'reconciler');
        var ageMinutes = (Date.now() - order.creationDate.getTime()) / 60000;
        // No session: a headless order (SCAPI createOrder) whose storefront never tied one to it.
        var unpaid = result.outcome === states.Outcome.PENDING || result.outcome === states.Outcome.NO_SESSION;
        if (unpaid && ageMinutes >= config.unpaidTimeoutMinutes()) {
            return sessions.abandon(orderIndex.order(order.orderNo), false).left ? 'left' : 'kept';
        }
        return result.outcome;
    }
    if (status === Order.ORDER_STATUS_FAILED || status === Order.ORDER_STATUS_CANCELLED) {
        if (status === Order.ORDER_STATUS_CANCELLED && state === 'authorized') {
            releaseHold(order);
            return 'released';
        }
        if (state !== '' && state !== 'failed') {
            // Paid (or voided) before it closed: closing it was the merchant's decision.
            unwatch(order.orderNo);
            return 'closed';
        }
        if (!order.custom.pay_com_session_id) {
            unwatch(order.orderNo);
            return 'closed';
        }
        var closed = app.finalize(order, 'reconciler');
        // Still open: make sure nothing can pay it any more. A payment in progress, or one that completed
        // just now, is watched on.
        if (closed.outcome !== states.Outcome.PENDING || sessions.release(order) === states.SessionRelease.RELEASED) {
            unwatch(order.orderNo);
        }
        return closed.outcome;
    }
    return app.finalize(order, 'reconciler').outcome;
}

/**
 * Runs fn for an order, and counts what happened to it.
 * @param {Object} counts - counts by what happened
 * @param {string} orderNo - order number
 * @param {Function} fn - returns what happened
 */
function count(counts, orderNo, fn) {
    var what;
    try {
        what = fn();
    } catch (e) {
        what = e instanceof errors.LockNotAcquired ? 'busy' : 'error';
        if (what === 'error') {
            logger.warning('Pay.com reconcile failed', { order_id: orderNo, error: e });
        }
    }
    var tally = counts;
    tally[what] = (tally[what] || 0) + 1;
}

module.exports = {
    reconcile: reconcile,

    // The job step, for at most limit orders (all without one). Returns counts by what happened.
    run: function (limit) {
        var counts = {};
        if (!config.isConfigured()) {
            return counts;
        }
        orderIndex.watched(limit).forEach(function (orderNo) {
            var order = orderIndex.order(orderNo);
            // First, so an order that fails here doesn't keep the others waiting on the next run.
            orderIndex.put(orderNo, { checkedAt: new Date() });
            if (!order) {
                unwatch(orderNo);
                return;
            }
            count(counts, orderNo, function () {
                return reconcile(order);
            });
        });
        orderIndex.openedForReview().forEach(function (orderNo) {
            var order = orderIndex.order(orderNo);
            if (order && util.enumValue(order.status) === Order.ORDER_STATUS_CANCELLED) {
                count(counts, orderNo, function () {
                    adminActions.denyCancelled(order);
                    return 'denied';
                });
            }
        });
        return counts;
    }
};
