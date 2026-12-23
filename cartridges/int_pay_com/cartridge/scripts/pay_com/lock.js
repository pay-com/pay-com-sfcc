'use strict';

/**
 * A per-key lock for B2C Commerce, which has no database locks: a PayComLock custom object whose key
 * is the lock's name. Creating it in its own transaction either succeeds or fails on the key (at once,
 * or when two requests commit together), so only one request holds it. It carries an expiry, so a
 * request that died holding it blocks nobody for long.
 *
 * Nothing waits: B2C server JavaScript can't sleep. A caller that doesn't get the lock gets
 * LockNotAcquired and retries later (the return page reloads, the webhook job retries the event, the
 * reconciler tries on its next run).
 */

var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var Transaction = require('dw/system/Transaction');
var errors = require('*/cartridge/scripts/pay_com/errors');

var TYPE = 'PayComLock';
var TTL_MS = 2 * 60 * 1000;

/**
 * Takes the lock, or returns false.
 * @param {string} key - lock name
 * @param {number} ttlMs - how long it may be held
 * @returns {boolean} whether this request holds it now
 */
function acquire(key, ttlMs) {
    var nowMs = Date.now();
    try {
        return Transaction.wrap(function () {
            var existing = CustomObjectMgr.getCustomObject(TYPE, key);
            if (existing) {
                var expires = existing.custom.expiresAt;
                if (expires && expires.getTime() > nowMs) {
                    return false;
                }
                CustomObjectMgr.remove(existing);
            }
            var lock = CustomObjectMgr.createCustomObject(TYPE, key);
            lock.custom.expiresAt = new Date(nowMs + ttlMs);
            return true;
        });
    } catch (e) {
        // Another request created it first (the key is unique), at once or at commit.
        return false;
    }
}

/**
 * Lets the lock go.
 * @param {string} key - lock name
 */
function release(key) {
    try {
        Transaction.wrap(function () {
            var lock = CustomObjectMgr.getCustomObject(TYPE, key);
            if (lock) {
                CustomObjectMgr.remove(lock);
            }
        });
    } catch (e) {
        // It expires by itself.
    }
}

/**
 * Runs fn while holding the lock.
 * @param {string} key - lock name
 * @param {Function} fn - the work
 * @returns {*} what fn returns
 * @throws {LockNotAcquired} when another request holds it
 */
function synchronized(key, fn) {
    if (!acquire(key, TTL_MS)) {
        throw new errors.LockNotAcquired(key);
    }
    try {
        return fn();
    } finally {
        release(key);
    }
}

module.exports = {
    TYPE: TYPE,
    acquire: acquire,
    release: release,
    synchronized: synchronized
};
