'use strict';

/**
 * Keeps sensitive values out of logs, notes and errors.
 * Saved payment method and token ids are shortened; context entries whose key names a secret,
 * card data or personal data are replaced, at any depth; the Authorization and key headers in text
 * (base64 of a key is the key), emails and IP addresses are masked.
 */

/**
 * Context keys (lower case, without "-" and "_") that are never logged, and any key ending in "apikey",
 * which covers every header an API key travels in.
 */
var SECRET_KEYS = [
    'secret', 'clientsecret', 'webhooksecret', 'password', 'token',
    'accesstoken', 'authorization', 'codeverifier', 'code', 'card', 'cardnumber', 'number', 'pan',
    'cvv', 'cvc', 'expmonth', 'expyear', 'encryptedcard', 'email', 'phone', 'ip', 'remoteaddress',
    'address', 'billingdetails', 'shipping', 'body', 'paysignature', 'signature', 'state'
];

/** An Authorization or key header, or field, in text, however it's quoted: the name, then the value. */
var SECRET_HEADER = /(authorization|api[-_]?key)([\\"'\]]*\s*[:=]\s*[\\"'[]*)(?:(?:basic|bearer)\s+)?[^\\\s"',;&<>{}[\]]+/gi;

/** Basic or Bearer credentials, also without the header's name. */
var CREDENTIALS = /\b(basic|bearer)\s+[A-Za-z0-9+/=._~-]{8,}/gi;

/**
 * Text without credentials, with pm_/tok_ ids shortened, and emails and IP addresses masked.
 * @param {*} value - text
 * @returns {string} safe text
 */
function text(value) {
    return String(value)
        .replace(SECRET_HEADER, '$1$2[redacted]')
        .replace(CREDENTIALS, '$1 [redacted]')
        .replace(/\b(pm|tok)_[A-Za-z0-9_]+/g, '$1_…')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
        .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '[ip]');
}

/**
 * A log context without secrets.
 * @param {Object} values - key/value pairs
 * @returns {Object} safe copy
 */
function context(values) {
    var clean = {};
    Object.keys(values || {}).forEach(function (key) {
        var value = values[key];
        var name = String(key).replace(/[-_]/g, '').toLowerCase();
        if (name.slice(-6) === 'apikey' || SECRET_KEYS.indexOf(name) !== -1) {
            clean[key] = '[redacted]';
        } else if (value instanceof Error) {
            clean[key] = (value.name || 'Error') + ': ' + text(value.message);
        } else if (value !== null && typeof value === 'object') {
            clean[key] = context(value);
        } else if (typeof value === 'string') {
            clean[key] = text(value);
        } else {
            clean[key] = value;
        }
    });
    return clean;
}

module.exports = {
    text: text,
    context: context
};
