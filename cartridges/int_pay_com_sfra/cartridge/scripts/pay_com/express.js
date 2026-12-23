'use strict';

/**
 * Express checkout (Apple Pay, Google Pay) on the product page, the cart, the mini-cart and at the top
 * of the checkout page (scope "checkout": the cart's session, next to the payment form), order first: the
 * buttons mount on a session that exists before the tap; address and shipping changes re-price the basket
 * here (quote); once the shopper approves the sheet, place() fills the basket from what the wallet
 * collected, creates the order with SFRA's checks, and ties the session to its exact total. The SDK pays
 * only if that is the total the shopper approved; the return URL decides the rest.
 *
 * A product purchase ("Buy now") uses a temporary basket, so the shopper's cart is left alone. After a
 * decline the first try's order has the cart: the buttons mount again, which fails that order and takes
 * the cart back.
 */

var BasketMgr = require('dw/order/BasketMgr');
var ProductMgr = require('dw/catalog/ProductMgr');
var Resource = require('dw/web/Resource');
var Transaction = require('dw/system/Transaction');
var URLUtils = require('dw/web/URLUtils');
var COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
var hooksHelper = require('*/cartridge/scripts/helpers/hooks');
var validationHelpers = require('*/cartridge/scripts/helpers/basketValidationHelpers');
var expressBasket = require('*/cartridge/scripts/pay_com/expressBasket');
var logger = require('*/cartridge/scripts/pay_com/logger');
var money = require('*/cartridge/scripts/pay_com/money');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var placement = require('*/cartridge/scripts/pay_com/placement');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var util = require('*/cartridge/scripts/pay_com/util');

var EXPRESS_BASKET = 'pay_com_express_basket';
var SCOPES = ['product', 'cart', 'minicart', 'checkout'];

/**
 * A message for the wallet sheet, as an Error.
 * @param {string} key - pay_com.properties key without the prefix
 * @param {string} fallback - default text
 * @returns {Error} error
 */
function refusal(key, fallback) {
    return new Error(Resource.msg('pay_com.express.' + key, 'pay_com', fallback));
}

/**
 * The shopper's cart, when it has products.
 * @returns {dw.order.Basket|null} cart
 */
function filledCart() {
    var cart = BasketMgr.getCurrentBasket();
    return cart && cart.getProductLineItems().size() > 0 ? cart : null;
}

/**
 * The basket express pays: the cart, or a temporary basket holding only the product.
 * @param {string} scope - product, cart or minicart
 * @param {string} pid - product id (product scope)
 * @param {number} quantity - quantity (product scope)
 * @param {string} [shownSessionId] - after a decline, the session the buttons showed: its order gives the
 *     cart back
 * @returns {dw.order.Basket|null} basket
 * @throws {PaymentInFlight} while the first try's payment is processed
 */
function basketFor(scope, pid, quantity, shownSessionId) {
    if (scope !== 'product') {
        var pending = shownSessionId && !filledCart() ? sessions.pendingOrder() : null;
        if (pending) {
            try {
                sessions.takeBack(pending, shownSessionId);
            } catch (e) {
                if (e instanceof sessions.PaymentInFlight) {
                    throw e;
                }
                logger.warning('Pay.com could not take the cart back', { order_id: pending.orderNo, error: e });
                return null;
            }
        }
        return filledCart();
    }
    var product = pid ? ProductMgr.getProduct(pid) : null;
    // A master or a set (no variation chosen yet) can't be bought as it is.
    if (!product || !product.online || product.master || product.productSet
        || (product.availabilityModel && !product.availabilityModel.orderable)) {
        return null;
    }
    var qty = quantity > 0 ? quantity : 1;
    var keptId = session.privacy[EXPRESS_BASKET];
    var basket = keptId ? BasketMgr.getTemporaryBasket(String(keptId)) : null;
    var lines = basket ? util.toArray(basket.getProductLineItems()) : [];
    if (basket && lines.length === 1 && lines[0].productID === pid && lines[0].quantityValue === qty) {
        return basket;
    }
    try {
        Transaction.wrap(function () {
            if (basket) {
                BasketMgr.deleteTemporaryBasket(basket);
            }
            basket = BasketMgr.createTemporaryBasket();
            var line = basket.createProductLineItem(pid, basket.defaultShipment);
            line.setQuantityValue(qty);
            basketCalculationHelpers.calculateTotals(basket);
        });
    } catch (e) {
        session.privacy[EXPRESS_BASKET] = null;
        return null;
    }
    session.privacy[EXPRESS_BASKET] = basket.UUID;
    return basket;
}

/**
 * Fills the basket from the approved sheet, creates the order and ties the session to it.
 * @param {dw.order.Basket} basket - basket
 * @param {Object} payer - name, email, phone, billingAddress, shippingAddress, shippingOption
 * @param {string} scope - product, cart or minicart
 * @param {string} shownSessionId - the session the buttons pay on
 * @param {Object} req - SFRA request
 * @returns {Object} PlacedOrder {orderId, returnUrl}
 * @throws {Error} with a message for the sheet
 */
function place(basket, payer, scope, shownSessionId, req) {
    var ship = payer.shippingAddress || null;
    var bill = payer.billingAddress || ship;
    if (!payer.email || !bill || (!ship && basket.defaultShipment)) {
        throw refusal('orderfailed', 'Your order could not be placed. Please try again.');
    }
    if (validationHelpers.validateProducts(basket).error) {
        throw refusal('orderfailed', 'Your order could not be placed. Please try again.');
    }
    expressBasket.applyPayer(basket, payer, basketCalculationHelpers.calculateTotals, COHelpers.calculatePaymentTransaction);
    var validation = hooksHelper('app.validate.order', 'validateOrder', basket, require('*/cartridge/scripts/hooks/validateOrder').validateOrder);
    if (validation.error) {
        throw new Error(validation.message);
    }
    var order = COHelpers.createOrder(basket);
    if (!order) {
        throw refusal('orderfailed', 'Your order could not be placed. Please try again.');
    }
    if (scope === 'product') {
        session.privacy[EXPRESS_BASKET] = null;
    }
    var giveBack = function (why) {
        Transaction.wrap(function () {
            orderGateway.note(order, why);
            require('dw/order/OrderMgr').failOrder(order, scope !== 'product');
        });
    };
    if (!placement.passesFraudCheck(basket, order)) {
        giveBack('Stopped by the fraud check before any payment.');
        throw refusal('orderfailed', 'Your order could not be placed. Please try again.');
    }
    var attached;
    try {
        attached = sessions.attach(order, scope === 'product' ? sessions.EXPRESS_PRODUCT : sessions.CART, shownSessionId);
    } catch (e) {
        if (e instanceof sessions.AlreadyPaid) {
            throw e;
        }
        giveBack('No payment: ' + e.message);
        if (e instanceof sessions.PaymentInFlight) {
            throw e;
        }
        throw refusal('orderfailed', 'Your order could not be placed. Please try again.');
    }
    if (!attached.sameSession) {
        // The buttons' session couldn't take the order: never let the sheet pay a session that isn't the order's.
        giveBack('No payment: the express session could not take the order.');
        throw refusal('failed', 'Your payment was not completed. Please try again.');
    }
    req.session.privacyCache.set('pay_com_express_order', String(order.orderNo));
    return { orderId: String(order.orderNo), returnUrl: sessions.returnUrl(attached.session.return_token) };
}

module.exports = {
    SCOPES: SCOPES,
    basketFor: basketFor,
    place: place,

    // Totals and shipping options at an address (partial while the sheet is open), re-priced. On the
    // checkout page the basket keeps the shopper's own address and shipping method: a sheet they cancel
    // must not change what the checkout form already holds.
    quote: function (basket, address, optionId, scope) {
        if (scope === 'checkout') {
            return expressBasket.quoteKeeping(basket, address, optionId, basketCalculationHelpers.calculateTotals);
        }
        return expressBasket.quote(basket, address, optionId, basketCalculationHelpers.calculateTotals);
    },

    // What the buttons mount with: the session, the opening quote, what the sheet asks for.
    configFor: function (basket, scope) {
        var initial = scope === 'checkout'
            ? expressBasket.quoteKeeping(basket, null, null, basketCalculationHelpers.calculateTotals)
            : expressBasket.quote(basket, null, null, basketCalculationHelpers.calculateTotals);
        var kept;
        if (scope === 'product') {
            kept = sessions.forExpressProduct(money.ofMoney(basket.totalGrossPrice), basket.currencyCode);
        } else {
            Transaction.wrap(function () {
                COHelpers.calculatePaymentTransaction(basket);
            });
            kept = sessions.forBasket(basket);
        }
        return {
            sessionId: kept.session_id,
            clientSecret: kept.client_secret,
            quote: initial,
            request: { shipping: !!basket.defaultShipment, email: true, phone: true }
        };
    },

    // The basket's checkout page, for wallets that can't be used here.
    checkoutUrl: function () {
        return URLUtils.https('Checkout-Begin').toString();
    }
};
