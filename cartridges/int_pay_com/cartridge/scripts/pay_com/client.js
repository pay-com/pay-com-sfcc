'use strict';

/**
 * The v1 calls the cartridge makes. Amounts are integer minor units, like the API.
 */

var Bytes = require('dw/util/Bytes');
var Encoding = require('dw/crypto/Encoding');
var contactDetails = require('*/cartridge/scripts/pay_com/contactDetails');
var errors = require('*/cartridge/scripts/pay_com/errors');
var models = require('*/cartridge/scripts/pay_com/models');
var paymentMethods = require('*/cartridge/scripts/pay_com/paymentMethods');
var sessionLifetime = require('*/cartridge/scripts/pay_com/sessionLifetime');
var SessionRelease = require('*/cartridge/scripts/pay_com/states').SessionRelease;
var transport = require('*/cartridge/scripts/pay_com/transport');

/**
 * @constructor
 * @param {string} apiKey - the environment's key
 * @param {string} baseUrl - the stack's API for that environment
 * @param {string} userAgent - for example "pay-com-sfcc/1.0.0 SFRA"
 * @param {Object} [http] - a transport with send(), for tests
 */
function Client(apiKey, baseUrl, userAgent, http) {
    if (!apiKey) {
        throw new Error('The Pay.com API key is empty.');
    }
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.userAgent = userAgent;
    this.http = http || transport;
}

/**
 * Encodes a path segment.
 * @param {string} value - id
 * @returns {string} encoded
 */
function seg(value) {
    return encodeURIComponent(String(value));
}

/**
 * The error in an error answer. Pay.com repeats an idempotency key's first error without its
 * {"error": …} wrapper, and a gateway in front of it may answer {"error": "text"}.
 * @param {*} decoded - decoded answer
 * @returns {Object} the error's fields
 */
function errorOf(decoded) {
    if (!decoded || typeof decoded !== 'object') {
        return {};
    }
    if (decoded.error && typeof decoded.error === 'object') {
        return decoded.error;
    }
    var hasMessage = decoded.message !== undefined && decoded.message !== null && typeof decoded.message !== 'object';
    if (typeof decoded.error === 'string' && decoded.error !== '' && !hasMessage) {
        return { message: decoded.error };
    }
    return hasMessage ? decoded : {};
}

/**
 * A copy of a new session's body with how long it can take a payment, unless the caller says.
 * @param {Object} params - request body
 * @returns {Object} the body to send
 */
function withDuration(params) {
    var body = { duration: sessionLifetime.MINUTES };
    Object.keys(params).forEach(function (key) {
        body[key] = params[key];
    });
    return body;
}

Client.prototype.request = function (method, path, body, idempotencyKey) {
    var headers = {
        Accept: 'application/json',
        // Basic auth: the key is the password, and a key for one workspace has no username.
        authorization: 'Basic ' + Encoding.toBase64(new Bytes(':' + this.apiKey, 'UTF-8')),
        'User-Agent': this.userAgent
    };
    var payload = null;
    if (body !== null && body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    if (idempotencyKey) {
        headers['idempotency-key'] = idempotencyKey;
    }
    var response = this.http.send(method, this.baseUrl + path, headers, payload);
    if (response.status < 400 && String(response.body || '').trim() === '') {
        return {};
    }
    var decoded = null;
    try {
        decoded = JSON.parse(response.body);
    } catch (e) {
        decoded = null;
    }
    if (response.status >= 400) {
        var error = errorOf(decoded);
        throw new errors.ApiError(
            response.status,
            error.type ? String(error.type) : null,
            error.code ? String(error.code) : null,
            error.message ? String(error.message) : 'Pay.com returned HTTP ' + response.status + '.',
            error
        );
    }
    if (decoded === null || typeof decoded !== 'object') {
        throw new errors.ApiError(response.status, null, null, 'Pay.com returned a response that is not a JSON object.', {});
    }
    return decoded;
};

/**
 * A request that may carry billing_details or shipping: with the ones the API accepts, and once more
 * without any when it refuses them all the same. A shopper's address never keeps them from paying.
 * @param {string} method - HTTP method
 * @param {string} path - path under /v1
 * @param {Object} params - request body
 * @param {string|null} idempotencyKey - key; the second request gets its own
 * @returns {Object} the answer
 */
Client.prototype.requestWithContact = function (method, path, params, idempotencyKey) {
    var body = contactDetails.clean(params);
    try {
        return this.request(method, path, body, idempotencyKey);
    } catch (e) {
        if (!contactDetails.has(body) || !(e instanceof errors.ApiError) || !e.isAboutContactDetails()) {
            throw e;
        }
    }
    return this.request(method, path, contactDetails.without(body), idempotencyKey ? idempotencyKey + '-no-contact' : null);
};

// POST /sessions/payment. params must include customer_reference_id; amount and currency go together.
Client.prototype.createPaymentSession = function (params, idempotencyKey) {
    return models.paymentSession(this.requestWithContact('POST', '/sessions/payment', withDuration(params), idempotencyKey));
};

// PATCH /sessions/payment/:id. Refused (transaction_in_flight) while a payment is processed; once
// anything was paid or tried on the session, only reference, metadata and description can change.
Client.prototype.updatePaymentSession = function (sessionId, params) {
    return models.paymentSession(this.requestWithContact('PATCH', '/sessions/payment/' + seg(sessionId), params, null));
};

// POST /sessions/payment/:id/refresh: a new client secret, and a full day again, for a session that is still open.
Client.prototype.refreshPaymentSession = function (sessionId) {
    var response = this.request('POST', '/sessions/payment/' + seg(sessionId) + '/refresh', { expiry: sessionLifetime.MINUTES }, null);
    if (!response.client_secret) {
        throw new errors.ApiError(200, null, null, 'Pay.com did not return a client secret.', {});
    }
    return String(response.client_secret);
};

Client.prototype.getPaymentSession = function (sessionId) {
    return models.paymentSession(this.request('GET', '/sessions/payment/' + seg(sessionId), null, null));
};

// POST /sessions/payment/:id/block: no further payment on a session whose order is gone. Answers 409
// for a paid, failed or expired session and while a payment is processed: use releasePaymentSession().
Client.prototype.blockPaymentSession = function (sessionId) {
    return models.paymentSession(this.request('POST', '/sessions/payment/' + seg(sessionId) + '/block', {}, null));
};

/**
 * What a session that was blocked or processed came to.
 * @param {string} sessionId - ps_…
 * @param {string} open - the answer for one that still reads open
 * @returns {string} a states.SessionRelease value
 */
Client.prototype.releaseOf = function (sessionId, open) {
    var session;
    try {
        session = this.getPaymentSession(sessionId);
    } catch (e) {
        if (e instanceof errors.ApiError && e.httpStatus === 404) {
            // Also what a session answers whose payment ended in an error.
            return SessionRelease.RELEASED;
        }
        throw e;
    }
    if (session.hasFailed() || this.awaitsPartialApproval(session)) {
        return SessionRelease.RELEASED;
    }
    return session.status === 'open' || session.status === '' ? open : SessionRelease.COMPLETED;
};

/**
 * What a session that was just blocked still has running.
 * @param {Object} session - the blocked session
 * @returns {string} a states.SessionRelease value
 */
Client.prototype.afterBlocking = function (session) {
    try {
        // Pay.com refuses the total, even the same one, while a card is being processed.
        this.updatePaymentSession(session.id, { amount: session.amount, currency: session.currency });
        return SessionRelease.RELEASED;
    } catch (e) {
        if (!(e instanceof errors.ApiError) || e.httpStatus !== 400) {
            throw e;
        }
        if (!e.isTransactionInFlight()) {
            // Processed just now.
            return this.releaseOf(session.id, SessionRelease.IN_PROGRESS);
        }
    }
    // The bank may still be deciding on the card. B2C Commerce can't wait
    // (lock.js), so this looks once more and decides the same way.
    return this.releaseOf(session.id, SessionRelease.RELEASED);
};

/**
 * Makes sure no new payment can start on a session, before it is replaced or its order cancelled: blocks
 * it, and says when it took a payment first.
 *
 * Blocking doesn't stop a payment that already started. One the shopper left at their bank or wallet may
 * never end, and must not keep them from paying another way: the session counts as released. Should that
 * payment arrive after all, its webhook goes to the Finalizer with this session's id.
 * @param {string} sessionId - ps_…
 * @returns {string} a states.SessionRelease value; any other answer is thrown: then nothing is known, so
 *   never replace the session or cancel its order
 */
Client.prototype.releasePaymentSession = function (sessionId) {
    try {
        return this.afterBlocking(this.blockPaymentSession(sessionId));
    } catch (e) {
        if (!(e instanceof errors.ApiError)) {
            throw e;
        }
        if (e.isTransactionInFlight()) {
            return SessionRelease.IN_PROGRESS;
        }
        if (e.httpStatus === 404) {
            return SessionRelease.RELEASED;
        }
        if (!e.isSessionAlreadyProcessed()) {
            throw e;
        }
    }
    // Processed, yet open: a bank payment is waiting for its funds.
    return this.releaseOf(sessionId, SessionRelease.IN_PROGRESS);
};

/**
 * Whether part of the amount was approved, and the shopper hasn't said yet whether they take it.
 * @param {Object} session - from getPaymentSession
 * @returns {boolean} whether they are still asked
 */
Client.prototype.awaitsPartialApproval = function (session) {
    if (session.status !== 'completed_partially' || !session.paymentId()) {
        return false;
    }
    var payment = session.chargeId ? this.getCharge(session.chargeId) : this.getHold(session.holdId);
    return payment.status === 'requires_authentication' || payment.status === 'requires_confirmation';
};

/**
 * Whether a payment is being processed on a session that still reads "open": a card right now, or a bank
 * payment waiting for its funds, for days. Asks with a PATCH that changes nothing.
 *
 * It answers for this moment only: an unfinished bank confirmation of a card reads the same until the
 * session ends. Before refusing the shopper another payment, ask releasePaymentSession(). And no answer
 * tells of a payment made at a wallet's or bank's own site that Pay.com hasn't heard of yet: ask the
 * shopper not to pay again if they just did.
 * @param {Object} session - from getPaymentSession
 * @returns {boolean} whether one is
 */
Client.prototype.isPaymentInProgress = function (session) {
    if (session.status !== 'open') {
        return false;
    }
    try {
        this.updatePaymentSession(session.id, { amount: session.amount, currency: session.currency });
        return false;
    } catch (e) {
        if (!(e instanceof errors.ApiError)) {
            throw e;
        }
        if (e.isTransactionInFlight()) {
            return true;
        }
        if (e.httpStatus !== 400) {
            throw e;
        }
    }
    return this.getPaymentSession(session.id).status === 'open';
};

Client.prototype.getCharge = function (chargeId) {
    return this.request('GET', '/charges/' + seg(chargeId), null, null);
};

Client.prototype.getHold = function (holdId) {
    return this.request('GET', '/holds/' + seg(holdId), null, null);
};

// POST /holds/:id/capture. A capture is a new charge (chrg_…); the session keeps the hold.
Client.prototype.captureHold = function (holdId, amount, idempotencyKey) {
    var body = amount === null || amount === undefined ? {} : { amount_to_capture: amount };
    return this.request('POST', '/holds/' + seg(holdId) + '/capture', body, idempotencyKey);
};

Client.prototype.cancelHold = function (holdId, idempotencyKey) {
    return this.request('POST', '/holds/' + seg(holdId) + '/cancel', {}, idempotencyKey);
};

// POST /refunds {charge, amount_to_refund, reference}; a null amount refunds the rest of the charge.
Client.prototype.createRefund = function (chargeId, amount, reference, idempotencyKey, metadata) {
    var body = { charge: chargeId };
    if (amount !== null && amount !== undefined) {
        body.amount_to_refund = amount;
    }
    if (reference) {
        body.reference = reference;
    }
    if (metadata && Object.keys(metadata).length) {
        body.metadata = metadata;
    }
    return this.request('POST', '/refunds', body, idempotencyKey);
};

// GET /refunds/:id.
Client.prototype.getRefund = function (refundId) {
    return this.request('GET', '/refunds/' + seg(refundId), null, null);
};

Client.prototype.createSetupSession = function (params, idempotencyKey) {
    return models.setupSession(this.requestWithContact('POST', '/sessions/setup', withDuration(params), idempotencyKey));
};

Client.prototype.getSetupSession = function (sessionId) {
    return models.setupSession(this.request('GET', '/sessions/setup/' + seg(sessionId), null, null));
};

// GET /customers/:ref/payment_methods (a bare array); empty when Pay.com has no such customer yet.
Client.prototype.listCustomerPaymentMethods = function (customerReferenceId) {
    var response;
    try {
        response = this.request('GET', '/customers/' + seg(customerReferenceId) + '/payment_methods', null, null);
    } catch (e) {
        if (e instanceof errors.ApiError && e.httpStatus === 404) {
            return [];
        }
        throw e;
    }
    var items = [];
    if (Array.isArray(response)) {
        items = response;
    } else if (Array.isArray(response.data)) {
        items = response.data;
    }
    return items.filter(function (item) {
        return item && typeof item === 'object';
    });
};

// DELETE /payment_methods/:id (204).
Client.prototype.deletePaymentMethod = function (paymentMethodId, idempotencyKey) {
    this.request('DELETE', '/payment_methods/' + seg(paymentMethodId), null, idempotencyKey);
};

// GET /payment_method_domains: the domains Apple Pay may run on.
Client.prototype.listPaymentMethodDomains = function () {
    var response = this.request('GET', '/payment_method_domains', null, null);
    return Array.isArray(response.domain_names) ? response.domain_names.map(String) : [];
};

// POST /payment_method_domains/register: Pay.com has Apple fetch the file; 400 "Domain check failed" otherwise.
Client.prototype.registerPaymentMethodDomains = function (domainNames, idempotencyKey) {
    this.request('POST', '/payment_method_domains/register', { domain_names: domainNames }, idempotencyKey);
};

// POST /webhook_endpoints: the signing secret is in this answer only.
Client.prototype.createWebhookEndpoint = function (url, eventTypes, name, idempotencyKey) {
    var response = this.request('POST', '/webhook_endpoints', { url: url, event_types: eventTypes, name: name }, idempotencyKey);
    if (!response.id || !response.secret) {
        throw new errors.ApiError(200, null, null, 'Pay.com did not return the webhook endpoint and its secret.', {});
    }
    return { id: String(response.id), secret: String(response.secret) };
};

Client.prototype.deleteWebhookEndpoint = function (endpointId, idempotencyKey) {
    this.request('DELETE', '/webhook_endpoints/' + seg(endpointId), null, idempotencyKey);
};

// GET /merchants/current/payment_method_options: also the cheapest call that proves a key works.
Client.prototype.paymentMethodOptions = function () {
    return this.request('GET', '/merchants/current/payment_method_options', null, null);
};

/**
 * The well-formed method types of a list from the API, each once.
 * @param {*} list - candidate list
 * @returns {Array} types
 */
function types(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    var found = [];
    list.forEach(function (type) {
        if (paymentMethods.isType(type) && found.indexOf(type) === -1) {
            found.push(type);
        }
    });
    return found;
}

/**
 * The payment method types this account's payment sessions offer when the cartridge names none:
 * the account defaults' `types` without their
 * `disabled_payment_methods_types`, as the API builds a session, then the types of the default
 * configuration set (GET /configuration_sets/default/payment_methods), which a configuration rule can
 * switch a session to. An account without one, or an API without the endpoint, answers 403 or 404:
 * then only the defaults count. In that order, each type once.
 *
 * A session can offer less (a method without a usable connection is dropped) and adds Apple Pay and
 * Google Pay when the account has them set up, whether or not they are listed here.
 * @returns {Array} types
 */
Client.prototype.paymentMethodTypes = function () {
    var options = this.paymentMethodOptions();
    var disabled = types(options.disabled_payment_methods_types || []);
    var defaults = types(options.types === undefined || options.types === null ? ['card'] : options.types).filter(function (type) {
        return disabled.indexOf(type) === -1;
    });
    var set;
    try {
        set = this.request('GET', '/configuration_sets/default/payment_methods', null, null);
    } catch (e) {
        if (!(e instanceof errors.ApiError) || (e.httpStatus !== 403 && e.httpStatus !== 404)) {
            throw e;
        }
        set = [];
    }
    types(set).forEach(function (type) {
        if (disabled.indexOf(type) === -1 && defaults.indexOf(type) === -1) {
            defaults.push(type);
        }
    });
    return defaults;
};

module.exports = Client;
