'use strict';

/**
 * Settings from site preferences (metadata/site_import/meta/system-objecttype-extensions.xml), and the
 * objects built from them: the API client for the active stack and environment, the Finalizer.
 */

var Site = require('dw/system/Site');
var stack = require('*/cartridge/scripts/pay_com/stack');
var credentials = require('*/cartridge/scripts/pay_com/credentials');

var VERSION = '1.0.0';
var PLATFORM = 'salesforce_commerce_cloud';

/**
 * A site preference.
 * @param {string} name - id without the pay_com_ prefix
 * @param {*} fallback - when unset
 * @returns {*} the value
 */
function pref(name, fallback) {
    var value = Site.getCurrent().getCustomPreferenceValue('pay_com_' + name);
    if (value === null || value === undefined || value === '') {
        return fallback;
    }
    // Enum preferences come back as EnumValue.
    return value && typeof value === 'object' && value.value !== undefined ? value.value : value;
}

/**
 * The active stack.
 * @returns {string} production or dev
 */
function activeStack() {
    return stack.PRODUCTION;
}

/**
 * The active environment: sandbox unless set off.
 * @returns {string} live or sandbox
 */
function environment() {
    var sandbox = pref('sandbox_mode', true);
    return sandbox === false ? stack.LIVE : stack.SANDBOX;
}

/**
 * The active key.
 * @returns {string} key or ''
 */
function apiKey() {
    return credentials.apiKey(activeStack(), environment());
}

module.exports = {
    VERSION: VERSION,
    PLATFORM: PLATFORM,
    USER_AGENT: 'pay-com-sfcc/' + VERSION + ' SFRA',
    pref: pref,
    stack: activeStack,
    environment: environment,
    apiKey: apiKey,

    enabled: function () {
        return pref('enabled', false) === true;
    },

    // Enabled and has a key for the active stack and environment.
    isConfigured: function () {
        return pref('enabled', false) === true && apiKey() !== '';
    },

    client: function () {
        var Client = require('*/cartridge/scripts/pay_com/client');
        return new Client(apiKey(), stack.apiBaseUrl(activeStack(), environment()), 'pay-com-sfcc/' + VERSION + ' SFRA');
    },

    // The Pay.com JS SDK, always from Pay.com.
    sdkUrl: function () {
        return stack.sdkUrl(activeStack(), environment());
    },

    captureAutomatically: function () {
        return pref('capture', 'automatic') !== 'manual';
    },

    captureOnShipment: function () {
        return pref('capture_on_shipment', true) === true;
    },

    // "fields" (default): secure card fields and the shop's own list of methods, with the drop-in where
    // the SDK has no card fields; or "dropin".
    paymentForm: function () {
        return pref('payment_form', 'fields') === 'dropin' ? 'dropin' : 'fields';
    },

    // With card fields: Apple Pay and Google Pay are methods of the list (or options of their own), and
    // the picked one's button pays instead of Place order, with the details the shopper entered.
    walletsInList: function () {
        return pref('payment_form', 'fields') !== 'dropin' && pref('wallets_in_list', true) === true;
    },

    // With card fields: "separate" (default), each payment method a payment option of its own; or "list",
    // one Pay.com option with the methods listed inside it.
    methodsLayout: function () {
        return pref('payment_form', 'fields') !== 'dropin' && pref('methods_layout', 'separate') !== 'list' ? 'separate' : 'list';
    },

    // Prefix for references, for accounts shared by several shops.
    referencePrefix: function () {
        return String(pref('reference_prefix', ''));
    },

    savedCards: function () {
        return pref('saved_cards', true) === true;
    },

    // Express checkout on product, cart, minicart, or at the top of the checkout page (checkout).
    express: function (scope) {
        return pref('express_' + scope, true) === true;
    },

    // What to do with a late payment the order can't take: "void" (default) or "review".
    latePayment: function () {
        return pref('late_payment', 'void') === 'review' ? 'review' : 'void';
    },

    // New sessions per visitor per 15 minutes.
    sessionLimit: function () {
        return Number(pref('session_limit', 20));
    },

    // Headless (SCAPI / PWA Kit): the storefront page the shopper returns to after paying, and after
    // saving a card. Each gets ?t=<token>, which the page hands to the Custom API.
    headlessReturnUrl: function () {
        return String(pref('headless_return_url', ''));
    },

    headlessCardReturnUrl: function () {
        return String(pref('headless_card_return_url', ''));
    },

    // An unpaid order is failed after this long (after blocking its session).
    unpaidTimeoutMinutes: function () {
        return Number(pref('unpaid_timeout_minutes', 60));
    }
};
