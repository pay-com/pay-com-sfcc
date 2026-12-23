'use strict';

/**
 * Shop decimal totals to the integer minor units the API takes, without floats.
 */

var ZERO_DECIMAL = ['bif', 'clp', 'djf', 'gnf', 'isk', 'jpy', 'kmf', 'krw', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'];
var THREE_DECIMAL = ['bhd', 'iqd', 'jod', 'kwd', 'lyd', 'omr', 'tnd'];

/**
 * How many minor-unit digits a currency has.
 * @param {string} currency - ISO 4217
 * @returns {number} 0, 2 or 3
 */
function exponent(currency) {
    var code = String(currency).toLowerCase();
    if (ZERO_DECIMAL.indexOf(code) !== -1) {
        return 0;
    }
    if (THREE_DECIMAL.indexOf(code) !== -1) {
        return 3;
    }
    return 2;
}

/**
 * Right-pads with zeros.
 * @param {string} text - digits
 * @param {number} length - wanted length
 * @returns {string} padded digits
 */
function padRight(text, length) {
    var out = text;
    while (out.length < length) {
        out += '0';
    }
    return out;
}

/**
 * "19.99" in USD -> 1999. Throws when the value has more precision than the currency, because
 * rounding here would charge a different amount from the order total.
 * @param {string} decimal - non-negative decimal
 * @param {string} currency - ISO 4217
 * @returns {number} minor units
 */
function toMinorUnits(decimal, currency) {
    var text = String(decimal).trim();
    var match = /^(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) {
        throw new Error('"' + text + '" is not a non-negative decimal amount.');
    }
    var exp = exponent(currency);
    var fraction = match[2] || '';
    var extra = fraction.substring(exp);
    if (extra !== '' && extra.replace(/0/g, '') !== '') {
        throw new Error('"' + text + '" has more decimals than ' + String(currency).toUpperCase() + ' allows (' + exp + ').');
    }
    var digits = (match[1] + padRight(fraction.substring(0, exp), exp)).replace(/^0+/, '');
    if (digits === '') {
        return 0;
    }
    if (digits.length > 15) {
        throw new Error('"' + text + '" is too large.');
    }
    return parseInt(digits, 10);
}

/**
 * A shop total that can carry more decimals than its currency, in minor units rounded half up
 * (string arithmetic, no floats). Session amounts and order amounts both go through it, so the
 * Finalizer compares like with like.
 * @param {string} decimal - non-negative decimal
 * @param {string} currency - ISO 4217
 * @returns {number} minor units
 */
function roundToMinorUnits(decimal, currency) {
    var text = String(decimal).trim();
    var match = /^(\d+)(?:\.(\d*))?$/.exec(text);
    if (!match) {
        throw new Error('"' + text + '" is not a non-negative decimal amount.');
    }
    var exp = exponent(currency);
    var fraction = match[2] || '';
    var roundUp = parseInt((fraction + '0').charAt(exp), 10) >= 5;
    var kept = match[1] + (exp > 0 ? '.' + padRight(fraction.substring(0, exp), exp) : '');
    var minor = toMinorUnits(kept, currency);
    return roundUp ? minor + 1 : minor;
}

/**
 * 1999 in USD -> "19.99".
 * @param {number} minor - minor units
 * @param {string} currency - ISO 4217
 * @returns {string} decimal
 */
function fromMinorUnits(minor, currency) {
    var exp = exponent(currency);
    var value = Math.round(Number(minor));
    if (exp === 0) {
        return String(value);
    }
    var sign = value < 0 ? '-' : '';
    var digits = String(Math.abs(value));
    while (digits.length < exp + 1) {
        digits = '0' + digits;
    }
    return sign + digits.substring(0, digits.length - exp) + '.' + digits.substring(digits.length - exp);
}

/**
 * A dw.value.Money in minor units of its own currency.
 * @param {dw.value.Money} money - amount
 * @returns {number} minor units
 */
function ofMoney(money) {
    var decimal = money.decimalValue !== undefined && money.decimalValue !== null ? money.decimalValue.toString() : String(money.value);
    if (decimal.indexOf('-') === 0) {
        return -roundToMinorUnits(decimal.substring(1), money.currencyCode);
    }
    return roundToMinorUnits(decimal, money.currencyCode);
}

/**
 * A dw.value.Money as the decimal string wallets show ("12.50"), in its currency's own digits.
 * @param {dw.value.Money} money - amount
 * @returns {string} decimal
 */
function decimalOf(money) {
    return fromMinorUnits(ofMoney(money), money.currencyCode);
}

module.exports = {
    exponent: exponent,
    toMinorUnits: toMinorUnits,
    roundToMinorUnits: roundToMinorUnits,
    fromMinorUnits: fromMinorUnits,
    ofMoney: ofMoney,
    decimalOf: decimalOf
};
