'use strict';

/**
 * Apple Pay on the web runs only on domains Apple verified: Apple fetches
 * /.well-known/apple-developer-merchantid-domain-association from the domain and checks it is Pay.com's
 * file. PayDotCom-AppleDomain serves it (a Static Mapping in Business Manager points the .well-known path
 * there; see the README). The file comes from the active environment's Pay.com JS host, cached for a
 * day (custom cache pay_com_apple_pay), and falls back to the copy shipped in applePayFile.js.
 *
 * register() asks Pay.com to register the storefront's domain for the active environment (sandbox and
 * live register separately); Pay.com has Apple fetch the file then.
 */

var CacheMgr = require('dw/system/CacheMgr');
var UUIDUtils = require('dw/util/UUIDUtils');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var errors = require('*/cartridge/scripts/pay_com/errors');
var redact = require('*/cartridge/scripts/pay_com/redact');
var transport = require('*/cartridge/scripts/pay_com/transport');

var PATH = '/.well-known/apple-developer-merchantid-domain-association';

/**
 * Whether text looks like the association file (hex digits).
 * @param {string} text - candidate
 * @returns {boolean} whether it does
 */
function valid(text) {
    return typeof text === 'string' && /^[0-9a-f]{40,}$/i.test(text.trim());
}

/**
 * Pay.com's file from the active environment's JS host, or ''.
 * @returns {string} file
 */
function fetchFile() {
    var match = /^https:\/\/([^/]+)/.exec(config.sdkUrl());
    if (!match) {
        return '';
    }
    try {
        var response = transport.send('GET', 'https://' + match[1] + PATH, { Accept: 'text/plain', 'User-Agent': config.USER_AGENT }, null);
        return response.status === 200 && valid(response.body) ? String(response.body).trim() : '';
    } catch (e) {
        return '';
    }
}

module.exports = {
    PATH: PATH,

    // The file to serve, or '' when Pay.com is off.
    content: function () {
        if (!config.enabled()) {
            return '';
        }
        var cache = CacheMgr.getCache('pay_com_apple_pay');
        var key = 'file-' + config.stack() + '-' + config.environment();
        var cached = cache.get(key);
        if (valid(cached)) {
            return cached;
        }
        var fetched = fetchFile();
        if (fetched) {
            cache.put(key, fetched);
            return fetched;
        }
        var bundled = require('*/cartridge/scripts/pay_com/applePayFile');
        return valid(bundled) ? bundled.trim() : '';
    },

    // The domains registered in the active environment.
    domains: function () {
        return app.client().listPaymentMethodDomains();
    },

    // Registers a domain in the active environment. Returns {ok, message}.
    register: function (domain) {
        var name = String(domain || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(name)) {
            return { ok: false, message: 'Not a domain name.' };
        }
        // No key for the active environment: say which, never "could not be reached".
        var noKey = require('*/cartridge/scripts/pay_com/paymentOptions').noKeyMessage();
        if (noKey) {
            return { ok: false, message: noKey };
        }
        try {
            // A key per try: Pay.com repeats an error to the same key for a day, and the merchant tries
            // again once the file is mapped.
            app.client().registerPaymentMethodDomains([name], 'domains-' + String(UUIDUtils.createUUID()));
            return { ok: true, message: name + ' is registered for Apple Pay in ' + config.environment() + '.' };
        } catch (e) {
            if (e instanceof errors.ApiError) {
                var why = e.detailList().map(function (d) {
                    return String(d.domain || name) + ': ' + redact.text(String(d.message || 'failed'));
                }).join('; ');
                return { ok: false, message: 'Apple could not verify ' + name + (why ? ' (' + why + ')' : '') + '. Check that ' + PATH + ' is mapped to PayDotCom-AppleDomain.' };
            }
            if (e instanceof errors.TransportError) {
                return { ok: false, message: 'Pay.com could not be reached. Try again.' };
            }
            throw e;
        }
    }
};
