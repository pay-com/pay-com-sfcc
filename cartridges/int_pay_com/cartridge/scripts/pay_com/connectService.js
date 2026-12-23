'use strict';

/**
 * Connect with Pay.com from Business Manager, and what follows it.
 *
 * 1. start(): a PAR for the environments asked for, platform "salesforce_commerce_cloud". The state and
 *    verifier stay server side in a PayComConnect custom object (keyed by the state's hash, 15 minutes,
 *    single use, tied to the Business Manager user and the stack).
 * 2. Pay.com sends the browser back to the storefront (PayDotCom-ConnectReturn: it requires the
 *    return under the shop's own address), which passes the query on to Business Manager only for a
 *    state it issued.
 * 3. complete(): checks state, user, stack and issuer, exchanges the code, and stores each key in its
 *    password-type preference. A replaced key is revoked and its webhook endpoint deleted, but only on
 *    the instance and site they were set up on: a copy (a sandbox cloned from production, replicated
 *    preferences) only forgets them locally.
 * 4. The shop's webhook endpoint is created with the new key, and its secret stored; the replaced
 *    secret keeps verifying 24 hours.
 * 5. The account's payment methods are read with the new key (paymentOptions.js), and again after a key
 *    entered by hand is saved; disconnecting forgets the environment's list.
 */

var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var Transaction = require('dw/system/Transaction');
var Client = require('*/cartridge/scripts/pay_com/client');
var ConnectClient = require('*/cartridge/scripts/pay_com/connect');
var config = require('*/cartridge/scripts/pay_com/config');
var credentials = require('*/cartridge/scripts/pay_com/credentials');
var errors = require('*/cartridge/scripts/pay_com/errors');
var eventParser = require('*/cartridge/scripts/pay_com/event');
var logger = require('*/cartridge/scripts/pay_com/logger');
var redact = require('*/cartridge/scripts/pay_com/redact');
var stack = require('*/cartridge/scripts/pay_com/stack');
var util = require('*/cartridge/scripts/pay_com/util');

var PENDING_TYPE = 'PayComConnect';
var PENDING_TTL_MS = 15 * 60 * 1000;

/**
 * Who is connecting, without keeping their login: a hash.
 * @param {string} user - Business Manager user name
 * @returns {string} hash
 */
function who(user) {
    return util.sha256Hex('bm-user|' + String(user || ''));
}

/**
 * The API client of a key.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} apiKey - key
 * @returns {Object} client
 */
function clientWith(stackName, environment, apiKey) {
    return new Client(apiKey, stack.apiBaseUrl(stackName, environment), config.USER_AGENT);
}

/**
 * Lets go of the key and endpoint of an environment: at Pay.com only where they were set up.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {Array} notes - what happened, for the merchant
 */
function release(stackName, environment, notes) {
    var oldKey = credentials.apiKey(stackName, environment);
    var endpoint = credentials.webhookEndpoint(stackName, environment);
    if (endpoint && oldKey && credentials.webhookEndpointHere(stackName, environment)) {
        try {
            clientWith(stackName, environment, oldKey).deleteWebhookEndpoint(endpoint, 'delete-' + endpoint);
        } catch (e) {
            if (!(e instanceof errors.ApiError && (e.httpStatus === 404 || e.httpStatus === 401))) {
                notes.push('The old webhook endpoint could not be deleted; delete it in the Pay.com dashboard.');
            }
        }
    }
    if (oldKey && credentials.keyConnectedHere(stackName, environment)) {
        try {
            new ConnectClient(stackName, config.USER_AGENT).revoke(oldKey);
        } catch (e) {
            notes.push('The replaced ' + environment + ' key could not be revoked; disable it in the Pay.com dashboard.');
        }
    } else if (oldKey) {
        notes.push('The ' + environment + ' key was set up on another instance or site, so it was only removed here.');
    }
}

/**
 * Reads the account's payment methods with an environment's new key. A failure keeps the list it had
 * (the daily job and Refresh read it again) and only adds a note.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {Array} notes - what happened, for the merchant
 */
function readMethods(stackName, environment, notes) {
    var paymentOptions = require('*/cartridge/scripts/pay_com/paymentOptions');
    try {
        if (!paymentOptions.refresh(stackName, environment)) {
            var why = paymentOptions.methods(stackName).lastErrorMessage(environment);
            notes.push('Your ' + environment + ' payment methods could not be read' + (why ? ' (' + why + ')' : '') + '. Use Refresh under "Your payment methods".');
        }
    } catch (e) {
        logger.error('Pay.com payment methods could not be read', { environment: environment, error: e });
    }
}

/**
 * Creates the shop's webhook endpoint with a new key.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @param {string} apiKey - the new key
 * @param {Object} connection - the new connection
 * @param {Object} urls - webhookUrl, host
 * @param {Array} notes - what happened, for the merchant
 */
function createEndpoint(stackName, environment, apiKey, connection, urls, notes) {
    if (String(urls.webhookUrl).indexOf('https://') !== 0) {
        notes.push('The storefront is not on HTTPS, so no webhook endpoint was created.');
        return;
    }
    try {
        var created = clientWith(stackName, environment, apiKey).createWebhookEndpoint(
            urls.webhookUrl,
            eventParser.ORDER_PAYMENT_TYPES.concat(eventParser.REFUND_TYPES),
            'Salesforce Commerce Cloud · ' + urls.host,
            'endpoint-' + connection.id
        );
        credentials.saveWebhookEndpoint(stackName, environment, created.id, created.secret);
    } catch (e) {
        logger.error('Pay.com webhook endpoint could not be created', { environment: environment, error: e });
        notes.push('Connected, but the webhook endpoint could not be created (' + redact.text(e.message) + '). Connect again to retry.');
    }
}

module.exports = {
    PENDING_TYPE: PENDING_TYPE,

    // Starts a connect. urls: siteUrl, redirectUri (storefront), bmReturnUrl. Returns the authorize URL.
    start: function (environments, user, urls) {
        var stackName = config.stack();
        if (!stack.connectAvailable(stackName)) {
            throw new errors.ConnectError('unavailable', 'Connect with Pay.com is not available yet for this stack: enter API keys below instead.', 0);
        }
        var pending = new ConnectClient(stackName, config.USER_AGENT).start({
            platform: config.PLATFORM,
            siteUrl: urls.siteUrl,
            redirectUri: urls.redirectUri,
            environments: environments,
            pluginVersion: config.VERSION
        });
        Transaction.wrap(function () {
            var kept = CustomObjectMgr.createCustomObject(PENDING_TYPE, util.sha256Hex(pending.state));
            kept.custom.verifier = pending.codeVerifier;
            kept.custom.redirectUri = pending.redirectUri;
            kept.custom.environments = pending.environments.join(',');
            kept.custom.stack = stackName;
            kept.custom.user = who(user);
            kept.custom.bmReturnUrl = urls.bmReturnUrl;
            kept.custom.expiresAt = new Date(Date.now() + PENDING_TTL_MS);
        });
        return pending.authorizeUrl;
    },

    // The storefront's return route: where to send the browser on (Business Manager), only for a
    // state this shop issued and that hasn't expired.
    bounceTarget: function (state) {
        var kept = state ? CustomObjectMgr.getCustomObject(PENDING_TYPE, util.sha256Hex(String(state))) : null;
        if (!kept || !kept.custom.expiresAt || kept.custom.expiresAt.getTime() < Date.now()) {
            return null;
        }
        return String(kept.custom.bmReturnUrl);
    },

    // Finishes a connect in Business Manager. returned: code, state, iss, error. urls: webhookUrl, host.
    // Returns notes for the merchant.
    complete: function (returned, user, urls) {
        var key = returned.state ? util.sha256Hex(String(returned.state)) : '';
        var kept = key ? CustomObjectMgr.getCustomObject(PENDING_TYPE, key) : null;
        if (!kept) {
            throw new errors.ConnectError('state_mismatch', 'This connect link has expired or was already used. Please connect again.', 0);
        }
        var pending = {
            state: String(returned.state),
            codeVerifier: String(kept.custom.verifier),
            redirectUri: String(kept.custom.redirectUri),
            environments: String(kept.custom.environments).split(',')
        };
        var stackName = String(kept.custom.stack);
        var expired = !kept.custom.expiresAt || kept.custom.expiresAt.getTime() < Date.now();
        var sameUser = util.constantTimeEquals(String(kept.custom.user), who(user));
        // Single use, whatever happens next.
        Transaction.wrap(function () {
            CustomObjectMgr.remove(kept);
        });
        if (expired || !sameUser || stackName !== config.stack()) {
            throw new errors.ConnectError('state_mismatch', 'This connect link has expired or was already used. Please connect again.', 0);
        }
        var connections = new ConnectClient(stackName, config.USER_AGENT).complete(pending, returned);
        var notes = [];
        Object.keys(connections).forEach(function (environment) {
            var made = connections[environment];
            release(stackName, environment, notes);
            credentials.saveConnection(stackName, environment, made.connection, made.apiKey);
            createEndpoint(stackName, environment, made.apiKey, made.connection, urls, notes);
            readMethods(stackName, environment, notes);
            notes.unshift('Connected ' + environment + ' to ' + made.connection.merchant.name + '.');
        });
        if (pending.environments.length > Object.keys(connections).length) {
            notes.push('Pay.com connected only ' + Object.keys(connections).join(' and ') + ' for now.');
        }
        return notes;
    },

    // Disconnect: deletes the endpoint, then revokes the key, where they were set up; forgets both here.
    disconnect: function (environment) {
        var stackName = config.stack();
        var notes = [];
        release(stackName, environment, notes);
        credentials.forgetWebhookEndpoint(stackName, environment);
        credentials.forgetKey(stackName, environment);
        require('*/cartridge/scripts/pay_com/paymentOptions').forget(stackName, environment);
        notes.unshift('Disconnected ' + environment + '.');
        return notes;
    },

    // A key entered by hand: checked with Pay.com before it is stored.
    saveManualKey: function (environment, apiKey) {
        var stackName = config.stack();
        var key = String(apiKey || '').trim();
        if (!key) {
            throw new errors.ConnectError('empty', 'Enter a key.', 0);
        }
        try {
            clientWith(stackName, environment, key).paymentMethodOptions();
        } catch (e) {
            throw new errors.ConnectError('key_refused', 'Pay.com did not accept this key for ' + environment + '. Check that it is a ' + environment + ' key.', 0);
        }
        credentials.saveManualKey(stackName, environment, key);
        var notes = ['The ' + environment + ' key was saved.'];
        readMethods(stackName, environment, notes);
        return notes;
    },

    // A webhook signing secret entered by hand (the merchant manages their own endpoint).
    saveWebhookSecret: function (environment, secret) {
        var value = String(secret || '').trim();
        if (!value) {
            throw new errors.ConnectError('empty', 'Enter a secret.', 0);
        }
        credentials.saveSecret(config.stack(), environment, credentials.WEBHOOK_SECRET, value);
        return ['The ' + environment + ' webhook secret was saved.'];
    }
};
