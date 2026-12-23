'use strict';

/**
 * Payment sessions for baskets and orders: order-first on B2C Commerce.
 *
 * - forBasket(): the basket's session, created with the basket total and reused (PATCHed to a new
 *   total) while the shopper, currency, environment and save mode stay the same. Kept in
 *   session.privacy, which outlives the basket (createOrder consumes it).
 * - attach(): ties the basket's session to the order PlaceOrder just created, at the exact amount,
 *   reference and metadata. A session that can't take it is settled first: if it paid an order of the
 *   same cart, that order is the payment and the new one the duplicate; otherwise the order gets a new
 *   session. A session is never replaced while a bank payment on it waits for its funds (for days), nor
 *   when Pay.com's answer leaves that open. One the shopper left unfinished (a card confirmation, a
 *   wallet's page) doesn't lock them out: should it arrive after all, the Finalizer takes it or gives it
 *   back.
 * - abandon(): the shopper left an unpaid order: block its session, finalize, and fail only an order
 *   that is still unpaid (the basket comes back).
 *
 * What is kept about a session has its age (created_at): after a day (sessionLifetime.js), or without
 * one, it is replaced.
 *
 * Where a session is kept: a string key is a slot in session.privacy (the SFRA storefront); a headless
 * checkout (SCAPI) passes a slot of its own, {get(), set(value)}, because SCAPI requests share no
 * storefront session. A session's channel ("sfra" or "scapi") decides where the shopper returns.
 */

var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var URLUtils = require('dw/web/URLUtils');
var UUIDUtils = require('dw/util/UUIDUtils');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var shoppers = require('*/cartridge/scripts/pay_com/customer');
var errors = require('*/cartridge/scripts/pay_com/errors');
var lock = require('*/cartridge/scripts/pay_com/lock');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');
var money = require('*/cartridge/scripts/pay_com/money');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var sessionLifetime = require('*/cartridge/scripts/pay_com/sessionLifetime');
var states = require('*/cartridge/scripts/pay_com/states');
var util = require('*/cartridge/scripts/pay_com/util');

var SessionRelease = states.SessionRelease;

var CART = 'pay_com_cart_session';
var EXPRESS_PRODUCT = 'pay_com_express_session';
var PENDING_ORDER = 'pay_com_pending_order';

var SAVE_OFF = 'off';
var SAVE_OPTIONAL = 'optional';

/**
 * A payment on the session is being processed: wait for it, never replace the session.
 * @constructor
 */
function PaymentInFlight() {
    this.name = 'PaymentInFlight';
    this.message = messages.text('payment.processing');
}
PaymentInFlight.prototype = Object.create(Error.prototype);

/**
 * The shopper already paid for this cart, on another order: show that one.
 * @constructor
 * @param {dw.order.Order} order - the paid order
 */
function AlreadyPaid(order) {
    this.name = 'AlreadyPaid';
    this.message = messages.text('payment.paid');
    this.order = order;
}
AlreadyPaid.prototype = Object.create(Error.prototype);

/**
 * The order can't be paid any more: its payment failed and the shopper has the basket back.
 * @constructor
 */
function OrderClosed() {
    this.name = 'OrderClosed';
    this.message = messages.text('payment.incomplete');
}
OrderClosed.prototype = Object.create(Error.prototype);

var SFRA = 'sfra';
var SCAPI = 'scapi';

/**
 * What a slot keeps: session.privacy under a key, or a headless slot.
 * @param {string|Object} key - privacy key, or {get(), set(value)}
 * @returns {Object|null} stored session
 */
function stored(key) {
    var value = typeof key === 'object' && key ? key.get() : util.parseJson(session.privacy[key], null);
    return value && typeof value === 'object' ? value : null;
}

/**
 * Keeps (or forgets) a session in a slot.
 * @param {string|Object} key - privacy key, or {get(), set(value)}
 * @param {Object|null} value - session
 */
function store(key, value) {
    if (typeof key === 'object' && key) {
        key.set(value || null);
        return;
    }
    session.privacy[key] = value ? JSON.stringify(value) : null;
}

/**
 * Where the session is: a key is only good in its own stack and environment.
 * @returns {string} "production/sandbox"
 */
function where() {
    return config.stack() + '/' + config.environment();
}

/**
 * The URL the shopper returns to. The random token is the only thing that names the order there.
 * SFRA: PayDotCom-Return. Headless: the storefront's own return page (a site preference), which hands
 * the token to the Custom API's /returns.
 * @param {string} token - return token
 * @param {string} [channel] - sfra (default) or scapi
 * @returns {string} absolute URL
 */
function returnUrl(token, channel) {
    if (channel === SCAPI) {
        var base = config.headlessReturnUrl();
        if (!base) {
            throw new Error('No headless return URL is configured (pay_com_headless_return_url).');
        }
        return base + (base.indexOf('?') === -1 ? '?' : '&') + 't=' + encodeURIComponent(token);
    }
    return URLUtils.https('PayDotCom-Return', 't', token).toString();
}

/**
 * The save mode for a shopper, for the form only: the drop-in shows its "save card" box, and a session
 * reports the card of a shopper who ticked it (savedPaymentMethod()). The session itself says nothing
 * about it: setup_future_usage would save every card, ticked or not. Saving needs a registered
 * customer, the preference, and the drop-in (secure card fields have no "save card" checkbox yet).
 * @param {dw.customer.Customer} shopper - customer
 * @returns {string} off or optional
 */
function saveMode(shopper) {
    var who = shopper || (typeof customer !== 'undefined' && customer ? customer : session.customer);
    var registered = !!(who && who.registered && who.authenticated !== false);
    return registered && config.savedCards() && config.paymentForm() === 'dropin' ? SAVE_OPTIONAL : SAVE_OFF;
}

/**
 * Who a session is for. SFRA: the storefront session's shopper. Headless: given by the caller.
 * @param {Object} [who] - {reference, mode, channel, visitor}
 * @returns {Object} complete
 */
function forWhom(who) {
    var given = who || {};
    return {
        reference: given.reference || shoppers.reference(null),
        mode: given.mode || saveMode(null),
        channel: given.channel || SFRA,
        visitor: given.visitor || null
    };
}

/**
 * Creates a session.
 * @param {number} amount - minor units
 * @param {string} currency - lower-case ISO 4217
 * @param {Object} extra - order fields, when the order exists
 * @param {Object} who - forWhom()
 * @returns {Object} what is kept about it
 */
function create(amount, currency, extra, who) {
    shoppers.takeSession(who.visitor);
    var mode = who.mode;
    var reference = who.reference;
    var token = util.randomToken(30);
    var params = {
        amount: amount,
        currency: currency,
        exponent: money.exponent(currency),
        customer_reference_id: reference,
        capture: config.captureAutomatically(),
        return_url: returnUrl(token, who.channel),
        metadata: { source: config.PLATFORM }
    };
    Object.keys(extra || {}).forEach(function (key) {
        params[key] = extra[key];
    });
    var created = app.client().createPaymentSession(params, 'session-' + String(UUIDUtils.createUUID()));
    if (!created.clientSecret) {
        throw new Error('Pay.com did not return a client secret.');
    }
    return {
        session_id: created.id,
        client_secret: created.clientSecret,
        return_token: token,
        amount: amount,
        currency: currency,
        customer_reference: reference,
        save_card: mode,
        where: where(),
        channel: who.channel,
        created_at: Date.now()
    };
}

/**
 * Whether a kept session was blocked with an order it was tied to.
 * @param {Object} kept - stored session
 * @returns {boolean} whether it was
 */
function blocked(kept) {
    var orderNo = orderIndex.bySession(kept.session_id);
    var order = orderNo ? orderIndex.order(orderNo) : null;
    return !!order && !order.custom.pay_com_session_created;
}

/**
 * A payment on the order's session is being processed: noted on the order, which waits for it.
 * @param {dw.order.Order} order - order
 */
function markInProgress(order) {
    orderGateway.markInProgress(orderGateway.snapshot(order));
}

/**
 * Makes sure nothing more can be paid on an order's session, before the order gets another one or is
 * failed. An answer that says neither is thrown: then nothing is known, and nothing may be replaced.
 * @param {dw.order.Order} order - order
 * @returns {string} states.SessionRelease: IN_PROGRESS keeps the order waiting, COMPLETED needs the Finalizer
 */
function release(order) {
    var released = app.clientFor(order).releasePaymentSession(order.custom.pay_com_session_id);
    if (released === SessionRelease.IN_PROGRESS) {
        markInProgress(order);
    } else if (released === SessionRelease.RELEASED) {
        // A blocked session still reads "open" and declines every payment: without its age nobody shows it again.
        Transaction.wrap(function () {
            order.custom.pay_com_session_created = null;
        });
    }
    return released;
}

/**
 * The same for a kept session, whether or not an order has it.
 * @param {Object} client - client of the session's environment
 * @param {string} sessionId - ps_…
 * @returns {string} states.SessionRelease
 */
function releaseKept(client, sessionId) {
    var orderNo = orderIndex.bySession(sessionId);
    var order = orderNo ? orderIndex.order(orderNo) : null;
    return order && order.custom.pay_com_session_id === sessionId ? release(order) : client.releasePaymentSession(sessionId);
}

/**
 * Whether an API error leaves open what became of the request: then nothing may be replaced over it.
 * @param {Error} e - error
 * @returns {boolean} whether it does
 */
function unclear(e) {
    return !(e instanceof errors.ApiError) || (e.isRetryable() && !e.isSessionAlreadyProcessed());
}

/**
 * A session for an amount, kept under a key: the stored one when it can take it, else a new one.
 * @param {string|Object} key - privacy key or slot
 * @param {number} amount - minor units
 * @param {string} currency - lower-case ISO 4217
 * @param {Object} [whom] - {reference, mode, channel, visitor}; the storefront session's shopper by default
 * @returns {Object} the stored session
 */
function reusable(key, amount, currency, whom) {
    var who = forWhom(whom);
    var current = stored(key);
    var same = current && current.customer_reference === who.reference && current.save_card === who.mode
        && current.where === where() && current.currency === currency && (current.channel || SFRA) === who.channel
        && sessionLifetime.isFresh(current.created_at) && !blocked(current);
    if (same) {
        var client = app.client();
        try {
            // Also at the same amount: a session that failed, expired or was paid meanwhile refuses it.
            client.updatePaymentSession(current.session_id, { amount: amount, currency: currency });
            current.amount = amount;
            store(key, current);
            return current;
        } catch (e) {
            if (unclear(e)) {
                throw e;
            }
        }
        // Expired, failed, paid or left unfinished: a new one, unless a bank payment on it waits for its funds.
        if (releaseKept(client, current.session_id) === SessionRelease.IN_PROGRESS) {
            throw new PaymentInFlight();
        }
    }
    var created = create(amount, currency, {}, who);
    store(key, created);
    return created;
}

/**
 * The fields that tie a session to an order: exact amount, reference, metadata, billing and shipping.
 * @param {dw.order.Order} order - order
 * @returns {Object} PATCH body
 */
function orderFields(order) {
    var currency = String(order.currencyCode).toLowerCase();
    var fields = {
        amount: orderGateway.amountOf(order),
        currency: currency,
        // The one it has, whatever the prefix is now: a payment on an earlier session is checked by it.
        reference: order.custom.pay_com_reference || config.referencePrefix() + order.orderNo,
        description: 'Order ' + order.orderNo,
        metadata: {
            order_id: String(order.orderNo),
            order_number: String(order.orderNo),
            order_uuid: String(order.UUID),
            source: config.PLATFORM,
            site: Site.getCurrent().getID(),
            plugin_version: config.VERSION
        }
    };
    var details = require('*/cartridge/scripts/pay_com/addresses').forOrder(order);
    if (details.billing_details) {
        fields.billing_details = details.billing_details;
    }
    if (details.shipping) {
        fields.shipping = details.shipping;
    }
    return fields;
}

/**
 * The products and quantities a basket buys.
 * @param {dw.order.LineItemCtnr} ctnr - basket or order
 * @returns {string} text
 */
function linesOf(ctnr) {
    return util.toArray(ctnr.getProductLineItems()).map(function (pli) {
        return pli.productID + 'x' + (pli.quantityValue !== undefined ? pli.quantityValue : pli.quantity.value);
    }).sort().join('|');
}

/**
 * A hash of what the basket buys, so a second order of the same cart is recognized.
 * @param {dw.order.LineItemCtnr} ctnr - basket or order
 * @returns {string} hash
 */
function cartHash(ctnr) {
    return util.sha256Hex(linesOf(ctnr) + '|' + money.ofMoney(ctnr.totalGrossPrice) + '|' + ctnr.currencyCode).substring(0, 32);
}

/**
 * A hash of who buys which products, whatever they pay in the end: a failed order gives the basket back,
 * and the shopper may change its address before they order again.
 * @param {dw.order.Order} order - order
 * @returns {string|null} hash, or null without a customer
 */
function cartKey(order) {
    var who = order.customer && order.customer.ID ? String(order.customer.ID) : '';
    return who ? util.sha256Hex(who + '|' + linesOf(order)).substring(0, 32) : null;
}

/**
 * Records the session on the order and the index. Unpaid orders it was tied to before let go of it.
 * @param {dw.order.Order} order - order
 * @param {Object} kept - stored session
 * @param {string} reference - the order's reference
 */
function saveOnOrder(order, kept, reference) {
    orderIndex.othersWithSession(kept.session_id, order.orderNo).forEach(function (otherNo) {
        var other = orderIndex.order(otherNo);
        var status = other ? util.enumValue(other.status) : null;
        Transaction.wrap(function () {
            if ((status === Order.ORDER_STATUS_CREATED || status === Order.ORDER_STATUS_FAILED) && !other.custom.pay_com_payment_id) {
                other.custom.pay_com_session_id = null;
                orderGateway.note(other, 'The shopper changed their cart: its Pay.com session now pays order ' + order.orderNo + '.');
            }
        });
        orderIndex.put(otherNo, { sessionId: null });
    });
    var headless = kept.channel === SCAPI;
    Transaction.wrap(function () {
        order.custom.pay_com_session_id = kept.session_id;
        order.custom.pay_com_reference = reference;
        order.custom.pay_com_return_token_hash = util.sha256Hex(kept.return_token);
        order.custom.pay_com_customer_reference = kept.customer_reference;
        order.custom.pay_com_save_mode = kept.save_card;
        order.custom.pay_com_environment = kept.where;
        order.custom.pay_com_cart_hash = cartHash(order);
        order.custom.pay_com_session_created = kept.created_at ? new Date(kept.created_at) : null;
        order.custom.pay_com_in_progress_since = null;
    });
    orderIndex.put(order.orderNo, {
        sessionId: kept.session_id,
        tokenHash: util.sha256Hex(kept.return_token),
        orderToken: order.orderToken,
        cartKey: cartKey(order),
        state: 'pending',
        watchUntil: orderIndex.inDays(2)
    });
    if (!headless) {
        session.privacy[PENDING_ORDER] = String(order.orderNo);
    }
}

/**
 * The cart's session can't take the order. If it completed, it paid an order: this one (whose return
 * never arrived), or an earlier order of the same cart (a resubmit after paying). Settle that order and
 * show it; the new order is the duplicate. Otherwise nothing can be paid on it any more.
 * @param {Object} kept - the cart's session
 * @param {dw.order.Order} order - the order being placed
 * @throws {AlreadyPaid} when the cart was paid already
 * @throws {PaymentInFlight} while a payment on it is processed
 */
function settleUnusable(kept, order) {
    var client = app.clientAt(kept.where);
    if (!client) {
        return;
    }
    var released = releaseKept(client, kept.session_id);
    if (released === SessionRelease.IN_PROGRESS) {
        throw new PaymentInFlight();
    }
    if (released === SessionRelease.RELEASED) {
        return;
    }
    var paidSession = client.getPaymentSession(kept.session_id);
    var paidNo = paidSession.metadata ? String(paidSession.metadata.order_id || '') : '';
    var paid = paidNo ? orderIndex.order(paidNo) : null;
    if (!paid || !orderGateway.instrument(paid)) {
        return;
    }
    var same = String(paid.orderNo) === String(order.orderNo);
    if (!same && paid.custom.pay_com_cart_hash !== cartHash(order)) {
        return;
    }
    var result = app.finalize(paid, 'resubmit');
    if (!result.isSuccessful() && result.outcome !== states.Outcome.NEEDS_REVIEW) {
        return;
    }
    if (!same) {
        Transaction.wrap(function () {
            orderGateway.note(order, 'Not paid: the shopper already paid for the same cart in order ' + paid.orderNo + '.');
            OrderMgr.failOrder(order, false);
        });
        orderIndex.put(order.orderNo, { state: 'failed', watchUntil: null });
    }
    throw new AlreadyPaid(paid);
}

/**
 * A new session for the order, tied to it from the start.
 * @param {dw.order.Order} order - order
 * @param {Object} fields - orderFields()
 * @param {Object} who - forWhom()
 * @returns {Object} stored session
 */
function createForOrder(order, fields, who) {
    var extra = {};
    Object.keys(fields).forEach(function (key) {
        if (key !== 'amount' && key !== 'currency') {
            extra[key] = fields[key];
        }
    });
    var created = create(fields.amount, fields.currency, extra, who);
    saveOnOrder(order, created, fields.reference);
    return created;
}

/**
 * Who the order's next session is for: like the slot's session, else the storefront shopper.
 * @param {Object|null} current - the slot's session
 * @param {Object} [whom] - the caller's forWhom() input
 * @returns {Object} forWhom()
 */
function nextFor(current, whom) {
    var given = {};
    Object.keys(whom || {}).forEach(function (key) {
        given[key] = whom[key];
    });
    if (current && !given.mode) {
        given.mode = current.save_card;
    }
    if (current && !given.channel) {
        given.channel = current.channel;
    }
    return forWhom(given);
}

/**
 * The shopper's pending (CREATED) Pay.com order in this storefront session.
 * @returns {dw.order.Order|null} order
 */
function pendingOrder() {
    var orderNo = session.privacy[PENDING_ORDER];
    var order = orderNo ? orderIndex.order(orderNo) : null;
    if (!order || util.enumValue(order.status) !== Order.ORDER_STATUS_CREATED || !orderGateway.instrument(order)) {
        return null;
    }
    return order;
}

/**
 * Forgets an order that is closed or paid, and its session.
 * @param {dw.order.Order} order - order
 */
function forget(order) {
    // A job (the reconciler) has no shopper session.
    if (typeof session === 'undefined' || !session || !session.privacy) {
        return;
    }
    if (session.privacy[PENDING_ORDER] === String(order.orderNo)) {
        session.privacy[PENDING_ORDER] = null;
    }
    var cart = stored(CART);
    if (cart && cart.session_id === order.custom.pay_com_session_id) {
        store(CART, null);
    }
}

/**
 * Fails an order nobody can pay any more. Under the order's lock, and only while it is still unpaid.
 * @param {dw.order.Order} order - order
 * @param {boolean} reopenBasket - give the shopper the basket back
 * @param {string} why - note
 */
function fail(order, reopenBasket, why) {
    lock.synchronized('finalize-' + order.orderNo, function () {
        var fresh = orderIndex.order(order.orderNo);
        if (fresh && util.enumValue(fresh.status) === Order.ORDER_STATUS_CREATED) {
            Transaction.wrap(function () {
                OrderMgr.failOrder(fresh, reopenBasket);
                fresh.custom.pay_com_in_progress_since = null;
                orderGateway.note(fresh, why);
            });
            orderIndex.put(fresh.orderNo, { state: 'failed', watchUntil: orderIndex.inDays(2) });
        }
    });
}

/**
 * The shopper left an unpaid order. Make sure nothing more can be paid on its session first (a payment
 * in progress keeps the order), finalize, and fail only a still-unpaid order.
 * @param {dw.order.Order} order - CREATED order
 * @param {boolean} reopenBasket - give the shopper the basket back
 * @returns {Object} {left: boolean, inProgress: boolean, result: finalize result or null}
 */
function abandon(order, reopenBasket) {
    var released = order.custom.pay_com_session_id ? release(order) : SessionRelease.RELEASED;
    if (released === SessionRelease.IN_PROGRESS) {
        return { left: false, inProgress: true, result: null };
    }
    var result = app.finalize(order, 'abandon');
    if (result.outcome === states.Outcome.FAILED) {
        // Declined or expired: the Finalizer failed the order.
        forget(order);
        return { left: true, inProgress: false, result: result };
    }
    var unpaid = result.outcome === states.Outcome.PENDING || result.outcome === states.Outcome.NO_SESSION;
    if (!unpaid || released === SessionRelease.COMPLETED) {
        // Paid, or completed with its charge still to come: only the Finalizer decides that.
        return { left: false, inProgress: unpaid, result: result };
    }
    fail(order, reopenBasket, 'Pay.com: the shopper left without paying; the session was blocked.');
    forget(order);
    logger.info('Pay.com order left unpaid', { order_id: order.orderNo });
    return { left: true, inProgress: false, result: result };
}

/**
 * Express checkout after a decline: the order of the first try has taken the cart, and the shopper taps
 * a button again, maybe with another address. That order is failed and gives the cart back; its session,
 * which the buttons still show, goes to the next order while it can be paid.
 * @param {dw.order.Order} order - the first try's order (CREATED)
 * @param {string} shownSessionId - the session the buttons pay on
 * @returns {boolean} whether the cart is back
 * @throws {PaymentInFlight} while the first try is a bank payment that waits for its funds
 */
function takeBack(order, shownSessionId) {
    var sessionId = order.custom.pay_com_session_id;
    if (!sessionId || !shownSessionId || !util.constantTimeEquals(sessionId, shownSessionId)) {
        return false;
    }
    var client = app.clientFor(order);
    var usable = false;
    try {
        var current = client.getPaymentSession(sessionId);
        usable = current.status === 'open' && !client.isPaymentInProgress(current);
    } catch (e) {
        // Pay.com stops showing a session whose payment ended in an error.
        if (!(e instanceof errors.ApiError) || e.httpStatus !== 404) {
            throw e;
        }
    }
    if (!usable) {
        // No tries left, left unfinished, or paid after all.
        var left = abandon(order, true);
        if (left.inProgress) {
            throw new PaymentInFlight();
        }
        return left.left;
    }
    fail(order, true, 'Pay.com: the payment was not completed; the shopper tries again with express checkout.');
    if (typeof session !== 'undefined' && session && session.privacy && session.privacy[PENDING_ORDER] === String(order.orderNo)) {
        session.privacy[PENDING_ORDER] = null;
    }
    return true;
}

module.exports = {
    CART: CART,
    EXPRESS_PRODUCT: EXPRESS_PRODUCT,
    PENDING_ORDER: PENDING_ORDER,
    SAVE_OFF: SAVE_OFF,
    SAVE_OPTIONAL: SAVE_OPTIONAL,
    SFRA: SFRA,
    SCAPI: SCAPI,
    PaymentInFlight: PaymentInFlight,
    AlreadyPaid: AlreadyPaid,
    OrderClosed: OrderClosed,
    stored: stored,
    store: store,
    saveMode: saveMode,
    orderFields: orderFields,
    cartHash: cartHash,
    pendingOrder: pendingOrder,
    abandon: abandon,
    release: release,
    takeBack: takeBack,
    returnUrl: returnUrl,

    // Where the shopper returns from a session: its own channel's return page.
    returnUrlOf: function (kept) {
        return returnUrl(kept.return_token, kept.channel);
    },

    // The basket's session at the amount the Pay.com instrument (or the basket) will pay. A headless
    // checkout passes its slot and who the session is for.
    forBasket: function (basket, slot, whom) {
        return reusable(slot || CART, orderGateway.amountOf(basket), String(basket.currencyCode).toLowerCase(), whom);
    },

    // A product's express session (Buy Now on the product page leaves the cart's session alone).
    forExpressProduct: function (amount, currency) {
        return reusable(EXPRESS_PRODUCT, amount, String(currency).toLowerCase());
    },

    // Ties the session the page shows (under key) to the order PlaceOrder created. Returns
    // {session: stored session, sameSession: whether the page's form can pay it as mounted}.
    attach: function (order, key, shownSessionId, whom) {
        var fields = orderFields(order);
        var current = stored(key || CART);
        var usable = current && current.where === where() && current.currency === fields.currency
            && sessionLifetime.isFresh(current.created_at) && !blocked(current);
        if (usable) {
            try {
                app.client().updatePaymentSession(current.session_id, fields);
                saveOnOrder(order, current, fields.reference);
                return { session: current, sameSession: !shownSessionId || shownSessionId === current.session_id };
            } catch (e) {
                if (unclear(e)) {
                    throw e;
                }
                Transaction.wrap(function () {
                    orderGateway.note(order, 'The Pay.com session could not be updated (' + e.message + '); it gets a new one.');
                });
            }
        }
        if (current) {
            // Paid, blocked, expired or too old. A paid one may be this cart's payment: settle it first.
            settleUnusable(current, order);
        }
        var created = createForOrder(order, fields, nextFor(current, whom));
        store(key || CART, created);
        return { session: created, sameSession: false };
    },

    // The order's session for a page that pays it again (a retry after a declined card, a remount):
    // a fresh client secret when it is still open, else a new session tied to the order.
    forOrder: function (order, key, whom) {
        var slot = key || CART;
        var fields = orderFields(order);
        var client = app.clientFor(order);
        var currentId = order.custom.pay_com_session_id;
        var kept = stored(slot);
        if (currentId && kept && kept.session_id === currentId && sessionLifetime.isFresh(order.custom.pay_com_session_created)) {
            try {
                kept.client_secret = client.refreshPaymentSession(currentId);
                client.updatePaymentSession(currentId, fields);
                kept.created_at = Date.now();
                store(slot, kept);
                Transaction.wrap(function () {
                    order.custom.pay_com_session_created = new Date(kept.created_at);
                });
                return kept;
            } catch (e) {
                if (unclear(e)) {
                    throw e;
                }
            }
        }
        if (currentId) {
            var released = release(order);
            if (released === SessionRelease.IN_PROGRESS) {
                throw new PaymentInFlight();
            }
            if (released === SessionRelease.COMPLETED) {
                var result = app.finalize(order, 'resubmit');
                if (result.isSuccessful() || result.outcome === states.Outcome.NEEDS_REVIEW) {
                    throw new AlreadyPaid(order);
                }
                if (result.outcome === states.Outcome.PENDING) {
                    // Its charge is still to come.
                    throw new PaymentInFlight();
                }
                forget(order);
                throw new OrderClosed();
            }
        }
        var created = createForOrder(order, fields, nextFor(kept, whom));
        store(slot, created);
        return created;
    },

    // Before paying an order again: the page's session is the order's, at its exact total. Not while a
    // payment on it runs, which forOrder() then settles or leaves behind.
    confirmOrderSession: function (order, shownSessionId) {
        var currentId = order.custom.pay_com_session_id;
        if (!currentId || !shownSessionId || !util.constantTimeEquals(currentId, shownSessionId)
            || !sessionLifetime.isFresh(order.custom.pay_com_session_created)) {
            return false;
        }
        try {
            app.clientFor(order).updatePaymentSession(currentId, orderFields(order));
        } catch (e) {
            if (unclear(e)) {
                throw e;
            }
            return false;
        }
        return true;
    },

    // The order is paid: the cart's session is spent.
    forgetCart: function () {
        store(CART, null);
        session.privacy[PENDING_ORDER] = null;
    }
};
