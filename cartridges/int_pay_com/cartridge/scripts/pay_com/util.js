'use strict';

/**
 * Helpers shared by the Pay.com scripts. Plain ES5: B2C Commerce runs these files as they are.
 */

var Bytes = require('dw/util/Bytes');
var Encoding = require('dw/crypto/Encoding');
var Mac = require('dw/crypto/Mac');
var MessageDigest = require('dw/crypto/MessageDigest');
var SecureRandom = require('dw/crypto/SecureRandom');

/**
 * The items of a dw.util.Collection, an iterator or an array, as an array.
 * @param {Object} collection - a dw.util.Collection, an Iterator, an array, or null
 * @returns {Array} the items
 */
function toArray(collection) {
    var items = [];
    if (!collection) {
        return items;
    }
    if (Array.isArray(collection)) {
        return collection.slice();
    }
    if (typeof collection.toArray === 'function') {
        return Array.prototype.slice.call(collection.toArray());
    }
    if (typeof collection.hasNext === 'function') {
        while (collection.hasNext()) {
            items.push(collection.next());
        }
        if (typeof collection.close === 'function') {
            collection.close();
        }
    }
    return items;
}

/**
 * SHA-256 of a UTF-8 string, lower-case hex.
 * @param {string} text - input
 * @returns {string} 64 hex characters
 */
function sha256Hex(text) {
    return Encoding.toHex(new MessageDigest(MessageDigest.DIGEST_SHA_256).digestBytes(new Bytes(String(text), 'UTF-8')));
}

/**
 * Bytes as base64url without padding (RFC 4648 section 5).
 * @param {dw.util.Bytes} bytes - input
 * @returns {string} base64url text
 */
function base64url(bytes) {
    return Encoding.toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * SHA-256 of a UTF-8 string as base64url (PKCE S256 challenges).
 * @param {string} text - input
 * @returns {string} base64url digest
 */
function sha256Base64url(text) {
    return base64url(new MessageDigest(MessageDigest.DIGEST_SHA_256).digestBytes(new Bytes(String(text), 'UTF-8')));
}

/**
 * An unguessable token: random bytes as base64url.
 * @param {number} byteCount - how many random bytes
 * @returns {string} token
 */
function randomToken(byteCount) {
    return base64url(new SecureRandom().nextBytes(byteCount));
}

/**
 * HMAC-SHA256 of a UTF-8 string with a UTF-8 key, lower-case hex.
 * @param {string} text - input
 * @param {string} key - secret
 * @returns {string} 64 hex characters
 */
function hmacSha256Hex(text, key) {
    return Encoding.toHex(new Mac(Mac.HMAC_SHA_256).digest(String(text), String(key)));
}

/**
 * Compares two strings in time that depends only on their length (signatures are fixed-length hex).
 * @param {string} expected - known value
 * @param {string} actual - value to check
 * @returns {boolean} whether they are equal
 */
function constantTimeEquals(expected, actual) {
    var a = String(expected);
    var b = String(actual);
    if (a.length !== b.length) {
        return false;
    }
    var diff = 0;
    for (var i = 0; i < a.length; i += 1) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i); // eslint-disable-line no-bitwise
    }
    return diff === 0;
}

/**
 * Parses JSON, or returns the fallback for anything that isn't.
 * @param {string} text - JSON text
 * @param {*} fallback - returned when text is empty or not JSON
 * @returns {*} the value
 */
function parseJson(text, fallback) {
    if (text === null || text === undefined || text === '') {
        return fallback;
    }
    try {
        return JSON.parse(String(text));
    } catch (e) {
        return fallback;
    }
}

/**
 * The value of a dw.value.EnumValue (order status, payment status...), or the number itself.
 * @param {Object|number} value - an EnumValue or a number
 * @returns {number} the value
 */
function enumValue(value) {
    if (value !== null && typeof value === 'object' && value.value !== undefined) {
        return value.value;
    }
    return value;
}

/**
 * Whether an object has its own property.
 * @param {Object} object - object
 * @param {string} key - property
 * @returns {boolean} whether it does
 */
function has(object, key) {
    return object !== null && object !== undefined && Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * A non-empty string from an object's property, or null.
 * @param {Object} object - object
 * @param {string} key - property
 * @returns {string|null} the string
 */
function str(object, key) {
    if (!object || object[key] === undefined || object[key] === null) {
        return null;
    }
    var value = String(object[key]);
    return value === '' ? null : value;
}

/**
 * Left-pads text to a length.
 * @param {string} text - text
 * @param {number} length - wanted length
 * @param {string} pad - one character
 * @returns {string} padded text
 */
function padLeft(text, length, pad) {
    var out = String(text);
    while (out.length < length) {
        out = pad + out;
    }
    return out;
}

/**
 * Now, as a Date.
 * @returns {Date} now
 */
function now() {
    return new Date();
}

module.exports = {
    toArray: toArray,
    sha256Hex: sha256Hex,
    base64url: base64url,
    sha256Base64url: sha256Base64url,
    randomToken: randomToken,
    hmacSha256Hex: hmacSha256Hex,
    constantTimeEquals: constantTimeEquals,
    parseJson: parseJson,
    enumValue: enumValue,
    has: has,
    str: str,
    padLeft: padLeft,
    now: now
};
