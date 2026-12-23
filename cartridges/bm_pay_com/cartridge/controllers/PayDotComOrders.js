'use strict';

/**
 * Business Manager: Pay.com > Orders. Orders held for review, orders with a refund that failed at the
 * bank and authorized orders, and one order's Pay.com payment with its actions (capture, void, refund,
 * accept, deny, failed refund handled). Actions are POSTs with the
 * CSRF token; the menu action's PAY_COM_ORDERS permission decides who sees it.
 */

var ISML = require('dw/template/ISML');
var OrderMgr = require('dw/order/OrderMgr');
var URLUtils = require('dw/web/URLUtils');
var bm = require('*/cartridge/scripts/pay_com/bm');

/**
 * The order list.
 */
function Start() {
    var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
    var searched = bm.param('orderNo');
    if (searched) {
        response.redirect(URLUtils.url('PayDotComOrders-Order', 'orderNo', searched));
        return;
    }
    var rows = function (orderNos) {
        return orderNos.map(function (orderNo) {
            var order = OrderMgr.getOrder(orderNo);
            return order ? bm.orderView(order) : null;
        }).filter(function (row) {
            return row !== null;
        });
    };
    ISML.renderTemplate('pay_com/orders', {
        review: rows(orderIndex.inState('review', 50)),
        failedRefunds: rows(orderIndex.withFailedRefund(50)),
        authorized: rows(orderIndex.inState('authorized', 50)),
        orderUrl: URLUtils.url('PayDotComOrders-Order').toString(),
        startUrl: URLUtils.url('PayDotComOrders-Start').toString()
    });
}

/**
 * Renders one order.
 * @param {string} orderNo - order number
 * @param {Object} [message] - {type, text} after an action
 */
function show(orderNo, message) {
    var order = orderNo ? OrderMgr.getOrder(orderNo) : null;
    var ours = order && require('*/cartridge/scripts/pay_com/orderGateway').instrument(order);
    ISML.renderTemplate('pay_com/order', {
        order: ours ? bm.orderView(order) : null,
        orderNo: orderNo,
        message: message || null,
        csrf: bm.csrf(),
        actionUrl: URLUtils.url('PayDotComOrders-Action').toString(),
        startUrl: URLUtils.url('PayDotComOrders-Start').toString()
    });
}

/**
 * One order.
 */
function OrderPage() {
    show(bm.param('orderNo'));
}

/**
 * Runs an action on an order, then shows it again with the outcome.
 */
function Action() {
    var orderNo = bm.param('orderNo');
    if (!bm.validPost()) {
        show(orderNo, { type: 'error', text: 'The form expired. Reload the page and try again.' });
        return;
    }
    var actions = require('*/cartridge/scripts/pay_com/adminActions');
    var money = require('*/cartridge/scripts/pay_com/money');
    var order = OrderMgr.getOrder(orderNo);
    if (!order) {
        show(orderNo, { type: 'error', text: 'Order not found.' });
        return;
    }
    var text;
    try {
        var amountText = bm.param('amount').trim();
        var amount = amountText === '' ? null : money.toMinorUnits(amountText, order.currencyCode);
        switch (bm.param('action')) {
            case 'capture':
                text = actions.capture(order, amount);
                break;
            case 'void':
                text = actions.voidOrder(order);
                break;
            case 'refund':
                text = actions.refund(order, amount);
                break;
            case 'accept':
                text = actions.accept(order);
                break;
            case 'deny':
                text = actions.deny(order);
                break;
            case 'refund_handled':
                text = actions.refundHandled(order);
                break;
            default:
                throw new actions.ActionRefused('Unknown action.');
        }
    } catch (e) {
        var known = e instanceof actions.ActionRefused || /decimal|decimals|too large/.test(String(e.message));
        if (!known) {
            require('*/cartridge/scripts/pay_com/logger').error('Pay.com admin action failed', { order_id: orderNo, error: e });
        }
        show(orderNo, { type: 'error', text: known ? e.message : 'The action failed. See the pay_com log.' });
        return;
    }
    show(orderNo, { type: 'success', text: text });
}

exports.Start = Start;
exports.Start.public = true;
exports.Order = OrderPage;
exports.Order.public = true;
exports.Action = Action;
exports.Action.public = true;
