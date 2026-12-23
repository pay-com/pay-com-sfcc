'use strict';

/**
 * PayComOrder custom objects, keyed by order number: an index of Pay.com orders, so the return URL,
 * webhooks and the reconciler find an order by its session, return token or charge without searching
 * orders (B2C order search doesn't promise to find orders in status CREATED). The order itself stays
 * the source of truth: the Finalizer reloads it. watchUntil is how long the reconciler looks at it.
 */

var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var OrderMgr = require('dw/order/OrderMgr');
var Transaction = require('dw/system/Transaction');
var util = require('*/cartridge/scripts/pay_com/util');

var TYPE = 'PayComOrder';
var DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The index entry of an order.
 * @param {string} orderNo - order number
 * @returns {dw.object.CustomObject|null} entry
 */
function get(orderNo) {
    return CustomObjectMgr.getCustomObject(TYPE, String(orderNo));
}

/**
 * The order itself, with its token: with "Limit Storefront Order Access" on (a site preference), a
 * storefront request can't read an order by its number alone.
 * @param {string} orderNo - order number
 * @returns {dw.order.Order|null} order
 */
function order(orderNo) {
    if (!orderNo) {
        return null;
    }
    var entry = get(orderNo);
    var token = entry ? entry.custom.orderToken : null;
    return token ? OrderMgr.getOrder(String(orderNo), String(token)) : OrderMgr.getOrder(String(orderNo));
}

/**
 * Creates or updates an entry inside a transaction that is already open (a SCAPI hook's).
 * @param {string} orderNo - order number
 * @param {Object} fields - attribute values; null clears one
 */
function write(orderNo, fields) {
    var entry = get(orderNo) || CustomObjectMgr.createCustomObject(TYPE, String(orderNo));
    Object.keys(fields).forEach(function (key) {
        entry.custom[key] = fields[key];
    });
}

/**
 * Creates or updates an entry.
 * @param {string} orderNo - order number
 * @param {Object} fields - attribute values; null clears one
 */
function put(orderNo, fields) {
    Transaction.wrap(function () {
        write(orderNo, fields);
    });
}

/**
 * A date some days from now.
 * @param {number} days - days
 * @returns {Date} date
 */
function inDays(days) {
    return new Date(Date.now() + (days * DAY_MS));
}

/**
 * The first entry matching a query.
 * @param {string} query - custom object query
 * @param {*} value - its argument
 * @returns {string|null} order number
 */
function find(query, value) {
    if (!value) {
        return null;
    }
    var entry = CustomObjectMgr.queryCustomObject(TYPE, query, value);
    return entry ? String(entry.custom.ID) : null;
}

/**
 * The order numbers of a query's entries.
 * @param {string} query - custom object query
 * @param {string} sort - sort
 * @param {*} value - its argument
 * @param {number} [limit] - at most this many
 * @param {*} [second] - its second argument
 * @returns {Array} order numbers
 */
function numbers(query, sort, value, limit, second) {
    var found = util.toArray(second === undefined
        ? CustomObjectMgr.queryCustomObjects(TYPE, query, sort, value)
        : CustomObjectMgr.queryCustomObjects(TYPE, query, sort, value, second));
    return (limit ? found.slice(0, limit) : found).map(function (entry) {
        return String(entry.custom.ID);
    });
}

module.exports = {
    TYPE: TYPE,
    get: get,
    order: order,
    put: put,
    write: write,
    inDays: inDays,

    bySession: function (sessionId) {
        return find('custom.sessionId = {0}', sessionId);
    },

    byTokenHash: function (hash) {
        return find('custom.tokenHash = {0}', hash);
    },

    // By the order's payment (chrg_/hld_) or the charge its hold was captured with.
    byCharge: function (chargeId) {
        return find('custom.paymentId = {0}', chargeId) || find('custom.captureChargeId = {0}', chargeId);
    },

    // Other orders that still name this session (it moved to a newer order of the same shopper).
    othersWithSession: function (sessionId, orderNo) {
        return numbers('custom.sessionId = {0}', null, sessionId).filter(function (no) {
            return no !== String(orderNo);
        });
    },

    // Order numbers the reconciler still looks at, at most limit (all without one): the ones it never
    // checked, then the ones it checked longest ago, so every order gets its turn.
    watched: function (limit) {
        var now = new Date();
        var found = numbers('custom.watchUntil > {0} AND custom.checkedAt = NULL', 'creationDate asc', now)
            .concat(numbers('custom.watchUntil > {0} AND custom.checkedAt != NULL', 'custom.checkedAt asc', now));
        return limit ? found.slice(0, limit) : found;
    },

    // Orders of the same shopper and cart as an entry's, made after it.
    laterWithCart: function (entry) {
        return numbers('custom.cartKey = {0} AND creationDate >= {1}', 'creationDate asc', entry.custom.cartKey, null, entry.creationDate).filter(function (no) {
            return no !== String(entry.custom.ID);
        });
    },

    // Orders held for review that were open when their review began, oldest first.
    openedForReview: function () {
        return numbers('custom.review = {0}', 'creationDate asc', true).filter(function (no) {
            return !get(no).custom.reviewClosed;
        });
    },

    // Orders in a payment state ("authorized", "review"), newest first.
    inState: function (state, limit) {
        return numbers('custom.state = {0}', 'creationDate desc', state, limit);
    },

    // All of them, oldest first.
    allInState: function (state) {
        return numbers('custom.state = {0}', 'creationDate asc', state);
    },

    // Orders a merchant should look at although their payment is settled: a refund that failed.
    withFailedRefund: function (limit) {
        return numbers('custom.refundFailed = {0}', 'creationDate desc', true, limit);
    }
};
