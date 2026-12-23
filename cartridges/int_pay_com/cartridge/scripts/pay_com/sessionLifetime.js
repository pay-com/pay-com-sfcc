'use strict';

/**
 * How long a session can take a payment. Pay.com's own default is 60 minutes,
 * which a shopper who leaves the checkout open outlives; the client asks for a day. Whoever keeps a
 * session stores when it was created (created_at, in ms) and makes a new one once it is too old.
 */

/** Sent as a new session's duration and a refresh's expiry. */
var MINUTES = 1440;

/** An hour less, so a shopper who opens the page has at least that long to pay. */
var REUSE_MS = 82800 * 1000;

var CLOCK_SKEW_MS = 300 * 1000;

/**
 * Whether a kept session can still be shown.
 * @param {number|Date|null} createdAt - when it was created or last refreshed; nothing when unknown
 * @param {number} [now] - current time in ms, for tests
 * @returns {boolean} whether it can
 */
function isFresh(createdAt, now) {
    if (createdAt === null || createdAt === undefined) {
        return false;
    }
    var created = Number(createdAt);
    var at = now === undefined ? Date.now() : now;
    return created > 0 && created <= at + CLOCK_SKEW_MS && at - created < REUSE_MS;
}

module.exports = {
    MINUTES: MINUTES,
    isFresh: isFresh
};
