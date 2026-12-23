'use strict';

/**
 * Verifies Pay-Signature: "t=<unix ms>,v1=<hex>[,v1=<hex>…]", where each v1 is
 * HMAC-SHA256("<t>.<raw body>", endpoint secret) in lower-case hex.
 * There is no age check: Pay.com re-sends the original signed request for about a day, and replays are
 * harmless because events are de-duplicated by id and only make the Finalizer re-read the API.
 */

var errors = require('*/cartridge/scripts/pay_com/errors');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * Throws unless one of the secrets signed the body.
 * @param {string} header - Pay-Signature
 * @param {string} rawBody - the request body as received
 * @param {Array} secrets - current secret first, then the previous one during rotation
 * @throws {InvalidSignature} when none matches
 */
function verify(header, rawBody, secrets) {
    var usable = (secrets || []).filter(function (secret) {
        return !!secret;
    });
    if (!usable.length) {
        throw new errors.InvalidSignature('No webhook signing secret is configured.');
    }
    var timestamp = null;
    var signatures = [];
    String(header || '').split(',').forEach(function (element) {
        var pair = element.trim();
        var eq = pair.indexOf('=');
        if (eq <= 0) {
            return;
        }
        var name = pair.substring(0, eq);
        var value = pair.substring(eq + 1);
        if (name === 't') {
            timestamp = value;
        } else if (name === 'v1') {
            signatures.push(value.toLowerCase());
        }
    });
    if (!timestamp || !/^\d+$/.test(timestamp)) {
        throw new errors.InvalidSignature('Pay-Signature has no valid timestamp.');
    }
    if (!signatures.length) {
        throw new errors.InvalidSignature('Pay-Signature has no v1 signature.');
    }
    var matched = usable.some(function (secret) {
        var expected = util.hmacSha256Hex(timestamp + '.' + rawBody, secret);
        return signatures.some(function (signature) {
            return util.constantTimeEquals(expected, signature);
        });
    });
    if (!matched) {
        throw new errors.InvalidSignature('Pay-Signature does not match the request body.');
    }
}

module.exports = {
    verify: verify
};
