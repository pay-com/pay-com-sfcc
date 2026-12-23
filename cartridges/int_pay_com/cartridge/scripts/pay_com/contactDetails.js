'use strict';

/**
 * Makes billing_details and shipping acceptable to the API, which refuses a
 * whole session over one field: a phone that doesn't start with a digit (or + and a digit), a country
 * that isn't ISO 3166-1 alpha-2, an empty name or a null. What can't be sent is left out: a payment
 * never fails because of how a shopper wrote their phone number. The client applies it to every request.
 */

var util = require('*/cartridge/scripts/pay_com/util');

var FIELDS = ['billing_details', 'shipping'];

/** A phone with fewer digits is a typo, not a number. */
var MIN_PHONE_DIGITS = 5;

/** Codes shops use that ISO 3166-1 only reserves, with the country they belong to. */
var ALIASES = {
    UK: 'GB', EL: 'GR', IC: 'ES', EA: 'ES', AC: 'SH', TA: 'SH'
};

/** ISO 3166-1 alpha-2, and Kosovo's XK. */
var COUNTRIES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT'
    + ' BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK'
    + ' FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE'
    + ' JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ'
    + ' MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO'
    + ' RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW'
    + ' TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' ');

/**
 * The number as digits with an optional leading +, or null when there is none to send.
 * @param {string} value - as the shopper wrote it
 * @returns {string|null} the number
 */
function phone(value) {
    // An extension isn't part of the number.
    var text = String(value).trim().replace(/(?:;?\s*(?:extension|ext|x)[\s.:=]*|#\s*)\d+\s*$/i, '');
    var international = /^[^0-9+]*\+/.test(text);
    if (international) {
        // "+44 (0)20 …": the (0) is only dialled inside the country.
        text = text.replace(/\(\s*0\s*\)/g, '');
    }
    var digits = text.replace(/[^0-9]/g, '');
    return digits.length >= MIN_PHONE_DIGITS ? (international ? '+' : '') + digits : null;
}

/**
 * The country as the API accepts it, or null.
 * @param {string} value - country code
 * @returns {string|null} ISO 3166-1 alpha-2 code
 */
function country(value) {
    var code = String(value).trim().toUpperCase();
    code = util.has(ALIASES, code) ? ALIASES[code] : code;
    return COUNTRIES.indexOf(code) !== -1 ? code : null;
}

/**
 * One contact without what the API would refuse.
 * @param {Object} details - billing_details, shipping, or the address in one
 * @returns {Object} what can be sent
 */
function contact(details) {
    var kept = {};
    Object.keys(details).forEach(function (key) {
        var value = details[key];
        if (value !== null && typeof value === 'object') {
            value = contact(value);
            if (Object.keys(value).length) {
                kept[key] = value;
            }
            return;
        }
        if (typeof value === 'string') {
            value = value.trim();
            if (key === 'phone') {
                value = phone(value);
            } else if (key === 'country') {
                value = country(value);
            }
        }
        if (value !== null && value !== undefined && value !== '') {
            kept[key] = value;
        }
    });
    return kept;
}

/**
 * A copy of a request body without its contact details.
 * @param {Object} params - request body
 * @returns {Object} the rest of it
 */
function without(params) {
    var rest = {};
    Object.keys(params).forEach(function (key) {
        if (FIELDS.indexOf(key) === -1) {
            rest[key] = params[key];
        }
    });
    return rest;
}

/**
 * A copy of a request body with only the contact details the API accepts.
 * @param {Object} params - request body
 * @returns {Object} the body to send
 */
function clean(params) {
    var body = without(params);
    FIELDS.forEach(function (field) {
        var value = params[field];
        if (value !== null && typeof value === 'object') {
            value = contact(value);
            if (Object.keys(value).length) {
                body[field] = value;
            }
        }
    });
    return body;
}

/**
 * Whether a request body has contact details.
 * @param {Object} params - request body
 * @returns {boolean} whether it does
 */
function has(params) {
    return FIELDS.some(function (field) {
        return util.has(params, field);
    });
}

module.exports = {
    clean: clean,
    has: has,
    without: without,
    phone: phone,
    country: country
};
