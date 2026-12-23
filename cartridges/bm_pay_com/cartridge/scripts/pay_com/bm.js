'use strict';

/**
 * Helpers for the Business Manager controllers: request parameters, CSRF, and the views of orders.
 */

var CSRFProtection = require('dw/web/CSRFProtection');
var Order = require('dw/order/Order');
var money = require('*/cartridge/scripts/pay_com/money');
var util = require('*/cartridge/scripts/pay_com/util');

var STATUS_NAMES = {};
STATUS_NAMES[Order.ORDER_STATUS_CREATED] = 'Created (not placed)';
STATUS_NAMES[Order.ORDER_STATUS_NEW] = 'New';
STATUS_NAMES[Order.ORDER_STATUS_OPEN] = 'Open';
STATUS_NAMES[Order.ORDER_STATUS_COMPLETED] = 'Completed';
STATUS_NAMES[Order.ORDER_STATUS_CANCELLED] = 'Cancelled';
STATUS_NAMES[Order.ORDER_STATUS_FAILED] = 'Failed';

// A refund record's status (refunds.js); none once it went through.
var REFUND_STATUS_NAMES = { pending: 'Pending at the bank', failed: 'Failed at the bank' };

/**
 * A request parameter.
 * @param {string} name - parameter
 * @returns {string} value or ''
 */
function param(name) {
    var value = request.httpParameterMap.get(name);
    return value && value.stringValue ? String(value.stringValue) : '';
}

/**
 * Whether this is a POST with a valid CSRF token.
 * @returns {boolean} whether it is
 */
function validPost() {
    return String(request.httpMethod).toUpperCase() === 'POST' && CSRFProtection.validateRequest();
}

/**
 * The CSRF token for forms.
 * @returns {Object} {name, token}
 */
function csrf() {
    return { name: CSRFProtection.getTokenName(), token: CSRFProtection.generateToken() };
}

/**
 * What the order page shows about a Pay.com order, and which actions apply. Never a card number,
 * a key or the order token.
 * @param {dw.order.Order} order - order
 * @returns {Object} view
 */
function orderView(order) {
    var currency = String(order.currencyCode).toLowerCase();
    var state = order.custom.pay_com_payment_state || '';
    var status = util.enumValue(order.status);
    var paymentId = order.custom.pay_com_payment_id || '';
    var refunded = order.custom.pay_com_amount_refunded || 0;
    var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
    var amount = orderGateway.amountOf(order);
    var pi = orderGateway.instrument(order);
    var picked = pi && pi.custom.pay_com_method ? String(pi.custom.pay_com_method) : '';
    var canCapture = state === 'authorized';
    var canVoid = state === 'authorized' || (status === Order.ORDER_STATUS_CREATED && state !== 'review' && !!order.custom.pay_com_session_id);
    var canRefund = state === 'paid' && refunded < amount;
    var canReview = state === 'review';
    var entry = require('*/cartridge/scripts/pay_com/orderIndex').get(order.orderNo);
    var refundFailed = !!(entry && entry.custom.refundFailed);
    var actions = [];
    if (canCapture) {
        actions.push({ name: 'capture', label: 'Capture', amount: true });
    }
    if (canVoid) {
        actions.push({ name: 'void', label: 'Void', amount: false });
    }
    if (canRefund) {
        actions.push({ name: 'refund', label: 'Refund', amount: true });
    }
    if (canReview) {
        actions.push({ name: 'accept', label: 'Accept', amount: false });
        actions.push({ name: 'deny', label: 'Deny and refund', amount: false });
    }
    if (refundFailed) {
        actions.push({ name: 'refund_handled', label: 'Mark the failed refund as handled', amount: false });
    }
    return {
        actions: actions,
        orderNo: order.orderNo,
        status: STATUS_NAMES[status] || String(status),
        paymentState: state || 'none',
        paymentId: paymentId,
        captureChargeId: order.custom.pay_com_capture_charge_id || '',
        sessionId: order.custom.pay_com_session_id || '',
        environment: order.custom.pay_com_environment || '',
        amount: money.fromMinorUnits(amount, currency) + ' ' + currency.toUpperCase(),
        refunded: money.fromMinorUnits(refunded, currency) + ' ' + currency.toUpperCase(),
        refunds: util.parseJson(order.custom.pay_com_refunds, []).map(function (r) {
            return {
                id: r.id || '',
                amount: money.fromMinorUnits(r.amount, currency),
                source: r.source,
                status: REFUND_STATUS_NAMES[r.status] || 'Refunded',
                at: r.at
            };
        }),
        refundFailed: refundFailed,
        failedRefundIds: util.parseJson(order.custom.pay_com_failed_refunds, []).join(', '),
        reviewReason: order.custom.pay_com_review_reason || '',
        // The payment to accept or deny, when it isn't the order's own.
        reviewPaymentId: canReview && order.custom.pay_com_review_payment_id !== paymentId ? order.custom.pay_com_review_payment_id || '' : '',
        inProgressSince: order.custom.pay_com_in_progress_since ? order.custom.pay_com_in_progress_since.toISOString() : '',
        // The option the shopper picked (every option is the PAY_COM method).
        option: picked ? require('*/cartridge/scripts/pay_com/paymentOptions').name(picked) : '',
        canCapture: canCapture,
        canVoid: canVoid,
        canRefund: canRefund,
        canReview: canReview,
        currency: currency.toUpperCase()
    };
}

module.exports = {
    param: param,
    validPost: validPost,
    csrf: csrf,
    orderView: orderView
};
