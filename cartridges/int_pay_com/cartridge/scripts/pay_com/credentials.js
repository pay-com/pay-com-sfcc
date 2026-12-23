'use strict';

/**
 * Keys and webhook secrets, per stack (stack.js) and environment (live, sandbox), so switching never
 * mixes them. Secrets live in site preferences of type password (encrypted at rest, write-only
 * in Business Manager); what isn't secret (where a key was connected, the connection, the webhook
 * endpoint, until when a replaced secret still verifies) is one JSON text preference per stack and
 * environment.
 *
 * Copies of an instance: a sandbox cloned from production, or preferences replicated from staging,
 * hold production's key and endpoint. The instance and site each was set up on are recorded; on any
 * other they are only removed locally, never revoked or deleted at Pay.com.
 */

var Site = require('dw/system/Site');
var System = require('dw/system/System');
var Transaction = require('dw/system/Transaction');
var util = require('*/cartridge/scripts/pay_com/util');

var API_KEY = 'api_key';
var WEBHOOK_SECRET = 'webhook_secret';
var WEBHOOK_SECRET_PREVIOUS = 'webhook_secret_previous';

/** A replaced webhook secret keeps verifying this long: Pay.com retries an event for about a day. */
var REPLACED_SECRET_KEPT_FOR_MS = 24 * 60 * 60 * 1000;

var SOURCE_CONNECT = 'connect';
var SOURCE_MANUAL = 'manual';

/**
 * The preference prefix of a stack and environment.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {string} prefix
 */
function prefix(stack, environment) {
    return 'pay_com_prod_' + environment + '_';
}

/**
 * A preference value as a string.
 * @param {string} name - preference id
 * @returns {string} value or ''
 */
function read(name) {
    var value = Site.getCurrent().getCustomPreferenceValue(name);
    return value === null || value === undefined ? '' : String(value);
}

/**
 * Sets a preference (inside a transaction).
 * @param {string} name - preference id
 * @param {*} value - value, or null to clear it
 */
function write(name, value) {
    Transaction.wrap(function () {
        Site.getCurrent().setCustomPreferenceValue(name, value === '' ? null : value);
    });
}

/**
 * The non-secret state of a stack and environment.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {Object} state
 */
function state(stack, environment) {
    var parsed = util.parseJson(read(prefix(stack, environment) + 'state'), {});
    return parsed && typeof parsed === 'object' ? parsed : {};
}

/**
 * Saves the non-secret state.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {Object} value - state
 */
function saveState(stack, environment, value) {
    write(prefix(stack, environment) + 'state', JSON.stringify(value));
}

/**
 * This instance and site: "production-eu01-acme.demandware.net/RefArch".
 * @returns {string} where this runs
 */
function thisSite() {
    return String(System.getInstanceHostname()).toLowerCase() + '/' + Site.getCurrent().getID();
}

/**
 * A secret, or '' when none is stored.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} field - api_key, webhook_secret or webhook_secret_previous
 * @returns {string} the secret
 */
function get(stack, environment, field) {
    if (field === WEBHOOK_SECRET_PREVIOUS) {
        var until = state(stack, environment).previous_until;
        if (until && Date.now() >= Number(until)) {
            return '';
        }
    }
    return read(prefix(stack, environment) + field);
}

/**
 * The secrets that verify webhooks: current first, then the previous one while it still counts.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {Array} secrets
 */
function webhookSecrets(stack, environment) {
    return [get(stack, environment, WEBHOOK_SECRET), get(stack, environment, WEBHOOK_SECRET_PREVIOUS)].filter(function (s) {
        return s !== '';
    });
}

/**
 * The last four characters, for "••••abcd" in settings.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} field - secret field
 * @returns {string} hint or ''
 */
function hint(stack, environment, field) {
    var value = get(stack, environment, field);
    if (value.length > 8) {
        return value.substring(value.length - 4);
    }
    return value ? '••••' : '';
}

/**
 * Moves the current webhook secret to the previous one for 24 hours, when a different one replaces it.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} replacement - the secret about to become current
 * @param {Object} current - state to update
 */
function retireCurrentSecret(stack, environment, replacement, current) {
    var existing = read(prefix(stack, environment) + WEBHOOK_SECRET);
    if (!existing || existing === replacement) {
        return;
    }
    write(prefix(stack, environment) + WEBHOOK_SECRET_PREVIOUS, existing);
    current.previous_until = Date.now() + REPLACED_SECRET_KEPT_FOR_MS;
}

module.exports = {
    API_KEY: API_KEY,
    WEBHOOK_SECRET: WEBHOOK_SECRET,
    WEBHOOK_SECRET_PREVIOUS: WEBHOOK_SECRET_PREVIOUS,
    REPLACED_SECRET_KEPT_FOR_MS: REPLACED_SECRET_KEPT_FOR_MS,
    SOURCE_CONNECT: SOURCE_CONNECT,
    SOURCE_MANUAL: SOURCE_MANUAL,
    prefix: prefix,
    thisSite: thisSite,
    state: state,
    get: get,
    webhookSecrets: webhookSecrets,
    hint: hint,

    apiKey: function (stack, environment) {
        return get(stack, environment, API_KEY);
    },

    // Where the key was connected ('' when unknown, which counts as elsewhere).
    keySite: function (stack, environment) {
        return state(stack, environment).key_site || '';
    },

    keyConnectedHere: function (stack, environment) {
        return state(stack, environment).key_site === thisSite();
    },

    webhookEndpoint: function (stack, environment) {
        return state(stack, environment).webhook_endpoint || '';
    },

    webhookEndpointHere: function (stack, environment) {
        return state(stack, environment).webhook_site === thisSite();
    },

    keySource: function (stack, environment) {
        return state(stack, environment).source || '';
    },

    connection: function (stack, environment) {
        return state(stack, environment).connection || null;
    },

    // Keeps a connection made by Connect with Pay.com, and its key.
    saveConnection: function (stack, environment, connection, apiKey) {
        var current = state(stack, environment);
        write(prefix(stack, environment) + API_KEY, apiKey);
        current.source = SOURCE_CONNECT;
        current.key_site = thisSite();
        current.connection = connection;
        saveState(stack, environment, current);
    },

    // Keeps a key the merchant entered (after Pay.com accepted it).
    saveManualKey: function (stack, environment, apiKey) {
        var current = state(stack, environment);
        write(prefix(stack, environment) + API_KEY, apiKey);
        current.source = SOURCE_MANUAL;
        current.key_site = thisSite();
        delete current.connection;
        saveState(stack, environment, current);
    },

    // Stores a webhook secret entered by hand. A replaced current secret keeps verifying 24 hours.
    saveSecret: function (stack, environment, field, value) {
        var current = state(stack, environment);
        if (field === WEBHOOK_SECRET) {
            retireCurrentSecret(stack, environment, value, current);
        } else {
            // A previous secret entered by hand stays until it is removed.
            delete current.previous_until;
        }
        write(prefix(stack, environment) + field, value);
        saveState(stack, environment, current);
    },

    // Keeps the endpoint Connect created and its secret; the one it replaces keeps verifying 24 hours.
    saveWebhookEndpoint: function (stack, environment, endpointId, secret) {
        var current = state(stack, environment);
        retireCurrentSecret(stack, environment, secret, current);
        write(prefix(stack, environment) + WEBHOOK_SECRET, secret);
        current.webhook_endpoint = endpointId;
        current.webhook_site = thisSite();
        saveState(stack, environment, current);
    },

    forgetWebhookEndpoint: function (stack, environment) {
        var current = state(stack, environment);
        delete current.webhook_endpoint;
        delete current.webhook_site;
        delete current.previous_until;
        write(prefix(stack, environment) + WEBHOOK_SECRET, null);
        write(prefix(stack, environment) + WEBHOOK_SECRET_PREVIOUS, null);
        saveState(stack, environment, current);
    },

    forgetKey: function (stack, environment) {
        var current = state(stack, environment);
        delete current.source;
        delete current.key_site;
        delete current.connection;
        write(prefix(stack, environment) + API_KEY, null);
        saveState(stack, environment, current);
    },

    forgetSecret: function (stack, environment, field) {
        var current = state(stack, environment);
        if (field === WEBHOOK_SECRET_PREVIOUS) {
            delete current.previous_until;
        }
        write(prefix(stack, environment) + field, null);
        saveState(stack, environment, current);
    }
};
