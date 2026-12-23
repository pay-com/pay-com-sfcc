'use strict';

/**
 * What the storefront scripts get from the page: URLs, the CSRF token, and their messages. Rendered
 * into a data attribute (HTML-encoded by ISML), never a script block. Pages that SFRA caches (product,
 * cart) get no token here: their scripts fetch it (PayDotCom-ExpressConfig).
 */

var CSRFProtection = require('dw/web/CSRFProtection');
var Resource = require('dw/web/Resource');
var URLUtils = require('dw/web/URLUtils');
var config = require('*/cartridge/scripts/pay_com/config');

/**
 * A message from pay_com.properties.
 * @param {string} key - key without "pay_com."
 * @returns {string} message
 */
function msg(key) {
    return Resource.msg('pay_com.' + key, 'pay_com', null);
}

/** Where the build puts commerce-checkout's payment method logos. */
var LOGOS = '/images/pay_com/logos';

/**
 * The URL of a method's logo, or '' when the shops ship none for it.
 * @param {string} type - method type
 * @returns {string} URL
 */
function logoOf(type) {
    var name = require('*/cartridge/scripts/pay_com/paymentMethods').logoName(type);
    return name ? URLUtils.staticURL(LOGOS + '/' + name + '.svg').toString() : '';
}

/**
 * Express checkout's URLs and messages.
 * @param {string} scope - product, cart, minicart or checkout
 * @returns {Object} configuration
 */
function expressConfig(scope) {
    return {
        scope: scope,
        configUrl: URLUtils.https('PayDotCom-ExpressConfig').toString(),
        quoteUrl: URLUtils.https('PayDotCom-ExpressQuote').toString(),
        placeUrl: URLUtils.https('PayDotCom-ExpressPlace').toString(),
        i18n: {
            noShipping: msg('express.noshipping'),
            failed: msg('express.failed'),
            orderFailed: msg('express.orderfailed'),
            choose: msg('express.choose'),
            or: msg('express.or')
        }
    };
}

/**
 * The payment options the payment step shows as tabs, all of them the PAY_COM method: the card's, then
 * the wallets and the account's methods (with "Each payment method is its own option"), then "Other
 * payment methods". The browser hides those the cart's session doesn't offer.
 * "Other payment methods" is always one of them, as on WooCommerce: the browser shows it only when the
 * session offers a method no other tab is for (offeredOptions()), and only its tab lists the session's
 * methods on the review step. Without it, those methods could never be paid: before the account's list
 * is read (or after a failed first read) with the wallets out of the list, or a method a configuration
 * rule adds.
 * `inputs`: its pane has a box for the method's own inputs (a BLIK code, a bank), which the script
 * draws when the SDK says the method needs any. Never the card's (Pay.com's frames), a wallet's (its
 * sheet) or "other"'s (the list on the review step has them).
 * @returns {Array} [{type, name, note, logo, inputs}]
 */
function options() {
    var paymentOptions = require('*/cartridge/scripts/pay_com/paymentOptions');
    var paymentMethods = require('*/cartridge/scripts/pay_com/paymentMethods');
    var own = paymentOptions.checkout().types;
    var card = {
        type: 'card', name: msg('option.card'), note: msg('checkout.note.card'), logo: '', inputs: false
    };
    var other = {
        type: 'other', name: msg('option.other'), note: msg('checkout.note.other'), logo: '', inputs: false
    };
    return [card]
        .concat(own.map(function (type) {
            var name = paymentOptions.name(type);
            return {
                type: type,
                name: name,
                note: Resource.msgf('pay_com.checkout.note.option', 'pay_com', null, name),
                logo: logoOf(type),
                inputs: !paymentMethods.isWallet(type)
            };
        }))
        .concat([other]);
}

/**
 * The checkout's configuration.
 * @param {Object} req - SFRA request
 * @param {Array} savedCards - savedCards.list()
 * @returns {string} JSON
 */
function checkout(req, savedCards) {
    var paymentOptions = require('*/cartridge/scripts/pay_com/paymentOptions').checkout();
    return JSON.stringify({
        form: config.paymentForm(),
        layout: paymentOptions.layout,
        walletsInList: paymentOptions.walletsInList,
        options: paymentOptions.layout === 'separate' ? options() : [],
        express: paymentOptions.expressCheckout ? expressConfig('checkout') : null,
        logos: URLUtils.staticURL(LOGOS).toString(),
        sessionUrl: URLUtils.https('PayDotCom-Session').toString(),
        placeOrderUrl: URLUtils.https('CheckoutServices-PlaceOrder').toString(),
        csrf: { name: CSRFProtection.getTokenName(), token: CSRFProtection.generateToken() },
        savedCards: savedCards,
        locale: req.locale && req.locale.id ? req.locale.id : 'default',
        i18n: {
            payWith: msg('checkout.paywith'),
            newCard: msg('checkout.newcard'),
            unavailable: msg('error.unavailable'),
            failed: msg('error.failed'),
            card: msg('fields.card'),
            cardNumber: msg('fields.number'),
            cardExpiry: msg('fields.expiry'),
            cardCvc: msg('fields.cvc'),
            cardName: msg('fields.name'),
            redirectNotice: msg('fields.redirect'),
            walletButton: msg('fields.walletbutton'),
            // A payment method's own inputs (a BLIK code, a bank); their labels come from Pay.com.
            fieldRequired: msg('fields.required'),
            fieldInvalid: msg('fields.invalid'),
            fieldTooShort: msg('fields.tooshort'),
            fieldTooLong: msg('fields.toolong'),
            fieldTooSmall: msg('fields.toosmall'),
            fieldTooLarge: msg('fields.toolarge'),
            fieldChoose: msg('fields.choose'),
            checkFields: msg('fields.check'),
            optionUnavailable: msg('option.unavailable'),
            summary: msg('summary')
        }
    });
}

/**
 * Express checkout's configuration (no token: it is fetched).
 * @param {string} scope - product, cart or minicart
 * @returns {string} JSON
 */
function express(scope) {
    return JSON.stringify(expressConfig(scope));
}

module.exports = {
    checkout: checkout,
    express: express,
    options: options
};
