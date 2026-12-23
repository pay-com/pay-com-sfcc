'use strict';

/**
 * Place order for Pay.com baskets: SFRA's own validation and OrderMgr.createOrder (an order in
 * CREATED: stock and coupons reserved, nothing paid, no email), the fraud hook, then the basket's
 * session is tied to the order at its exact total. Nothing is placed here: the Finalizer places the
 * order once the API says it is paid. The answer tells the browser to pay, or why not.
 *
 * Apple Pay and Google Pay pay with their own button (its sheet opens only inside the tap on it), which
 * places the order first (pay_com_via=button). Place order with a wallet picked, as the option or as the
 * method of the list, is refused before any order exists: the page hides it, and Enter in a field or
 * another script must not place an order the wallet then can't pay.
 */

var BasketMgr = require('dw/order/BasketMgr');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var Resource = require('dw/web/Resource');
var Transaction = require('dw/system/Transaction');
var URLUtils = require('dw/web/URLUtils');
var COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
var hooksHelper = require('*/cartridge/scripts/helpers/hooks');
var validationHelpers = require('*/cartridge/scripts/helpers/basketValidationHelpers');
var errors = require('*/cartridge/scripts/pay_com/errors');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var shoppers = require('*/cartridge/scripts/pay_com/customer');
var states = require('*/cartridge/scripts/pay_com/states');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * An error answer.
 * @param {string} message - for the shopper
 * @param {Object} [extra] - errorStage, cartError, redirectUrl, remount
 * @returns {Object} answer
 */
function refuse(message, extra) {
    var answer = { error: true, errorMessage: message };
    Object.keys(extra || {}).forEach(function (key) {
        answer[key] = extra[key];
    });
    return answer;
}

/**
 * The answer for an order that is paid already: the browser posts to Order-Confirm.
 * @param {dw.order.Order} order - the paid order
 * @returns {Object} answer
 */
function alreadyPaid(order) {
    return {
        error: false,
        paid: true,
        orderID: order.orderNo,
        orderToken: order.orderToken,
        continueUrl: URLUtils.url('Order-Confirm').toString()
    };
}

/**
 * The answer that lets the browser pay.
 * @param {dw.order.Order} order - order
 * @param {Object} kept - the stored session
 * @param {boolean} sameSession - whether the page's form already shows this session
 * @param {string|null} source - pm_… of a saved card
 * @returns {Object} answer
 */
function payable(order, kept, sameSession, source) {
    var answer = {
        error: false,
        orderID: order.orderNo,
        orderToken: order.orderToken,
        returnUrl: sessions.returnUrl(kept.return_token),
        sessionId: kept.session_id,
        remount: !sameSession,
        continueUrl: URLUtils.url('Order-Confirm').toString()
    };
    if (source) {
        answer.source = source;
    }
    if (!sameSession) {
        answer.errorMessage = messages.text('payment.remount');
    }
    return answer;
}

/**
 * A saved card the shopper picked, after the ownership and environment checks.
 * @param {Object} req - SFRA request
 * @returns {string|null} pm_… (or undefined when none was picked)
 */
function pickedSource(req) {
    var uuid = req.form && req.form.pay_com_saved_card;
    if (!uuid) {
        return undefined;
    }
    return savedCards.sourceFor(req.currentCustomer.raw, String(uuid));
}

/**
 * Whether an error's message is one the shopper should read.
 * @param {Error} e - error
 * @returns {boolean} whether it is
 */
function forShopper(e) {
    return e instanceof sessions.PaymentInFlight || e instanceof sessions.OrderClosed || e instanceof shoppers.SessionLimitReached;
}

/**
 * Pays an order the shopper already placed (a retry after a decline, a second click).
 * @param {dw.order.Order} order - CREATED order
 * @param {string} shown - the session the page's form shows
 * @param {string|null} source - saved card
 * @returns {Object} answer
 */
function resume(order, shown, source) {
    var kept = sessions.stored(sessions.CART);
    try {
        if (kept && kept.session_id === order.custom.pay_com_session_id && sessions.confirmOrderSession(order, shown)) {
            return payable(order, kept, true, source);
        }
        return payable(order, sessions.forOrder(order), false, source);
    } catch (e) {
        if (e instanceof sessions.AlreadyPaid) {
            return alreadyPaid(e.order);
        }
        if (forShopper(e)) {
            return refuse(e.message);
        }
        logger.error('Pay.com could not pay the order again', { order_id: order.orderNo, error: e });
        return refuse(Resource.msg('error.technical', 'checkout', null));
    }
}

/**
 * SFRA's checks before an order is created (CheckoutServices-PlaceOrder).
 * @param {dw.order.Basket} basket - basket
 * @param {Object} req - SFRA request
 * @returns {Object|null} an error answer, or null
 */
function validate(basket, req) {
    var products = validationHelpers.validateProducts(basket);
    if (products.error) {
        return refuse(Resource.msg('error.card.error.message', 'checkout', null), { cartError: true, redirectUrl: URLUtils.url('Cart-Show').toString() });
    }
    var validation = hooksHelper('app.validate.order', 'validateOrder', basket, require('*/cartridge/scripts/hooks/validateOrder').validateOrder);
    if (validation.error) {
        return refuse(validation.message);
    }
    if (!basket.defaultShipment || basket.defaultShipment.shippingAddress === null) {
        return refuse(Resource.msg('error.no.shipping.address', 'checkout', null), { errorStage: { stage: 'shipping', step: 'address' } });
    }
    if (!basket.billingAddress) {
        return refuse(Resource.msg('error.no.billing.address', 'checkout', null), { errorStage: { stage: 'payment', step: 'billingAddress' } });
    }
    Transaction.wrap(function () {
        basketCalculationHelpers.calculateTotals(basket);
    });
    if (COHelpers.validatePayment(req, basket).error) {
        return refuse(Resource.msg('error.payment.not.valid', 'checkout', null), { errorStage: { stage: 'payment', step: 'paymentInstrument' } });
    }
    if (COHelpers.calculatePaymentTransaction(basket).error) {
        return refuse(Resource.msg('error.technical', 'checkout', null));
    }
    if (!orderGateway.instrument(basket)) {
        return refuse(Resource.msg('error.payment.not.valid', 'checkout', null), { errorStage: { stage: 'payment', step: 'paymentInstrument' } });
    }
    return null;
}

/**
 * Fails a just-created order and gives the shopper the basket back.
 * @param {dw.order.Order} order - CREATED order
 * @param {string} why - note
 */
function giveBack(order, why) {
    Transaction.wrap(function () {
        orderGateway.note(order, why);
        if (util.enumValue(order.status) === Order.ORDER_STATUS_CREATED) {
            OrderMgr.failOrder(order, true);
        }
    });
}

/**
 * SFRA's fraud check of a just-created order. A flagged order is paid, then waits unconfirmed for the
 * merchant, as SFRA leaves it.
 * @param {dw.order.Basket} basket - basket
 * @param {dw.order.Order} order - CREATED order
 * @returns {boolean} whether the order may be paid
 */
function passesFraudCheck(basket, order) {
    var fraud = hooksHelper('app.fraud.detection', 'fraudDetection', basket, require('*/cartridge/scripts/hooks/fraudDetection').fraudDetection);
    if (fraud.status === 'flag') {
        Transaction.wrap(function () {
            order.custom.pay_com_fraud_flag = true;
        });
    }
    return fraud.status !== 'fail';
}

/**
 * A refusal for Place order while a wallet is picked: the posted method (the form's), or the option
 * stored on the PAY_COM instrument. Null when it may go ahead (the wallet's own button, or no wallet).
 * @param {Object} req - SFRA request (form: pay_com_method, pay_com_via)
 * @param {dw.order.LineItemCtnr|null} ctnr - the basket, or the order waiting for its payment
 * @returns {Object|null} an error answer
 */
function walletRefusal(req, ctnr) {
    var form = req.form || {};
    if (String(form.pay_com_via || '') === 'button') {
        return null;
    }
    var paymentMethods = require('*/cartridge/scripts/pay_com/paymentMethods');
    var posted = String(form.pay_com_method || '');
    var pi = ctnr ? orderGateway.instrument(ctnr) : null;
    var stored = pi && pi.custom.pay_com_method ? String(pi.custom.pay_com_method) : '';
    var wallet = [posted, stored].filter(paymentMethods.isWallet)[0];
    if (!wallet) {
        return null;
    }
    return refuse(Resource.msgf('pay_com.fields.wallet', 'pay_com', 'Use the {0} button to pay.', paymentMethods.name(wallet)));
}

/**
 * Place order.
 * @param {Object} req - SFRA request (form: pay_com_session_id, pay_com_saved_card, pay_com_method, pay_com_via)
 * @returns {Object} answer for the browser
 */
function place(req) {
    var shown = req.form && req.form.pay_com_session_id ? String(req.form.pay_com_session_id) : '';
    var current = BasketMgr.getCurrentBasket();
    var wallet = walletRefusal(req, current && current.getProductLineItems().size() > 0 ? current : sessions.pendingOrder());
    if (wallet) {
        return wallet;
    }
    var source = pickedSource(req);
    if (source === null) {
        return refuse(messages.text('payment.savedcard'));
    }
    var basket = BasketMgr.getCurrentBasket();
    var pending = sessions.pendingOrder();
    var empty = !basket || basket.getProductLineItems().size() === 0;
    if (empty) {
        if (pending) {
            return resume(pending, shown, source);
        }
        return refuse(Resource.msg('error.cart.expired', 'cart', null), { cartError: true, redirectUrl: URLUtils.url('Cart-Show').toString() });
    }
    if (pending) {
        // A new basket while an earlier order waits: let go of the earlier one first. If it paid after
        // all and bought the same cart, that order is the purchase; while its payment is processed, there
        // is no second one.
        var left;
        try {
            left = sessions.abandon(pending, false);
        } catch (e) {
            logger.error('Pay.com could not let go of the earlier order', { order_id: pending.orderNo, error: e });
            return refuse(Resource.msg('error.technical', 'checkout', null));
        }
        if (left.inProgress) {
            return refuse(new sessions.PaymentInFlight().message);
        }
        var paid = !left.left && (left.result.isSuccessful() || left.result.outcome === states.Outcome.NEEDS_REVIEW);
        if (paid && pending.custom.pay_com_cart_hash === sessions.cartHash(basket)) {
            sessions.forgetCart();
            return alreadyPaid(orderIndex.order(pending.orderNo));
        }
    }
    var invalid = validate(basket, req);
    if (invalid) {
        return invalid;
    }
    var order = COHelpers.createOrder(basket);
    if (!order) {
        return refuse(Resource.msg('error.technical', 'checkout', null));
    }
    if (!passesFraudCheck(basket, order)) {
        giveBack(order, 'Stopped by the fraud check before any payment.');
        return refuse(Resource.msg('error.technical', 'checkout', null));
    }
    try {
        var attached = sessions.attach(order, sessions.CART, shown);
        return payable(order, attached.session, attached.sameSession, source);
    } catch (e) {
        if (e instanceof sessions.AlreadyPaid) {
            sessions.forgetCart();
            return alreadyPaid(e.order);
        }
        // Whatever went wrong, the order can't be paid: the shopper gets the basket back.
        if (forShopper(e)) {
            giveBack(order, 'No payment: ' + e.message);
            return refuse(e.message);
        }
        logger.error('Pay.com could not tie the session to the order', { order_id: order.orderNo, error: e });
        giveBack(order, e instanceof errors.ApiError ? 'No payment: Pay.com refused the order: ' + e.message : 'No payment: Pay.com could not be reached.');
        return refuse(Resource.msg('error.technical', 'checkout', null));
    }
}

module.exports = {
    place: place,
    passesFraudCheck: passesFraudCheck,
    alreadyPaid: alreadyPaid
};
