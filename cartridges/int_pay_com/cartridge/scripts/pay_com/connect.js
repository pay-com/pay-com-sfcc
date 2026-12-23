'use strict';

/**
 * "Connect with Pay.com" with Pay.com's sign-in service: a pushed
 * authorization request (PAR, PKCE S256, 2FA, max_age 300) for live, sandbox or both; then the code exchange and the
 * connections, whose keys come back server to server, never through the browser, and only for the
 * stack's own APIs. A connection the shop didn't ask for refuses them all, and every key is revoked.
 */

var errors = require('*/cartridge/scripts/pay_com/errors');
var stack = require('*/cartridge/scripts/pay_com/stack');
var transport = require('*/cartridge/scripts/pay_com/transport');
var util = require('*/cartridge/scripts/pay_com/util');

var CLIENT_ID = 'pay-com-commerce-plugins';
var SCOPE = 'plugin_connection:create';
var ACR_TWO_FACTOR = 'urn:pay:acr:2';
var MAX_AGE_SECONDS = 300;

/**
 * application/x-www-form-urlencoded.
 * @param {Object} fields - name to value
 * @returns {string} body
 */
function form(fields) {
    return Object.keys(fields).map(function (key) {
        return encodeURIComponent(key) + '=' + encodeURIComponent(String(fields[key]));
    }).join('&');
}

/**
 * The origin of an absolute URL.
 * @param {string} url - URL
 * @returns {string} scheme://host:port
 */
function origin(url) {
    var match = /^(https?):\/\/([^/:?#]+)(?::(\d+))?/i.exec(String(url));
    if (!match) {
        throw new Error('Not an absolute URL.');
    }
    var scheme = match[1].toLowerCase();
    return scheme + '://' + match[2].toLowerCase() + ':' + (match[3] || (scheme === 'https' ? '443' : '80'));
}

/**
 * What the merchant sees. Never the sign-in service's own wording.
 * @param {string} code - error code
 * @param {number} status - HTTP status
 * @returns {string} message
 */
function message(code, status) {
    switch (code) {
        case 'not_allowed':
            return 'Your Pay.com user can\'t connect shops for this merchant. Ask an Owner or Payments admin, or someone who can edit API keys.';
        case 'network_policy_required':
            return 'Your Pay.com organization only allows API keys limited to certain networks, so the shop can\'t be connected. Create a key in the Pay.com dashboard and enter it here instead.';
        case 'connection_exists':
        case 'conflict':
            return 'This connect was already used. Please connect again.';
        case 'rate_limited':
            return 'Too many attempts. Wait a minute, then try again.';
        default:
    }
    if (status === 429) {
        return 'Too many attempts. Wait a minute, then try again.';
    }
    if (status === 401 || status === 403) {
        return 'Pay.com refused the request. Please connect again.';
    }
    return 'Pay.com could not connect the shop. Please try again.';
}

/**
 * @constructor
 * @param {string} stackName - the stack (stack.js)
 * @param {string} userAgent - User-Agent
 * @param {string} [issuer] - the sign-in service, when not the stack's (tests only)
 */
function ConnectClient(stackName, userAgent, issuer) {
    this.stackName = stackName;
    this.userAgent = userAgent;
    this.issuer = String(issuer || stack.issuer(stackName)).replace(/\/+$/, '');
    if (this.issuer.indexOf('https://') !== 0) {
        throw new Error('The Pay.com sign-in address must use https.');
    }
}

ConnectClient.prototype.send = function (method, url, headers, body, reason) {
    var all = { Accept: 'application/json', 'User-Agent': this.userAgent };
    Object.keys(headers).forEach(function (key) {
        all[key] = headers[key];
    });
    var response;
    try {
        response = transport.send(method, url, all, body);
    } catch (e) {
        throw new errors.ConnectError('unreachable', 'Could not reach Pay.com. Please try again.', 0);
    }
    var decoded = response.body === '' ? {} : util.parseJson(response.body, null);
    if (response.status >= 400) {
        var code = null;
        if (decoded && typeof decoded === 'object') {
            code = ['reason', 'code', 'error'].map(function (key) {
                return typeof decoded[key] === 'string' && decoded[key] !== '' ? decoded[key] : null;
            }).filter(function (value) {
                return value !== null;
            })[0] || null;
        }
        throw new errors.ConnectError(code || reason, message(code || reason, response.status), response.status);
    }
    if (!decoded || typeof decoded !== 'object') {
        throw new errors.ConnectError('invalid_response', 'Pay.com sent an unexpected answer. Please try again.', response.status);
    }
    return decoded;
};

// Starts a connect. request: {platform, siteUrl, redirectUri, environments, pluginVersion}. Returns
// what to keep server side ({state, codeVerifier, redirectUri, environments}) and the authorize URL.
ConnectClient.prototype.start = function (request) {
    var environments = request.environments.filter(function (env, i, all) {
        return all.indexOf(env) === i;
    });
    if (!environments.length || environments.some(function (env) {
        return !stack.isEnvironment(env);
    })) {
        throw new Error('Connect live, sandbox or both.');
    }
    if (origin(request.redirectUri) !== origin(request.siteUrl)) {
        throw new Error('The return address must be on the shop\'s own site.');
    }
    var state = util.randomToken(32);
    var verifier = util.randomToken(32);
    var details = [{
        type: 'pay_com_plugin_connection',
        platform: request.platform,
        site_url: request.siteUrl,
        environments: environments,
        plugin_version: request.pluginVersion
    }];
    var answer = this.send('POST', this.issuer + '/oauth2/par', { 'Content-Type': 'application/x-www-form-urlencoded' }, form({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: request.redirectUri,
        scope: SCOPE,
        state: state,
        code_challenge: util.sha256Base64url(verifier),
        code_challenge_method: 'S256',
        acr_values: ACR_TWO_FACTOR,
        max_age: String(MAX_AGE_SECONDS),
        authorization_details: JSON.stringify(details)
    }), 'par_failed');
    if (typeof answer.request_uri !== 'string' || answer.request_uri === '') {
        throw new errors.ConnectError('invalid_response', 'Pay.com sent an unexpected answer. Please try again.', 0);
    }
    return {
        state: state,
        codeVerifier: verifier,
        redirectUri: request.redirectUri,
        environments: environments,
        authorizeUrl: this.issuer + '/oauth2/authorize?' + form({ client_id: CLIENT_ID, request_uri: answer.request_uri })
    };
};

// Finishes a connect from the query the browser came back with. Returns connections by environment.
ConnectClient.prototype.complete = function (pending, returned) {
    if (!returned.state || !util.constantTimeEquals(pending.state, String(returned.state))) {
        throw new errors.ConnectError('state_mismatch', 'This connect link has expired or was already used. Please connect again.', 0);
    }
    if (returned.error) {
        var denied = returned.error === 'access_denied';
        throw new errors.ConnectError(
            denied ? 'access_denied' : 'authorize_error',
            denied ? 'Connecting was cancelled in Pay.com.' : 'Pay.com could not connect the shop. Please try again.',
            0
        );
    }
    // RFC 9207: the code must come from the issuer the merchant was sent to.
    if (!returned.iss || String(returned.iss).replace(/\/+$/, '') !== this.issuer) {
        throw new errors.ConnectError('issuer_mismatch', 'The answer did not come from Pay.com. Please connect again.', 0);
    }
    if (!returned.code) {
        throw new errors.ConnectError('missing_code', 'Pay.com did not finish connecting. Please try again.', 0);
    }
    var token = this.send('POST', this.issuer + '/oauth2/token', { 'Content-Type': 'application/x-www-form-urlencoded' }, form({
        grant_type: 'authorization_code',
        code: String(returned.code),
        redirect_uri: pending.redirectUri,
        client_id: CLIENT_ID,
        code_verifier: pending.codeVerifier
    }), 'token_exchange_failed');
    if (typeof token.access_token !== 'string' || token.access_token === '') {
        throw new errors.ConnectError('invalid_response', 'Pay.com sent an unexpected answer. Please try again.', 0);
    }
    var created = this.send('POST', this.issuer + '/v1/plugin-connections', {
        Authorization: 'Bearer ' + token.access_token,
        'Content-Type': 'application/json',
        // Pay.com never replays a key: a retry gets 409 and the merchant connects again.
        'idempotency-key': 'connect-' + util.sha256Hex(pending.state)
    }, '{}', 'connection_failed');
    var items = Array.isArray(created.connections) ? created.connections : [];
    try {
        return this.checkCreated(pending, items);
    } catch (e) {
        // The shop won't use these keys, so they shouldn't work anywhere.
        this.revokeAll(items);
        throw e;
    }
};

ConnectClient.prototype.checkCreated = function (pending, items) {
    var self = this;
    var connections = {};
    items.forEach(function (item) {
        var c = item && typeof item === 'object' ? item : {};
        var env = typeof c.environment === 'string' ? c.environment : '';
        var base = typeof c.api_base_url === 'string' ? c.api_base_url.replace(/\/+$/, '') : '';
        if (!c.id || !c.api_key || !base || !c.merchant || !c.merchant.id || !stack.isEnvironment(env)) {
            throw new errors.ConnectError('invalid_response', 'Pay.com sent an unexpected answer. Please try again.', 0);
        }
        if (pending.environments.indexOf(env) === -1 || connections[env]) {
            throw new errors.ConnectError('environment_mismatch', 'Pay.com connected something other than what the shop asked for. Please connect again.', 0);
        }
        if (base !== stack.apiBaseUrl(self.stackName, env)) {
            throw new errors.ConnectError('unexpected_api', 'Pay.com named an API address this cartridge doesn\'t expect. Update the cartridge and connect again.', 0);
        }
        connections[env] = {
            apiKey: String(c.api_key),
            connection: {
                id: String(c.id),
                merchant: { id: String(c.merchant.id), name: String(c.merchant.name || c.merchant.id) },
                environment: env,
                api_base_url: base,
                status: String(c.status || 'active'),
                created_at: c.created_at ? String(c.created_at) : null
            }
        };
    });
    if (!Object.keys(connections).length) {
        throw new errors.ConnectError('invalid_response', 'Pay.com sent an unexpected answer. Please try again.', 0);
    }
    return connections;
};

ConnectClient.prototype.revokeAll = function (items) {
    var self = this;
    items.forEach(function (item) {
        if (item && typeof item.api_key === 'string' && item.api_key !== '') {
            try {
                self.revoke(item.api_key);
            } catch (e) {
                // Best effort: the merchant can still delete it in the dashboard.
            }
        }
    });
};

// Revokes a key. A key that is already gone counts as revoked.
ConnectClient.prototype.revoke = function (apiKey) {
    try {
        this.send('DELETE', this.issuer + '/v1/plugin-connections/current', { 'x-paycom-api-key': apiKey }, null, 'revoke_failed');
    } catch (e) {
        if (!(e instanceof errors.ConnectError) || (!e.isUnauthorized() && e.httpStatus !== 404)) {
            throw e;
        }
    }
};

module.exports = ConnectClient;
module.exports.PLATFORM_ORIGIN = origin;
