'use strict';

/**
 * Pay.com's storefront routes.
 *
 * Session (POST, CSRF, rate-limited): the cart's session: the payment step asks the SDK which options it
 * offers, and the review step's payment form mounts on it (with the option picked).
 * Return (GET): where the shopper lands after paying; the Finalizer decides (scripts/pay_com/returns).
 * Webhook (POST): the signed webhook; the signature is the authentication, so no CSRF token.
 * Express* (express checkout), AppleDomain (Apple Pay's file), AddCard and CardSaved (My Account),
 * ConnectReturn (back from Connect with Pay.com, on to Business Manager).
 */

var server = require('server');
var BasketMgr = require('dw/order/BasketMgr');
var CSRFProtection = require('dw/web/CSRFProtection');
var Resource = require('dw/web/Resource');
var URLUtils = require('dw/web/URLUtils');

/**
 * Answers a JSON error with a status code and stops the route.
 * @param {Object} res - SFRA response
 * @param {number} status - HTTP status
 * @param {string} message - for the shopper
 */
function fail(res, status, message) {
    res.setStatusCode(status);
    res.json({ error: true, errorMessage: message });
}

/**
 * Whether Pay.com can take payments now.
 * @returns {boolean} enabled and has a key
 */
function ready() {
    return require('*/cartridge/scripts/pay_com/config').isConfigured();
}

/**
 * What the payment form mounts with.
 * @param {Object} kept - stored session
 * @param {dw.order.LineItemCtnr} [ctnr] - the basket or order it pays: its PAY_COM instrument says which
 *     option the shopper picked on the payment step
 * @returns {Object} for the browser
 */
function forBrowser(kept, ctnr) {
    var config = require('*/cartridge/scripts/pay_com/config');
    var pi = ctnr ? require('*/cartridge/scripts/pay_com/orderGateway').instrument(ctnr) : null;
    return {
        error: false,
        sessionId: kept.session_id,
        clientSecret: kept.client_secret,
        saveCard: kept.save_card,
        amount: require('*/cartridge/scripts/pay_com/money').fromMinorUnits(kept.amount, kept.currency),
        currency: kept.currency,
        sdkUrl: config.sdkUrl(),
        method: pi && pi.custom.pay_com_method ? String(pi.custom.pay_com_method) : ''
    };
}

server.post('Session', server.middleware.https, function (req, res, next) {
    if (!CSRFProtection.validateRequest()) {
        fail(res, 403, Resource.msg('pay_com.error.expired', 'pay_com', 'Your session expired. Please reload the page.'));
        return next();
    }
    if (!ready()) {
        fail(res, 503, Resource.msg('pay_com.error.unavailable', 'pay_com', 'Pay.com is not available right now.'));
        return next();
    }
    var sessions = require('*/cartridge/scripts/pay_com/sessions');
    var shoppers = require('*/cartridge/scripts/pay_com/customer');
    var placement = require('*/cartridge/scripts/pay_com/placement');
    var basket = BasketMgr.getCurrentBasket();
    var pending = sessions.pendingOrder();
    try {
        if ((!basket || basket.getProductLineItems().size() === 0) && pending) {
            // The order was created and waits for its payment: the form pays that order.
            res.json(forBrowser(sessions.forOrder(pending), pending));
            return next();
        }
        if (!basket) {
            fail(res, 400, Resource.msg('error.cart.expired', 'cart', null));
            return next();
        }
        var Transaction = require('dw/system/Transaction');
        Transaction.wrap(function () {
            require('*/cartridge/scripts/checkout/checkoutHelpers').calculatePaymentTransaction(basket);
        });
        res.json(forBrowser(sessions.forBasket(basket), basket));
    } catch (e) {
        if (e instanceof sessions.AlreadyPaid) {
            res.json(placement.alreadyPaid(e.order));
        } else if (e instanceof shoppers.SessionLimitReached) {
            fail(res, 429, e.message);
        } else if (e instanceof sessions.PaymentInFlight || e instanceof sessions.OrderClosed) {
            fail(res, 409, e.message);
        } else {
            require('*/cartridge/scripts/pay_com/logger').error('Pay.com session failed', { error: e });
            fail(res, 503, Resource.msg('pay_com.error.unavailable', 'pay_com', 'Pay.com is not available right now.'));
        }
    }
    return next();
});

server.get('Return', server.middleware.https, function (req, res, next) {
    var returns = require('*/cartridge/scripts/pay_com/returns');
    var token = String(req.querystring.t || '');
    var round = parseInt(req.querystring.r || '0', 10) || 0;
    var decision = returns.handle(token, round);
    res.cachePeriod = 0;
    if (decision.action === 'confirm' && decision.message) {
        // Received, but the bank is still processing it: SFRA's confirmation page would say it is paid.
        res.render('pay_com/return/processing', {
            orderID: decision.order.orderNo,
            message: decision.message,
            homeUrl: URLUtils.url('Home-Show').toString()
        });
    } else if (decision.action === 'confirm') {
        res.render('pay_com/return/confirm', {
            orderID: decision.order.orderNo,
            orderToken: decision.order.orderToken,
            confirmUrl: URLUtils.url('Order-Confirm').toString()
        });
    } else if (decision.action === 'wait') {
        res.render('pay_com/return/wait', {
            refreshUrl: URLUtils.https('PayDotCom-Return', 't', token, 'r', String(round + 1)).toString()
        });
    } else {
        session.privacy.pay_com_message = decision.message;
        res.redirect(decision.action === 'payment'
            ? URLUtils.https('Checkout-Begin', 'stage', 'payment').toString()
            : URLUtils.url('Cart-Show').toString());
    }
    return next();
});

server.post('Webhook', function (req, res, next) {
    var webhooks = require('*/cartridge/scripts/pay_com/webhooks');
    var raw = request.httpParameterMap.requestBodyAsString || '';
    var answer = webhooks.receive(String(raw), String(request.httpHeaders.get('pay-signature') || ''));
    res.setStatusCode(answer.status);
    res.json(answer.body);
    return next();
});

server.get('AppleDomain', function (req, res, next) {
    var content = require('*/cartridge/scripts/pay_com/applePay').content();
    if (!content) {
        res.setStatusCode(404);
        res.setContentType('text/plain');
        res.print('');
        return next();
    }
    res.setContentType('text/plain');
    // In hours. B2C Commerce sets Cache-Control itself and refuses it as a header here.
    res.cachePeriod = 1;
    res.setHttpHeader('X-Robots-Tag', 'noindex');
    res.print(content);
    return next();
});

// Back from Pay.com's sign-in: it requires the return under the shop's own address, so
// this passes the query on to Business Manager, which finishes the connect. Only for a state this shop
// issued; the code is useless without the verifier, which never leaves the server.
server.get('ConnectReturn', server.middleware.https, function (req, res, next) {
    var target = require('*/cartridge/scripts/pay_com/connectService').bounceTarget(req.querystring.state);
    if (!target) {
        res.setStatusCode(400);
        res.render('pay_com/connect/expired');
        return next();
    }
    var query = ['code', 'state', 'iss', 'error'].filter(function (name) {
        return req.querystring[name];
    }).map(function (name) {
        return name + '=' + encodeURIComponent(String(req.querystring[name]));
    }).join('&');
    res.redirect(target + (target.indexOf('?') === -1 ? '?' : '&') + query);
    return next();
});

// My Account: save a card on a Pay.com setup session, without paying.
server.get('AddCard', server.middleware.https, function (req, res, next) {
    var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
    var shopper = req.currentCustomer.raw;
    if (!ready() || !savedCards.eligible(shopper)) {
        res.redirect(URLUtils.https('Login-Show'));
        return next();
    }
    var config = require('*/cartridge/scripts/pay_com/config');
    var view = { error: null, configJson: null };
    try {
        var setup = savedCards.startSetup(shopper, function (token) {
            return URLUtils.https('PayDotCom-CardSaved', 't', token).toString();
        });
        view.configJson = JSON.stringify({
            setupId: setup.setupId,
            clientSecret: setup.clientSecret,
            sdkUrl: config.sdkUrl(),
            locale: req.locale && req.locale.id ? req.locale.id : 'default',
            returnUrl: setup.returnUrl
        });
    } catch (e) {
        view.error = e.name === 'SessionLimitReached' ? e.message : Resource.msg('pay_com.error.unavailable', 'pay_com', null);
    }
    res.cachePeriod = 0;
    res.render('pay_com/account/addCard', view);
    return next();
});

// Back from the setup session: the card it saved is read from Pay.com, never from the query.
server.get('CardSaved', server.middleware.https, function (req, res, next) {
    var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
    var shopper = req.currentCustomer.raw;
    if (savedCards.eligible(shopper)) {
        var outcome = { status: 'unknown' };
        try {
            outcome = savedCards.finishSetup(shopper, String(req.querystring.t || ''));
        } catch (e) {
            outcome = { status: 'failed' };
        }
        var messages = { saved: 'pay_com.account.saved', pending: 'pay_com.account.pending' };
        session.privacy.pay_com_message = Resource.msg(messages[outcome.status] || 'pay_com.account.notsaved', 'pay_com', null);
    }
    res.redirect(URLUtils.https('PaymentInstruments-List'));
    return next();
});

/**
 * The express request's scope, product and quantity.
 * @param {Object} params - querystring or form
 * @returns {Object} {scope, pid, qty}
 */
function expressInput(params) {
    var scope = String(params.scope || '');
    return {
        scope: require('*/cartridge/scripts/pay_com/express').SCOPES.indexOf(scope) === -1 ? 'cart' : scope,
        pid: params.pid ? String(params.pid) : '',
        qty: Math.max(1, parseInt(params.qty || '1', 10) || 1)
    };
}

// Express checkout's buttons fetch this (never read from cached HTML): CSRF token, session, quote. After a
// declined payment they mount again and send the session they showed: its order gives the cart back.
server.get('ExpressConfig', server.middleware.https, function (req, res, next) {
    var config = require('*/cartridge/scripts/pay_com/config');
    var input = expressInput(req.querystring);
    res.cachePeriod = 0;
    if (!ready() || !config.express(input.scope)) {
        res.json({ enabled: false });
        return next();
    }
    var express = require('*/cartridge/scripts/pay_com/express');
    try {
        var basket = express.basketFor(input.scope, input.pid, input.qty, String(req.querystring.sessionId || ''));
        if (!basket) {
            res.json({ enabled: false });
            return next();
        }
        var mounted = express.configFor(basket, input.scope);
        res.json({
            enabled: true,
            csrf: { name: CSRFProtection.getTokenName(), token: CSRFProtection.generateToken() },
            sdkUrl: config.sdkUrl(),
            locale: req.locale && req.locale.id ? req.locale.id : 'default',
            sessionId: mounted.sessionId,
            clientSecret: mounted.clientSecret,
            quote: mounted.quote,
            request: mounted.request
        });
    } catch (e) {
        require('*/cartridge/scripts/pay_com/logger').warning('Pay.com express unavailable', { error: e });
        res.json({ enabled: false });
    }
    return next();
});

server.post('ExpressQuote', server.middleware.https, function (req, res, next) {
    if (!CSRFProtection.validateRequest()) {
        fail(res, 403, Resource.msg('pay_com.error.expired', 'pay_com', null));
        return next();
    }
    var express = require('*/cartridge/scripts/pay_com/express');
    var util = require('*/cartridge/scripts/pay_com/util');
    var input = expressInput(req.form);
    var basket = express.basketFor(input.scope, input.pid, input.qty);
    if (!basket) {
        fail(res, 400, Resource.msg('pay_com.express.orderfailed', 'pay_com', null));
        return next();
    }
    res.json(express.quote(basket, util.parseJson(req.form.address, null), req.form.shippingOptionId ? String(req.form.shippingOptionId) : null, input.scope));
    return next();
});

server.post('ExpressPlace', server.middleware.https, function (req, res, next) {
    if (!CSRFProtection.validateRequest()) {
        fail(res, 403, Resource.msg('pay_com.error.expired', 'pay_com', null));
        return next();
    }
    var express = require('*/cartridge/scripts/pay_com/express');
    var util = require('*/cartridge/scripts/pay_com/util');
    var input = expressInput(req.form);
    var basket = express.basketFor(input.scope, input.pid, input.qty);
    var payer = util.parseJson(req.form.payer, null);
    if (!basket || !payer || typeof payer !== 'object') {
        fail(res, 400, Resource.msg('pay_com.express.orderfailed', 'pay_com', null));
        return next();
    }
    try {
        var placed = express.place(basket, payer, input.scope, String(req.form.sessionId || ''), req);
        res.json({ error: false, orderId: placed.orderId, returnUrl: placed.returnUrl });
    } catch (e) {
        fail(res, 400, e.message || Resource.msg('pay_com.express.orderfailed', 'pay_com', null));
    }
    return next();
});

module.exports = server.exports();
