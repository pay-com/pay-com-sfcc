'use strict';

/**
 * Captures, cancellations and refunds that can be tried again.
 *
 * Pay.com keeps the first answer to an idempotency key for 24 hours, an error too, and gives it again
 * to every later request with that key. So after an error answer the same key can never succeed, while
 * a new key after a lost answer could move the money twice. Each action here:
 *
 * 0. for a refund or capture, looks whether an earlier call made it;
 * 1. sends the caller's key. A lost answer (TransportError) or a "try later" one (409, 429, 502 to 504)
 *    is thrown: the caller tries again later with the same key;
 * 2. after any other error, reads at Pay.com whether the action was done after all, and then returns it;
 * 3. after a refusal, sends it once more with a key of its own for this hour. That error is thrown;
 * 4. after a server error, throws UnknownOutcome instead: the provider may have received the request, and
 *    Pay.com doesn't list a refund or capture that ended this way.
 */

var errors = require('*/cartridge/scripts/pay_com/errors');
var util = require('*/cartridge/scripts/pay_com/util');

/** Marks the refunds of one action in their metadata, to find one whose answer was an error. */
var REFUND_KEY = 'refund_key';

/**
 * This hour in UTC: yyyymmddhh.
 * @returns {string} the hour
 */
function hour() {
    return util.now().toISOString().substring(0, 13).replace(/[^0-9]/g, '');
}

/**
 * Whether an error doesn't rule out that the provider did it.
 * @param {Object} e - ApiError
 * @returns {boolean} whether it may be done
 */
function mayBeDone(e) {
    return e.isIdempotencyMismatch() || (e.httpStatus >= 500 && !e.isSameKeyRetryable());
}

/**
 * Sends an action, once more when an error answer turns out to have done nothing.
 * @param {string} key - the caller's idempotency key
 * @param {Function} send - sends the action with a key
 * @param {Function} done - reads the action's result at Pay.com, or null when it wasn't done
 * @param {boolean} [harmless] - whether doing it twice moves no money twice
 * @returns {Object} the action's result
 */
function run(key, send, done, harmless) {
    var made;
    try {
        return send(key);
    } catch (e) {
        if (!(e instanceof errors.ApiError) || e.isSameKeyRetryable()) {
            throw e;
        }
        made = done();
        if (made) {
            return made;
        }
        if (!harmless && mayBeDone(e)) {
            throw new errors.UnknownOutcome();
        }
    }
    try {
        return send(key + '-' + hour());
    } catch (e) {
        if (harmless || !(e instanceof errors.ApiError) || !mayBeDone(e)) {
            throw e;
        }
        made = done();
        if (made) {
            return made;
        }
        throw new errors.UnknownOutcome();
    }
}

/**
 * A resource's list of others: {"data": [...]}.
 * @param {*} list - the list
 * @returns {Array} its objects
 */
function itemsOf(list) {
    var items = list && typeof list === 'object' && Array.isArray(list.data) ? list.data : [];
    return items.filter(function (item) {
        return item && typeof item === 'object';
    });
}

/**
 * A resource inside another carries its metadata as {"fields": {"key": {"stringValue": …}}}.
 * @param {Object} resource - the resource
 * @param {string} key - metadata key
 * @returns {string|null} its value
 */
function metadataOf(resource, key) {
    var metadata = resource.metadata && typeof resource.metadata === 'object' ? resource.metadata : {};
    var field = metadata.fields && typeof metadata.fields === 'object' ? metadata.fields[key] : null;
    var value = metadata[key];
    if (value === undefined || value === null) {
        value = field ? field.stringValue || field.string_value : null;
    }
    return value === undefined || value === null || typeof value === 'object' ? null : String(value);
}

/**
 * Whether Pay.com accepted a refund that hasn't gone through yet: it can still fail (refund.failed).
 * @param {Object} made - the refund
 * @returns {boolean} whether it is pending
 */
function isPending(made) {
    return !!made && made.status === 'pending';
}

/**
 * Whether a refund didn't go through.
 * @param {Object} made - the refund
 * @returns {boolean} whether it failed
 */
function isFailed(made) {
    return !!made && (made.status === 'failed' || made.status === 'blocked');
}

/**
 * A refund or capture that Pay.com answers as created can still say that it failed.
 * @param {Object} made - the refund or the capture's charge
 * @returns {Object} the same
 */
function accepted(made) {
    if (isFailed(made)) {
        throw new errors.ApiError(400, null, null, made.failure_message ? String(made.failure_message) : 'It was refused.');
    }
    return made;
}

/**
 * Whether a hold is cancelled.
 * @param {Object} hold - the hold
 * @returns {boolean} whether it is
 */
function isCancelled(hold) {
    return !!hold.canceled || hold.status === 'canceled';
}

/**
 * The hold's capture, when it was captured for this amount.
 * @param {Object} hold - the hold
 * @param {number|null} amount - minor units; null for the full hold
 * @returns {Object|null} the capture's charge
 */
function captureOf(hold, amount) {
    if (hold.status !== 'succeeded') {
        return null;
    }
    var wanted = amount === null || amount === undefined ? hold.amount : amount;
    var found = itemsOf(hold.charges).filter(function (charge) {
        var status = charge.status || 'succeeded';
        var amountFits = wanted === undefined || wanted === null || charge.amount === undefined || charge.amount === null
            || Number(charge.amount) === Number(wanted);
        return (status === 'succeeded' || status === 'pending') && amountFits;
    });
    return found.length ? found[0] : null;
}

/**
 * The refunds refund() made with this key, those that failed too. Pay.com leaves out one that ended in an
 * error at the provider.
 * @param {Object} client - Pay.com client
 * @param {string} chargeId - chrg_…
 * @param {string} key - the refund's key
 * @returns {Array} the refunds
 */
function refundsWith(client, chargeId, key) {
    return itemsOf(client.getCharge(chargeId).refunds).filter(function (made) {
        return metadataOf(made, REFUND_KEY) === key;
    });
}

/**
 * The first refund of a list that didn't fail.
 * @param {Array} list - refunds
 * @returns {Object|null} the refund
 */
function standing(list) {
    return list.filter(function (made) {
        return !isFailed(made);
    })[0] || null;
}

/**
 * The refund an earlier refund() with this key made, or null.
 * @param {Object} client - Pay.com client
 * @param {string} chargeId - chrg_…
 * @param {string} key - that refund's key
 * @returns {Object|null} the refund
 */
function findRefund(client, chargeId, key) {
    return standing(refundsWith(client, chargeId, key));
}

/**
 * Refunds a charge. See isPending(): the money may not have moved yet.
 * @param {Object} client - Pay.com client
 * @param {string} chargeId - chrg_…
 * @param {number|null} amount - minor units; null refunds the full charge
 * @param {string|null} reference - the merchant's reference
 * @param {string} key - one per refund: a second refund of the same amount needs another
 * @param {Object} [metadata] - more metadata
 * @returns {Object} the refund
 */
function refund(client, chargeId, amount, reference, key, metadata) {
    // Looks first: after a day Pay.com has forgotten the key, and would refund again.
    var earlier = refundsWith(client, chargeId, key);
    if (standing(earlier)) {
        return standing(earlier);
    }
    var marked = {};
    Object.keys(metadata || {}).forEach(function (name) {
        marked[name] = metadata[name];
    });
    marked[REFUND_KEY] = key;
    // The key's own answer still says "pending" for a refund that failed later.
    return run(earlier.length ? key + '-after-' + earlier.length : key, function (used) {
        return accepted(client.createRefund(chargeId, amount, reference, used, marked));
    }, function () {
        return findRefund(client, chargeId, key);
    });
}

/**
 * Captures a hold once: called again for the same amount, it returns that capture.
 * @param {Object} client - Pay.com client
 * @param {string} holdId - hld_…
 * @param {number|null} amount - minor units; null captures the full hold
 * @param {string} key - one per capture
 * @returns {Object} the capture's charge
 */
function capture(client, holdId, amount, key) {
    var earlier = captureOf(client.getHold(holdId), amount);
    if (earlier) {
        return earlier;
    }
    return run(key, function (used) {
        return accepted(client.captureHold(holdId, amount, used));
    }, function () {
        return captureOf(client.getHold(holdId), amount);
    });
}

/**
 * Cancels a hold. Throws an ApiError too when Pay.com answers with a hold that still stands: the provider
 * refused to release it.
 * @param {Object} client - Pay.com client
 * @param {string} holdId - hld_…
 * @param {string} key - one per hold
 * @returns {Object} the hold, cancelled
 */
function cancel(client, holdId, key) {
    return run(key, function (used) {
        var hold = client.cancelHold(holdId, used);
        if (!isCancelled(hold)) {
            throw new errors.ApiError(400, null, null, 'The authorization could not be cancelled.');
        }
        return hold;
    }, function () {
        var hold = client.getHold(holdId);
        return isCancelled(hold) ? hold : null;
    }, true);
}

module.exports = {
    REFUND_KEY: REFUND_KEY,
    refund: refund,
    capture: capture,
    cancel: cancel,
    findRefund: findRefund,
    itemsOf: itemsOf,
    metadataOf: metadataOf,
    isPending: isPending,
    isFailed: isFailed
};
