'use strict';

/**
 * Who the shopper is to Pay.com, and how often they may start a session.
 *
 * customer_reference_id: a random per-shop id, "sfcc-cust-<uuid>", kept on the customer's profile
 * (pay_com_customer_reference). Never an email or a customer number: two shops on one Pay.com account
 * both have a customer 00001. Guests get a random one for their storefront session.
 *
 * Rate limit: 20 new sessions per 15 minutes per visitor (hashed IP), in PayComRateLimit custom
 * objects (kept a day). Jobs and Business Manager have no shopper and are never limited. A headless
 * checkout counts per SLAS customer instead: its requests may all come from the storefront's server.
 */

var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var UUIDUtils = require('dw/util/UUIDUtils');
var config = require('*/cartridge/scripts/pay_com/config');
var messages = require('*/cartridge/scripts/pay_com/messages');
var util = require('*/cartridge/scripts/pay_com/util');

var RATE_TYPE = 'PayComRateLimit';
var WINDOW_MS = 15 * 60 * 1000;

/**
 * Thrown when a visitor starts too many sessions.
 * @constructor
 */
function SessionLimitReached() {
    this.name = 'SessionLimitReached';
    this.message = messages.text('payment.limit');
}
SessionLimitReached.prototype = Object.create(Error.prototype);

/**
 * A new random reference.
 * @param {string} kind - cust or guest
 * @returns {string} reference
 */
function newReference(kind) {
    return 'sfcc-' + kind + '-' + String(UUIDUtils.createUUID()).toLowerCase();
}

/**
 * The reference of a customer: the profile's, created on first use; a guest's for this session.
 * @param {dw.customer.Customer} shopper - customer, or null for the current one
 * @returns {string} customer_reference_id
 */
function reference(shopper) {
    var who = shopper || (typeof customer !== 'undefined' ? customer : null) || (typeof session !== 'undefined' && session ? session.customer : null);
    if (who && who.registered && who.profile) {
        var profile = who.profile;
        if (!profile.custom.pay_com_customer_reference) {
            Transaction.wrap(function () {
                profile.custom.pay_com_customer_reference = newReference('cust');
            });
        }
        return String(profile.custom.pay_com_customer_reference);
    }
    if (!session.privacy.pay_com_guest_reference) {
        session.privacy.pay_com_guest_reference = newReference('guest');
    }
    return String(session.privacy.pay_com_guest_reference);
}

/**
 * Counts one new session for the visitor.
 * @param {string} [visitor] - who to count (headless: the SLAS customer); the request's IP by default
 * @throws {SessionLimitReached} over the limit
 */
function takeSession(visitor) {
    var address = visitor || (typeof request !== 'undefined' && request ? request.httpRemoteAddress : null);
    var limit = config.sessionLimit();
    if (!address || !(limit > 0)) {
        return;
    }
    var windowNo = Math.floor(Date.now() / WINDOW_MS);
    var key = util.sha256Hex(Site.getCurrent().getID() + '|' + address).substring(0, 40) + '-' + windowNo;
    var allowed = Transaction.wrap(function () {
        var counter = CustomObjectMgr.getCustomObject(RATE_TYPE, key) || CustomObjectMgr.createCustomObject(RATE_TYPE, key);
        var count = (counter.custom.count || 0) + 1;
        if (count > limit) {
            return false;
        }
        counter.custom.count = count;
        return true;
    });
    if (!allowed) {
        throw new SessionLimitReached();
    }
}

module.exports = {
    reference: reference,
    takeSession: takeSession,
    SessionLimitReached: SessionLimitReached
};
