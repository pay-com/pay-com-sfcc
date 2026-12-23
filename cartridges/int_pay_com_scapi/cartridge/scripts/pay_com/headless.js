'use strict';

/**
 * Headless checkout (SCAPI, PWA Kit): what the pay-com Custom API does, order first as on SFRA.
 *
 * 1. The storefront adds a PAY_COM payment instrument to the basket (Shopper Baskets), then asks for
 *    the basket's Pay.com session (basketSession): created with the instrument's amount (the basket
 *    total before there is one), reused while the shopper, currency, environment and save mode stay
 *    the same.
 * 2. Place order: Shopper Orders createOrder (the platform's own validation and hooks; the order is in
 *    CREATED, nothing paid), then attachOrder ties the basket's session to that order at its exact
 *    total. Only then does the browser pay.
 * 3. The shopper comes back to the storefront's return page, which hands the token to finishReturn:
 *    the Finalizer reads the API. A payment the bank is still processing answers "confirm" with a
 *    message: the order was received, and there is nothing more to pay. Only the Finalizer places the
 *    order; the dw.order.payment.authorize hook refuses PAY_COM, so Shopper Orders' payment-instrument
 *    PATCH can never place one.
 *
 * Every call is scoped to the SLAS token's customer: baskets come from BasketMgr.getBasket (the session
 * customer's only), orders must belong to that customer, and what is kept between calls lives in
 * PayComHeadless custom objects tagged with the customer id. Nothing is kept on the basket itself:
 * shoppers can write basket attributes through SCAPI.
 */

var BasketMgr = require('dw/order/BasketMgr');
var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var HookMgr = require('dw/system/HookMgr');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var ShippingMgr = require('dw/order/ShippingMgr');
var Transaction = require('dw/system/Transaction');
var UUIDUtils = require('dw/util/UUIDUtils');
var config = require('*/cartridge/scripts/pay_com/config');
var errors = require('*/cartridge/scripts/pay_com/errors');
var expressBasket = require('*/cartridge/scripts/pay_com/expressBasket');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');
var money = require('*/cartridge/scripts/pay_com/money');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var returns = require('*/cartridge/scripts/pay_com/returns');
var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
var sessions = require('*/cartridge/scripts/pay_com/sessions');
var shoppers = require('*/cartridge/scripts/pay_com/customer');
var util = require('*/cartridge/scripts/pay_com/util');

var TYPE = 'PayComHeadless';
var SCOPES = ['product', 'cart', 'minicart', 'checkout'];

/**
 * An answer other than 200, as RFC 9457 problem details (RESTResponseMgr.createError).
 * @constructor
 * @param {number} status - HTTP status
 * @param {string} type - problem type
 * @param {string} detail - for the shopper
 */
function HeadlessError(status, type, detail) {
    this.name = 'HeadlessError';
    this.status = status;
    this.type = type;
    this.message = detail;
}
HeadlessError.prototype = Object.create(Error.prototype);

/**
 * The SLAS token's customer.
 * @returns {dw.customer.Customer} customer
 * @throws {HeadlessError} 401 without one
 */
function shopper() {
    var who = (typeof customer !== 'undefined' && customer) || (typeof session !== 'undefined' && session ? session.customer : null);
    if (!who || !who.ID) {
        throw new HeadlessError(401, 'unauthorized', messages.text('account.signin'));
    }
    return who;
}

/**
 * Whether a basket or order belongs to the customer.
 * @param {dw.order.LineItemCtnr} ctnr - basket or order
 * @param {dw.customer.Customer} who - customer
 * @returns {boolean} owned
 */
function owns(ctnr, who) {
    var owner = ctnr ? ctnr.customer : null;
    return !!(owner && who && owner.ID && String(owner.ID) === String(who.ID));
}

/**
 * A basket of the token's customer (temporary baskets too).
 * @param {string} basketId - basket id
 * @returns {dw.order.Basket} basket
 * @throws {HeadlessError} 404 when it isn't the customer's
 */
function basketOf(basketId) {
    var who = shopper();
    var found = basketId ? BasketMgr.getBasket(String(basketId)) : null;
    if (!found || !owns(found, who)) {
        throw new HeadlessError(404, 'basket-not-found', messages.text('basket.unknown'));
    }
    return found;
}

/**
 * The basket a failed order gave back: the same one, or the customer's current one.
 * @param {string} basketId - the basket the order was created from
 * @returns {dw.order.Basket} basket
 * @throws {HeadlessError} 404 when there is none
 */
function basketBack(basketId) {
    var current = BasketMgr.getCurrentBasket();
    return !BasketMgr.getBasket(String(basketId)) && owns(current, shopper()) ? current : basketOf(basketId);
}

/**
 * A Pay.com order of the token's customer.
 * @param {string} orderNo - order number
 * @returns {dw.order.Order} order
 * @throws {HeadlessError} 404 when it isn't the customer's or isn't paid with Pay.com
 */
function orderOf(orderNo) {
    var who = shopper();
    var found = orderIndex.order(orderNo);
    if (!found || !owns(found, who) || !orderGateway.instrument(found)) {
        throw new HeadlessError(404, 'order-not-found', messages.text('order.unknown'));
    }
    return found;
}

/**
 * A slot kept for the customer between calls, in a PayComHeadless custom object.
 * @param {string} key - "basket-<id>" or "setup-<customer id>"
 * @param {dw.customer.Customer} who - customer
 * @returns {Object} {read(), write(data), get(), set(value)}: get/set hold `value`
 */
function slot(key, who) {
    var owner = String(who.ID);
    var entry = function () {
        return CustomObjectMgr.getCustomObject(TYPE, key);
    };
    var read = function () {
        var found = entry();
        if (!found || found.custom.customerId !== owner) {
            return {};
        }
        var data = util.parseJson(found.custom.data, null);
        return data && typeof data === 'object' ? data : {};
    };
    var write = function (data) {
        Transaction.wrap(function () {
            var found = entry();
            if (found && found.custom.customerId && found.custom.customerId !== owner) {
                // Another customer's slot (a basket id that isn't theirs): left alone.
                return;
            }
            found = found || CustomObjectMgr.createCustomObject(TYPE, key);
            found.custom.customerId = owner;
            found.custom.data = JSON.stringify(data);
        });
    };
    return {
        read: read,
        write: write,
        get: function () {
            var value = read().value;
            return value && typeof value === 'object' ? value : null;
        },
        set: function (value) {
            var data = read();
            data.value = value || null;
            write(data);
        }
    };
}

/**
 * The basket's slot. A session already tied to an order that is no longer CREATED (failed, so the
 * basket came back; or paid) is forgotten, as SFRA forgets the cart's session when its order fails.
 * @param {string} basketId - basket id
 * @param {dw.customer.Customer} who - customer
 * @returns {Object} slot
 */
function basketSlot(basketId, who) {
    var kept = slot('basket-' + basketId, who);
    var current = kept.get();
    if (current && current.order_no) {
        var tied = orderIndex.order(current.order_no);
        if (!tied || util.enumValue(tied.status) !== Order.ORDER_STATUS_CREATED) {
            kept.set(null);
        }
    }
    return kept;
}

/**
 * Who a session is for: the customer's reference (a guest's is kept with the basket, since SCAPI
 * requests share no storefront session), the save mode, the channel, and the rate-limit visitor.
 * @param {dw.customer.Customer} who - customer
 * @param {Object} kept - the basket's slot
 * @returns {Object} for sessions
 */
function whom(who, kept) {
    var reference;
    if (who.registered && who.profile) {
        reference = shoppers.reference(who);
    } else {
        var data = kept.read();
        if (!data.guest_reference) {
            data.guest_reference = 'sfcc-guest-' + String(UUIDUtils.createUUID()).toLowerCase();
            kept.write(data);
        }
        reference = data.guest_reference;
    }
    return {
        reference: reference,
        mode: sessions.saveMode(who),
        channel: sessions.SCAPI,
        visitor: 'customer:' + String(who.ID)
    };
}

/**
 * Basket calculation in a headless site: its dw.order.calculate hook (SFRA's, or the site's own); on a
 * site without one, shipping cost and totals only. The final amount check before paying still guards
 * the payment: the session is tied to the order's exact total.
 * @param {dw.order.Basket} basket - basket
 */
function calculate(basket) {
    if (HookMgr.hasHook('dw.order.calculate')) {
        HookMgr.callHook('dw.order.calculate', 'calculate', basket);
        return;
    }
    ShippingMgr.applyShippingCost(basket);
    basket.updateTotals();
}

/**
 * Pay.com can take payments now.
 * @throws {HeadlessError} 503 otherwise
 */
function ready() {
    if (!config.isConfigured()) {
        throw new HeadlessError(503, 'pay-com-unavailable', messages.text('payment.unavailable'));
    }
}

/**
 * What the payment form mounts with.
 * @param {Object} kept - stored session
 * @returns {Object} for the browser
 */
function forBrowser(kept) {
    return {
        sessionId: kept.session_id,
        clientSecret: kept.client_secret,
        saveCard: kept.save_card,
        amount: money.fromMinorUnits(kept.amount, kept.currency),
        currency: kept.currency,
        sdkUrl: config.sdkUrl()
    };
}

/**
 * The answer for an order that is paid already: the storefront shows its confirmation.
 * @param {dw.order.Order} order - the paid order
 * @returns {Object} answer
 */
function alreadyPaid(order) {
    return { paid: true, orderNo: String(order.orderNo) };
}

/**
 * Fails an order nothing was paid on and gives the shopper the basket back.
 * @param {dw.order.Order} order - CREATED order
 * @param {string} why - note
 * @param {boolean} reopen - give the basket back
 */
function giveBack(order, why, reopen) {
    Transaction.wrap(function () {
        orderGateway.note(order, why);
        OrderMgr.failOrder(order, reopen);
    });
}

/**
 * The answer that lets the browser pay the order.
 * @param {dw.order.Order} order - order
 * @param {Object} kept - stored session
 * @param {boolean} sameSession - whether the page's form already shows this session
 * @param {string|undefined} source - pm_… of a saved card
 * @returns {Object} answer
 */
function payable(order, kept, sameSession, source) {
    var answer = {
        paid: false,
        orderNo: String(order.orderNo),
        sessionId: kept.session_id,
        returnUrl: sessions.returnUrlOf(kept),
        remount: !sameSession
    };
    if (source) {
        answer.source = source;
    }
    if (!sameSession) {
        // The page's form shows another session: it mounts this one, and the shopper pays again.
        var mount = forBrowser(kept);
        Object.keys(mount).forEach(function (key) {
            answer[key] = mount[key];
        });
        answer.message = messages.text('payment.remount');
    }
    return answer;
}

/**
 * The saved card the shopper picked, after the ownership and environment checks.
 * @param {dw.customer.Customer} who - customer
 * @param {string} cardId - CustomerPaymentInstrument UUID
 * @returns {string|undefined} pm_…, or undefined when none was picked
 * @throws {HeadlessError} 400 for a card that can't be used
 */
function savedSource(who, cardId) {
    if (!cardId) {
        return undefined;
    }
    var source = savedCards.sourceFor(who, String(cardId));
    if (!source) {
        throw new HeadlessError(400, 'saved-card-unusable', messages.text('payment.savedcard'));
    }
    return source;
}

/**
 * Maps the core's errors to answers.
 * @param {Error} e - error
 * @param {dw.order.Order} [order] - the order, when one was just tied
 * @returns {Object|null} an answer for an order paid already
 * @throws {HeadlessError} for everything else
 */
function settleError(e, order) {
    if (e instanceof sessions.AlreadyPaid) {
        return alreadyPaid(e.order);
    }
    if (e instanceof sessions.PaymentInFlight) {
        throw new HeadlessError(409, 'payment-in-flight', e.message);
    }
    if (e instanceof sessions.OrderClosed) {
        throw new HeadlessError(409, 'order-closed', e.message);
    }
    if (e instanceof shoppers.SessionLimitReached) {
        throw new HeadlessError(429, 'too-many-sessions', e.message);
    }
    if (e instanceof errors.ApiError || e instanceof errors.TransportError) {
        logger.error('Pay.com headless call failed', { order_id: order ? order.orderNo : null, error: e });
        throw new HeadlessError(503, 'pay-com-unavailable', messages.text('payment.unavailable'));
    }
    throw e;
}

/**
 * Express checkout after a decline: the order of the last try has the basket. It is failed once nothing
 * can be paid on it, and gives the basket back.
 * @param {string} orderNo - that order
 * @throws {HeadlessError} 409 when its payment is still processed or went through
 */
function giveUp(orderNo) {
    var order = orderOf(orderNo);
    if (util.enumValue(order.status) === Order.ORDER_STATUS_CREATED) {
        var left = sessions.abandon(order, true);
        if (left.inProgress) {
            throw new HeadlessError(409, 'payment-in-flight', messages.text('payment.processing'));
        }
    }
    if (returns.confirmable(orderIndex.order(order.orderNo))) {
        throw new HeadlessError(409, 'order-closed', messages.text('payment.paid'));
    }
}

module.exports = {
    HeadlessError: HeadlessError,
    TYPE: TYPE,
    calculate: calculate,

    // POST /baskets/{basketId}/payment-session: the basket's session, at what PAY_COM will pay. With
    // orderNo, a declined express try's order, which gives the basket back first.
    basketSession: function (basketId, body) {
        ready();
        var declined = body && body.orderNo ? String(body.orderNo) : '';
        if (declined) {
            try {
                giveUp(declined);
            } catch (e) {
                settleError(e);
            }
        }
        var basket = declined ? basketBack(basketId) : basketOf(basketId);
        var who = shopper();
        // At what the PAY_COM instrument will pay, or the basket total before there is one (express
        // buttons on the cart); attachOrder ties the session to the order's exact amount either way.
        var kept = basketSlot(basket.UUID, who);
        try {
            var mount = forBrowser(sessions.forBasket(basket, kept, whom(who, kept)));
            mount.basketId = String(basket.UUID);
            // The storefront's payment form: card fields or the drop-in, each method an option of its own
            // or one option with the list, and the options the account offers. The session still decides,
            // in the browser, which of them show.
            mount.options = require('*/cartridge/scripts/pay_com/paymentOptions').checkout();
            return mount;
        } catch (e) {
            return settleError(e);
        }
    },

    // POST /orders/{orderNo}/payment-session: ties the basket's session to the order Shopper Orders
    // created (or, for an order tied already, confirms or renews its session for another try).
    attachOrder: function (orderNo, body) {
        ready();
        var input = body || {};
        var order = orderOf(orderNo);
        var who = shopper();
        var status = util.enumValue(order.status);
        if (status !== Order.ORDER_STATUS_CREATED) {
            if (returns.confirmable(order)) {
                return alreadyPaid(order);
            }
            throw new HeadlessError(409, 'order-closed', messages.text('order.closed'));
        }
        var source = savedSource(who, input.savedCardId);
        var shown = input.sessionId ? String(input.sessionId) : '';
        var kept = slot('basket-' + String(input.basketId || ('order-' + order.orderNo)), who);
        var target = whom(who, kept);
        // The slot knows the order its session is tied to: basketSlot().
        var tie = function (session) {
            var tied = session;
            tied.order_no = String(order.orderNo);
            kept.set(tied);
            return tied;
        };
        try {
            if (order.custom.pay_com_session_id) {
                var current = kept.get();
                if (current && current.session_id === order.custom.pay_com_session_id && sessions.confirmOrderSession(order, shown)) {
                    return payable(order, current, true, source);
                }
                return payable(order, tie(sessions.forOrder(order, kept, target)), false, source);
            }
            var attached = sessions.attach(order, kept, shown, target);
            if (input.express && !attached.sameSession) {
                // The wallet sheet's session couldn't take the order: never let it pay another session.
                giveBack(order, 'No payment: the express session could not take the order.', true);
                throw new HeadlessError(409, 'express-session-changed', messages.text('payment.incomplete'));
            }
            return payable(order, tie(attached.session), attached.sameSession, source);
        } catch (e) {
            if (e instanceof HeadlessError) {
                throw e;
            }
            if (e instanceof sessions.AlreadyPaid) {
                return alreadyPaid(e.order);
            }
            // Whatever went wrong: an order no session was tied to can't be paid, and has the basket.
            var fresh = orderIndex.order(order.orderNo);
            if (fresh && !fresh.custom.pay_com_session_id && util.enumValue(fresh.status) === Order.ORDER_STATUS_CREATED) {
                giveBack(fresh, 'No payment: ' + e.message, true);
            }
            return settleError(e, order);
        }
    },

    // POST /returns: the storefront's return page hands over the token from its URL.
    finishReturn: function (body) {
        var input = body || {};
        var token = String(input.token || '');
        var round = Math.max(0, parseInt(input.round || '0', 10) || 0);
        var who = shopper();
        var named = returns.orderFor(token);
        if (named && !owns(named, who)) {
            // Someone else's token: as if it were unknown.
            return { action: 'cart', orderNo: null, message: messages.text('order.unknown') };
        }
        var decision = returns.handle(token, round);
        var answer = { action: decision.action, orderNo: decision.order && decision.action === 'confirm' ? String(decision.order.orderNo) : null };
        if (decision.message) {
            answer.message = decision.message;
        }
        if (decision.action === 'wait') {
            answer.round = round + 1;
            answer.retryAfterMs = 2000;
        }
        return answer;
    },

    // POST /baskets/{basketId}/express-quote: totals and shipping options at an address, re-priced.
    expressQuote: function (basketId, body) {
        ready();
        var input = body || {};
        var scope = SCOPES.indexOf(String(input.scope || '')) === -1 ? 'cart' : String(input.scope);
        if (!config.express(scope)) {
            throw new HeadlessError(404, 'express-disabled', messages.text('order.express'));
        }
        var basket = basketOf(basketId);
        var address = input.address && typeof input.address === 'object' ? input.address : null;
        var optionId = input.shippingOptionId ? String(input.shippingOptionId) : null;
        // At the top of the checkout the basket keeps the shopper's own address and shipping method until
        // the sheet is approved (express-payer).
        var quote = scope === 'checkout'
            ? expressBasket.quoteKeeping(basket, address, optionId, calculate)
            : expressBasket.quote(basket, address, optionId, calculate);
        quote.request = { shipping: !!basket.defaultShipment, email: true, phone: true };
        return quote;
    },

    // POST /baskets/{basketId}/express-payer: the approved sheet fills the basket; Shopper Orders then
    // creates the order and attachOrder (express: true) ties the buttons' session to it.
    expressPayer: function (basketId, body) {
        ready();
        var basket = basketOf(basketId);
        var payer = body && body.payer && typeof body.payer === 'object' ? body.payer : null;
        var ship = payer ? payer.shippingAddress || null : null;
        var bill = payer ? payer.billingAddress || ship : null;
        if (!payer || !payer.email || !bill || (!ship && basket.defaultShipment)) {
            throw new HeadlessError(400, 'payer-incomplete', messages.text('order.failed'));
        }
        expressBasket.applyPayer(basket, payer, calculate);
        return { total: money.decimalOf(basket.totalGrossPrice), currency: String(basket.currencyCode).toLowerCase() };
    },

    // GET /saved-cards: the registered shopper's cards for this environment.
    savedCards: function () {
        var who = shopper();
        if (!savedCards.eligible(who)) {
            throw new HeadlessError(403, 'not-registered', messages.text('account.signincards'));
        }
        return { cards: savedCards.list(who) };
    },

    // POST /saved-cards/sync: the wallet matches Pay.com's list, then the cards.
    syncSavedCards: function () {
        var who = shopper();
        if (!savedCards.eligible(who)) {
            throw new HeadlessError(403, 'not-registered', messages.text('account.signincards'));
        }
        savedCards.sync(who);
        return { cards: savedCards.list(who) };
    },

    // DELETE /saved-cards/{cardId}: at Pay.com and in the wallet.
    deleteSavedCard: function (cardId) {
        var who = shopper();
        if (!savedCards.find(who, String(cardId || ''))) {
            throw new HeadlessError(404, 'card-not-found', messages.text('account.cardunknown'));
        }
        if (!savedCards.remove(who, String(cardId))) {
            throw new HeadlessError(503, 'pay-com-unavailable', messages.text('payment.unavailable'));
        }
        return { deleted: true };
    },

    // POST /saved-cards/setup: a setup session to add a card from the account page.
    startCardSetup: function () {
        ready();
        var who = shopper();
        if (!savedCards.eligible(who)) {
            throw new HeadlessError(403, 'not-registered', messages.text('account.signinsave'));
        }
        var base = config.headlessCardReturnUrl();
        if (!base) {
            throw new HeadlessError(503, 'pay-com-unavailable', messages.text('payment.unavailable'));
        }
        try {
            var setup = savedCards.startSetup(who, function (token) {
                return base + (base.indexOf('?') === -1 ? '?' : '&') + 't=' + encodeURIComponent(token);
            }, slot('setup-' + String(who.ID), who), 'customer:' + String(who.ID));
            return {
                setupId: setup.setupId, clientSecret: setup.clientSecret, returnUrl: setup.returnUrl, sdkUrl: config.sdkUrl()
            };
        } catch (e) {
            return settleError(e);
        }
    },

    // POST /saved-cards/setup-result: back from the setup session; the card is read from Pay.com.
    finishCardSetup: function (body) {
        var who = shopper();
        if (!savedCards.eligible(who)) {
            throw new HeadlessError(403, 'not-registered', messages.text('account.signinsave'));
        }
        try {
            return savedCards.finishSetup(who, String((body && body.token) || ''), slot('setup-' + String(who.ID), who));
        } catch (e) {
            return settleError(e);
        }
    }
};
