'use strict';

/**
 * Shopper Orders createOrder (SCAPI): the platform has created the order in CREATED, inside its own
 * transaction (no Transaction.wrap here; an error status would roll the order back). For a Pay.com
 * order this only records it: the reconciler watches it, so an order whose storefront never ties a
 * session to it (the shopper closed the tab) is failed after the unpaid timeout. Nothing is sent to
 * Pay.com here; the storefront ties the session next (pay-com Custom API, /orders/{orderNo}/payment-session).
 */

var config = require('*/cartridge/scripts/pay_com/config');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');

/**
 * dw.ocapi.shop.order.afterPOST
 * @param {dw.order.Order} order - the order just created
 * @returns {undefined} nothing, so the platform and other cartridges carry on
 */
exports.afterPOST = function (order) {
    if (!orderGateway.instrument(order)) {
        return undefined;
    }
    order.custom.pay_com_environment = config.stack() + '/' + config.environment();
    orderGateway.note(order, 'Pay.com: created through SCAPI; waiting for the storefront to pay it.');
    orderIndex.write(order.orderNo, { orderToken: order.orderToken, state: 'pending', watchUntil: orderIndex.inDays(2) });
    return undefined;
};
