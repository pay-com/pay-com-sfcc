'use strict';

/**
 * The shopper left a Pay.com order unpaid (back to the cart, or the checkout opened again): block its
 * session, finalize, and fail it only if it is still unpaid. The basket comes back when the shopper has
 * none. A payment in progress keeps the order, and the shopper reads that there is nothing more to pay.
 */

var BasketMgr = require('dw/order/BasketMgr');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');
var sessions = require('*/cartridge/scripts/pay_com/sessions');

/**
 * Lets go of the shopper's pending Pay.com order.
 * @returns {boolean} whether an order was left
 */
function restore() {
    var pending = sessions.pendingOrder();
    if (!pending) {
        return false;
    }
    var basket = BasketMgr.getCurrentBasket();
    var empty = !basket || basket.getProductLineItems().size() === 0;
    try {
        var left = sessions.abandon(pending, empty);
        if (left.inProgress) {
            session.privacy.pay_com_message = messages.text('payment.processing');
        } else if (!left.left && left.result.isSuccessful()) {
            sessions.forgetCart();
        }
        return left.left;
    } catch (e) {
        logger.warning('Pay.com could not let go of an unpaid order', { order_id: pending.orderNo, error: e });
        return false;
    }
}

/**
 * Moves the message the return page left into the view, once.
 * @param {Object} res - SFRA response
 */
function message(res) {
    var text = session.privacy.pay_com_message;
    if (text) {
        res.setViewData({ pay_com_message: String(text) });
        session.privacy.pay_com_message = null;
    }
}

module.exports = {
    restore: restore,
    message: message
};
