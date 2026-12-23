'use strict';

/**
 * The checkout's Pay.com payment options on B2C Commerce, and the account's list of payment methods
 * behind them.
 *
 * B2C Commerce payment methods are site-import metadata (the Script API can't create one), and refunds,
 * webhooks, the reconciler and Business Manager find a Pay.com payment by its method, PAY_COM. So every
 * option is the one PAY_COM method: SFRA's payment step shows a tab per option (card, each wallet, each
 * method of the account, "Other payment methods"), the picked option is stored on the PAY_COM payment
 * instrument (pay_com_method), and the review step's form pays with it (commerce-checkout select()). The
 * browser shows only the options the cart's session offers.
 *
 * The account's list is commerce-core's AccountMethods (accountMethods.js) over one site preference,
 * pay_com_account_methods (JSON, read on every checkout: a preference is cheap to read). One value for
 * the site, as on every platform: the lists per stack and environment, and `known`, every type ever
 * listed. It is read after Connect, after a key is saved, daily (job step custom.PayCom.RefreshPaymentMethods)
 * and from Refresh in Business Manager; Disconnect forgets that environment's list.
 */

var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var AccountMethods = require('*/cartridge/scripts/pay_com/accountMethods');
var config = require('*/cartridge/scripts/pay_com/config');
var credentials = require('*/cartridge/scripts/pay_com/credentials');
var logger = require('*/cartridge/scripts/pay_com/logger');
var noKeyReason = require('*/cartridge/scripts/pay_com/noKeyReason');
var paymentMethods = require('*/cartridge/scripts/pay_com/paymentMethods');
var stack = require('*/cartridge/scripts/pay_com/stack');
var util = require('*/cartridge/scripts/pay_com/util');

var PREFERENCE = 'pay_com_account_methods';

/**
 * The site's AccountMethodsStore: one text preference.
 * @returns {Object} load(), save(state)
 */
function store() {
    return {
        load: function () {
            var raw = Site.getCurrent().getCustomPreferenceValue(PREFERENCE);
            var parsed = util.parseJson(raw === null || raw === undefined ? '' : String(raw), {});
            return parsed && typeof parsed === 'object' ? parsed : {};
        },
        save: function (state) {
            Transaction.wrap(function () {
                Site.getCurrent().setCustomPreferenceValue(PREFERENCE, JSON.stringify(state));
            });
        }
    };
}

/**
 * The rules, on the site's preference, for a stack.
 * @param {string} [stackName] - the stack (stack.js); the active one by default
 * @returns {AccountMethods} methods
 */
function methods(stackName) {
    return new AccountMethods(store(), stackName || config.stack(), logger);
}

/**
 * The API client of a stack and environment's key.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} key - the key
 * @returns {Object} client
 */
function clientWith(stackName, environment, key) {
    var Client = require('*/cartridge/scripts/pay_com/client');
    return new Client(key, stack.apiBaseUrl(stackName, environment), config.USER_AGENT);
}

/**
 * Reads an environment's list with its key. A failure keeps the list it had.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {boolean} whether it was read (false without a key)
 */
function refresh(stackName, environment) {
    var key = credentials.apiKey(stackName, environment);
    if (!key) {
        return false;
    }
    return methods(stackName).refresh(environment, clientWith(stackName, environment, key));
}

/**
 * The option types the checkout shows for the active environment, in order, without the card's and
 * OTHER: the wallets (when they are listed with the methods) and the account's list.
 * @returns {Array} types
 */
function offeredTypes() {
    var offered = methods().offered(config.environment());
    if (config.walletsInList()) {
        return offered;
    }
    return offered.filter(function (type) {
        return !paymentMethods.isWallet(type);
    });
}

module.exports = {
    PREFERENCE: PREFERENCE,
    store: store,
    methods: methods,
    refresh: refresh,

    // The daily job: each environment of the active stack that has a key. Returns what was read.
    refreshAll: function () {
        var stackName = config.stack();
        var counts = { read: 0, failed: 0, skipped: 0 };
        stack.ENVIRONMENTS.forEach(function (environment) {
            if (!credentials.apiKey(stackName, environment)) {
                counts.skipped += 1;
            } else if (refresh(stackName, environment)) {
                counts.read += 1;
            } else {
                counts.failed += 1;
            }
        });
        return counts;
    },

    // Disconnect: drop the environment's list; its types stay known.
    forget: function (stackName, environment) {
        methods(stackName).forget(environment);
    },

    // Why the active environment has no key (NoKeyReason), or null when it has one.
    noKeyReason: function () {
        var stackName = config.stack();
        return noKeyReason.of(config.environment(), credentials.apiKey(stackName, stack.SANDBOX) !== '', credentials.apiKey(stackName, stack.LIVE) !== '');
    },

    // noKeyReason() in English: connect where Connect is available, otherwise which key to enter and where.
    noKeyMessage: function () {
        var reason = module.exports.noKeyReason();
        return reason === null ? null : noKeyReason.messageOn(reason, config.stack(), config.environment());
    },

    // What Business Manager shows of an environment's list.
    view: function (environment) {
        var account = methods();
        var types = account.types(environment);
        var at = account.readAt(environment);
        return {
            read: types !== null,
            names: (types || []).map(function (type) {
                return paymentMethods.name(type);
            }),
            readAt: at ? new Date(at * 1000).toISOString() : '',
            error: account.lastErrorMessage(environment)
        };
    },

    offeredTypes: offeredTypes,

    /**
     * The storefront's options: the payment form, whether each method is an option of its own, whether
     * the wallets are listed with the methods, and the options (types, in checkout order, without the
     * card's and OTHER). The cart's session still decides, in the browser, which of them show.
     * @returns {Object} {form, layout, walletsInList, types, expressCheckout}
     */
    checkout: function () {
        var separate = config.methodsLayout() === 'separate';
        return {
            form: config.paymentForm(),
            layout: separate ? 'separate' : 'list',
            walletsInList: config.walletsInList(),
            types: separate ? offeredTypes() : [],
            expressCheckout: config.express('checkout')
        };
    },

    // A method's name for the shopper and the merchant: "PayPal", "Card".
    name: function (type) {
        return paymentMethods.name(String(type || paymentMethods.CARD));
    },

    // The option the shopper picked, as posted: a well-formed type, or '' (none: the card's).
    pickedType: function (value) {
        var type = String(value || '');
        return paymentMethods.isType(type) ? type : '';
    }
};
