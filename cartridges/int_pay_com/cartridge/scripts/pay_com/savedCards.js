'use strict';

/**
 * Saved cards. Pay.com keeps the card (pm_…) for the customer's random reference; the shop keeps a
 * PAY_COM CustomerPaymentInstrument in the wallet with only what it shows (brand, last four, expiry),
 * the pm_ id, and the stack and environment it was saved in. Cards of another environment are hidden
 * and never paid with. Card numbers never reach B2C Commerce.
 *
 * Saved at checkout when the shopper ticks the form's box (kept only from the API's session), paid with
 * by pay({ source }) after an ownership check, added in My Account on a setup session, deleted at
 * Pay.com and in the wallet, and synced with GET /customers/:ref/payment_methods.
 */

var Transaction = require('dw/system/Transaction');
var UUIDUtils = require('dw/util/UUIDUtils');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var errors = require('*/cartridge/scripts/pay_com/errors');
var logger = require('*/cartridge/scripts/pay_com/logger');
var models = require('*/cartridge/scripts/pay_com/models');
var shoppers = require('*/cartridge/scripts/pay_com/customer');
var util = require('*/cartridge/scripts/pay_com/util');

var METHOD_ID = 'PAY_COM';
var SETUP = 'pay_com_setup_session';

/**
 * Where cards are saved now.
 * @returns {string} "production/sandbox"
 */
function where() {
    return config.stack() + '/' + config.environment();
}

/**
 * The PAY_COM instruments of a wallet.
 * @param {dw.customer.Profile} profile - profile
 * @returns {Array} instruments
 */
function instruments(profile) {
    return util.toArray(profile.wallet.getPaymentInstruments(METHOD_ID));
}

/**
 * Whether a customer can have saved cards.
 * @param {dw.customer.Customer} shopper - customer
 * @returns {boolean} registered, signed in, and the preference is on
 */
function eligible(shopper) {
    return !!(shopper && shopper.registered && shopper.authenticated !== false && shopper.profile && config.savedCards());
}

/**
 * Adds or updates a card in the wallet. Must run inside a transaction.
 * @param {dw.customer.Profile} profile - profile
 * @param {Object} method - models.methodFrom*()
 * @param {string} at - stack/environment
 */
function upsert(profile, method, at) {
    var existing = instruments(profile).filter(function (pi) {
        return pi.custom.pay_com_payment_method_id === method.id;
    })[0];
    var pi = existing || profile.wallet.createPaymentInstrument(METHOD_ID);
    pi.custom.pay_com_payment_method_id = method.id;
    pi.custom.pay_com_where = at;
    pi.custom.pay_com_last4 = method.last4;
    pi.custom.pay_com_wallet = method.wallet || '';
    pi.setCreditCardType(method.brand ? method.brand.charAt(0).toUpperCase() + method.brand.substring(1) : 'Card');
    pi.setCreditCardExpirationMonth(parseInt(method.expMonth, 10));
    pi.setCreditCardExpirationYear(parseInt(method.expYear, 10));
}

/**
 * Where a setup session is kept until the shopper is back.
 * @param {Object} [keep] - {get(), set(value)}; session.privacy by default
 * @returns {Object} {get(), set(value)}
 */
function keeper(keep) {
    if (keep) {
        return keep;
    }
    return {
        get: function () {
            var value = util.parseJson(session.privacy[SETUP], null);
            return value && typeof value === 'object' ? value : null;
        },
        set: function (value) {
            session.privacy[SETUP] = value ? JSON.stringify(value) : null;
        }
    };
}

/**
 * The cards a customer can see and pay with now.
 * @param {dw.customer.Customer} shopper - customer
 * @returns {Array} {uuid, brand, last4, expMonth, expYear, wallet}
 */
function list(shopper) {
    if (!eligible(shopper)) {
        return [];
    }
    var at = where();
    return instruments(shopper.profile).filter(function (pi) {
        return pi.custom.pay_com_where === at && pi.custom.pay_com_payment_method_id;
    }).map(function (pi) {
        return {
            uuid: pi.UUID,
            brand: pi.creditCardType || 'Card',
            last4: pi.custom.pay_com_last4 || '',
            expMonth: pi.creditCardExpirationMonth,
            expYear: pi.creditCardExpirationYear,
            wallet: pi.custom.pay_com_wallet || ''
        };
    });
}

/**
 * The wallet instrument with a UUID, if it is one of the customer's Pay.com cards.
 * @param {dw.customer.Customer} shopper - customer
 * @param {string} uuid - instrument UUID
 * @returns {dw.customer.CustomerPaymentInstrument|null} instrument
 */
function find(shopper, uuid) {
    if (!eligible(shopper) || !uuid) {
        return null;
    }
    return instruments(shopper.profile).filter(function (pi) {
        return pi.UUID === uuid;
    })[0] || null;
}

module.exports = {
    METHOD_ID: METHOD_ID,
    SETUP: SETUP,
    eligible: eligible,
    list: list,
    find: find,

    // A card the shopper saved while paying an order: only from the session the API returned, only
    // for the customer whose reference the session was made for.
    rememberFromOrder: function (order, method) {
        var shopper = order.customer;
        if (!eligible(shopper) || !models.isCard(method)) {
            return;
        }
        if (shopper.profile.custom.pay_com_customer_reference !== order.custom.pay_com_customer_reference) {
            return;
        }
        var at = order.custom.pay_com_environment || where();
        Transaction.wrap(function () {
            upsert(shopper.profile, method, at);
        });
    },

    // The wallet matches Pay.com's list for this environment: new cards added, removed ones dropped.
    sync: function (shopper) {
        if (!eligible(shopper) || !config.isConfigured()) {
            return;
        }
        var reference = shopper.profile.custom.pay_com_customer_reference;
        if (!reference) {
            return;
        }
        var remote;
        try {
            remote = app.client().listCustomerPaymentMethods(reference).map(models.methodFromPaymentMethod).filter(models.isCard);
        } catch (e) {
            logger.warning('Pay.com saved cards could not be synced', { error: e });
            return;
        }
        var ids = remote.map(function (m) {
            return m.id;
        });
        var at = where();
        Transaction.wrap(function () {
            remote.forEach(function (method) {
                upsert(shopper.profile, method, at);
            });
            instruments(shopper.profile).forEach(function (pi) {
                if (pi.custom.pay_com_where === at && ids.indexOf(pi.custom.pay_com_payment_method_id) === -1) {
                    shopper.profile.wallet.removePaymentInstrument(pi);
                }
            });
        });
    },

    // Deletes a card at Pay.com (with the key of the environment it was saved in) and from the wallet.
    remove: function (shopper, uuid) {
        var pi = find(shopper, uuid);
        if (!pi) {
            return false;
        }
        var parts = String(pi.custom.pay_com_where || where()).split('/');
        var pmId = pi.custom.pay_com_payment_method_id;
        try {
            // A key per try: Pay.com repeats an error to the same key for a day, and a second delete is harmless.
            app.clientIn(parts[0], parts[1]).deletePaymentMethod(pmId, 'delete-' + pmId + '-' + String(UUIDUtils.createUUID()));
        } catch (e) {
            if (!(e instanceof errors.ApiError && e.httpStatus === 404)) {
                logger.warning('Pay.com could not delete a saved card', { error: e });
                return false;
            }
        }
        Transaction.wrap(function () {
            shopper.profile.wallet.removePaymentInstrument(pi);
        });
        return true;
    },

    // The pm_ to pay with: the customer's own card, saved in this environment, that Pay.com still
    // has for the customer's reference. null otherwise.
    sourceFor: function (shopper, uuid) {
        var pi = find(shopper, uuid);
        if (!pi || pi.custom.pay_com_where !== where()) {
            return null;
        }
        var pmId = String(pi.custom.pay_com_payment_method_id || '');
        var reference = shopper.profile.custom.pay_com_customer_reference;
        if (!/^pm_\w+$/.test(pmId) || !reference) {
            return null;
        }
        var owned = app.client().listCustomerPaymentMethods(reference).some(function (pm) {
            return pm.id === pmId;
        });
        return owned ? pmId : null;
    },

    // A setup session for "Add a card" in My Account. `keep` holds it until the shopper is back:
    // session.privacy by default; a headless checkout passes its own {get(), set(value)}.
    startSetup: function (shopper, returnUrlFor, keep, visitor) {
        shoppers.takeSession(visitor);
        var token = util.randomToken(30);
        var reference = shoppers.reference(shopper);
        var returnUrl = returnUrlFor(token);
        var setup = app.client().createSetupSession({
            customer_reference_id: reference,
            setup_future_usage: 'off_session',
            return_url: returnUrl,
            metadata: { source: config.PLATFORM }
        }, 'setup-' + String(UUIDUtils.createUUID()));
        keeper(keep).set({ id: setup.id, token_hash: util.sha256Hex(token), where: where() });
        return { setupId: setup.id, clientSecret: setup.clientSecret, returnUrl: returnUrl };
    },

    // Back from the setup session: keep the card it saved, read from the API.
    finishSetup: function (shopper, token, keep) {
        var slot = keeper(keep);
        var kept = slot.get();
        if (!kept || !token || !util.constantTimeEquals(kept.token_hash, util.sha256Hex(token))) {
            return { status: 'unknown' };
        }
        // The merchant may have switched to live meanwhile: the session is read where it was made.
        var client = app.clientAt(kept.where);
        var setup;
        try {
            setup = client ? client.getSetupSession(kept.id) : null;
        } catch (e) {
            if (!(e instanceof errors.ApiError) || e.httpStatus !== 404) {
                throw e;
            }
        }
        if (!setup) {
            slot.set(null);
            return { status: 'unknown' };
        }
        if (setup.customerReferenceId !== shoppers.reference(shopper)) {
            return { status: 'unknown' };
        }
        if (setup.status === 'failed') {
            slot.set(null);
            return { status: 'failed' };
        }
        var method = setup.savedPaymentMethod();
        if (!method || !models.isCard(method)) {
            return { status: 'pending' };
        }
        Transaction.wrap(function () {
            upsert(shopper.profile, method, kept.where);
        });
        slot.set(null);
        return { status: 'saved' };
    }
};
