'use strict';

/**
 * Billing details and shipping for Pay.com's risk checks (create and PATCH accept both), and wallet
 * addresses onto baskets for express checkout. Sent to Pay.com only: never logged.
 */

/**
 * A non-empty trimmed string.
 * @param {*} value - value
 * @returns {string} text or ''
 */
function text(value) {
    return value === null || value === undefined ? '' : String(value).trim();
}

/**
 * Drops empty values.
 * @param {Object} fields - fields
 * @returns {Object} fields with a value
 */
function compact(fields) {
    var out = {};
    Object.keys(fields).forEach(function (key) {
        var value = fields[key];
        if (value && (typeof value !== 'object' || Object.keys(value).length)) {
            out[key] = value;
        }
    });
    return out;
}

/**
 * An order address in Pay.com's shape.
 * @param {dw.order.OrderAddress} address - address
 * @returns {Object} line1, line2, city, state, country, postal_code
 */
function payAddress(address) {
    var country = address.countryCode && address.countryCode.value !== undefined ? address.countryCode.value : address.countryCode;
    return compact({
        line1: text(address.address1),
        line2: text(address.address2),
        city: text(address.city),
        state: text(address.stateCode),
        country: text(country).toUpperCase(),
        postal_code: text(address.postalCode)
    });
}

/**
 * Billing details and shipping of an order or basket.
 * @param {dw.order.LineItemCtnr} ctnr - order or basket
 * @returns {Object} {billing_details?, shipping?}
 */
function forOrder(ctnr) {
    var out = {};
    var billing = ctnr.billingAddress;
    var details = compact({
        name: billing ? text(text(billing.firstName) + ' ' + text(billing.lastName)) : '',
        email: text(ctnr.customerEmail),
        phone: billing ? text(billing.phone) : '',
        address: billing ? payAddress(billing) : {}
    });
    if (Object.keys(details).length) {
        out.billing_details = details;
    }
    var shipment = ctnr.defaultShipment;
    var shipping = shipment ? shipment.shippingAddress : null;
    if (shipping && text(shipping.address1)) {
        out.shipping = compact({
            name: text(text(shipping.firstName) + ' ' + text(shipping.lastName)),
            phone: text(shipping.phone),
            address: payAddress(shipping)
        });
    }
    return out;
}

/**
 * Splits a wallet's one-line name into first and last; a one-word name is the last name.
 * @param {string} name - full name
 * @returns {{first: string, last: string}} parts
 */
function splitName(name) {
    var parts = text(name).split(/\s+/).filter(function (p) {
        return p !== '';
    });
    if (parts.length <= 1) {
        return { first: '', last: parts[0] || '' };
    }
    return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

/**
 * A state as B2C Commerce stores it: curly apostrophes straightened, upper-case codes.
 * @param {string} state - wallet state
 * @returns {string} state code
 */
function stateCode(state) {
    var value = text(state).replace(/[‘’]/g, "'");
    return value.length <= 3 ? value.toUpperCase() : value;
}

/**
 * Copies a wallet address onto an order address. Must run inside a transaction.
 * @param {dw.order.OrderAddress} target - basket address
 * @param {Object} source - wallet address (name, line1, line2, city, state, postalCode, country)
 * @param {string} [phone] - phone
 */
function apply(target, source, phone) {
    var name = splitName(source.name);
    if (name.last) {
        target.setFirstName(name.first);
        target.setLastName(name.last);
    }
    target.setAddress1(text(source.line1));
    target.setAddress2(text(source.line2));
    target.setCity(text(source.city));
    target.setStateCode(stateCode(source.state));
    target.setPostalCode(text(source.postalCode));
    target.setCountryCode(text(source.country).toUpperCase());
    if (phone) {
        target.setPhone(text(phone));
    }
}

module.exports = {
    forOrder: forOrder,
    splitName: splitName,
    stateCode: stateCode,
    apply: apply
};
