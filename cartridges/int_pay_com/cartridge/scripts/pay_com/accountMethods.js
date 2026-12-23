'use strict';

/**
 * Which payment methods the merchant's Pay.com account offers (Client.paymentMethodTypes()), kept per
 * stack and environment so the sandbox's list never stands in for live's. The state is
 * {lists: {<stack>_<env>: {types, at}}, errors: {<stack>_<env>: {code, status}}, known: [...]}.
 *
 * The platform reads it (refresh()) after connecting an environment, after a key is saved, once a day
 * and when the merchant asks; it drops an environment's list (forget()) when that key is disconnected.
 * A failed read keeps the list it had and records why.
 *
 * Every type ever listed stays in catalog() (known()), so an order paid with a method the account has
 * since dropped can still be named; offered() says which of them the checkout may show now.
 *
 * Where the state lives is the store's (load(), save()): see paymentOptions.js.
 */

var errors = require('*/cartridge/scripts/pay_com/errors');
var paymentMethods = require('*/cartridge/scripts/pay_com/paymentMethods');
var stack = require('*/cartridge/scripts/pay_com/stack');

/** Pay.com refused the key (401, 403). */
var ERROR_REFUSED = 'refused';

/** Pay.com answered with another error status. */
var ERROR_STATUS = 'status';

/** No answer: a timeout, DNS, TLS. */
var ERROR_UNREACHABLE = 'unreachable';

/**
 * @constructor
 * @param {Object} store - load(): Object, save(Object)
 * @param {string} stackName - the stack (stack.js)
 * @param {Object} [logger] - warning(message, context)
 * @param {Function} [clock] - the time in seconds, for tests
 */
function AccountMethods(store, stackName, logger, clock) {
    this.store = store;
    this.stack = stackName;
    this.logger = logger || null;
    this.clock = clock || function () {
        return Math.floor(Date.now() / 1000);
    };
}

/**
 * Whether a value is a plain object (not an array).
 * @param {*} value - candidate
 * @returns {boolean} whether it is
 */
function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether a value is an integer.
 * @param {*} value - candidate
 * @returns {boolean} whether it is
 */
function isInt(value) {
    return typeof value === 'number' && Math.floor(value) === value && Math.abs(value) !== Infinity;
}

/**
 * The strings of a list.
 * @param {Array} list - values
 * @returns {Array} strings
 */
function strings(list) {
    return list.filter(function (item) {
        return typeof item === 'string';
    });
}

/**
 * The stored state, with each part of the expected shape.
 * @param {AccountMethods} self - this
 * @returns {Object} {lists, errors, known}
 */
function state(self) {
    var loaded = self.store.load();
    var stored = isObject(loaded) ? loaded : {};
    return {
        lists: isObject(stored.lists) ? stored.lists : {},
        errors: isObject(stored.errors) ? stored.errors : {},
        known: Array.isArray(stored.known) ? stored.known : []
    };
}

/**
 * Where an environment's list is kept: per stack, so two never mix.
 * @param {AccountMethods} self - this
 * @param {string} environment - live or sandbox
 * @returns {string} slot
 */
function slot(self, environment) {
    if (!stack.isEnvironment(environment)) {
        throw new Error('Unknown environment "' + environment + '".');
    }
    return self.stack + '_' + environment;
}

/**
 * Records a failed read.
 * @param {AccountMethods} self - this
 * @param {string} where - slot
 * @param {string} code - ERROR_ constant
 * @param {number} status - HTTP status, 0 when there was no answer
 * @param {string} environment - live or sandbox
 */
function fail(self, where, code, status, environment) {
    var current = state(self);
    current.errors[where] = { code: code, status: status };
    self.store.save(current);
    if (self.logger) {
        self.logger.warning('Could not read the Pay.com account\'s payment methods', { environment: environment, status: status });
    }
}

/**
 * The account's method types in an environment, in Pay.com's order (the card among them), or null when
 * they were never read.
 * @param {string} environment - live or sandbox
 * @returns {Array|null} types
 */
AccountMethods.prototype.types = function (environment) {
    var list = state(this).lists[slot(this, environment)];
    if (!isObject(list) || !Array.isArray(list.types)) {
        return null;
    }
    return strings(list.types);
};

/**
 * When an environment's list was last read (seconds); 0 when never.
 * @param {string} environment - live or sandbox
 * @returns {number} time
 */
AccountMethods.prototype.readAt = function (environment) {
    var list = state(this).lists[slot(this, environment)];
    return isObject(list) && isInt(list.at) ? list.at : 0;
};

/**
 * Why the last read of an environment's list failed, or null when it didn't: `code` is one of the
 * ERROR_ constants, `status` the HTTP status (0 when there was no answer).
 * @param {string} environment - live or sandbox
 * @returns {Object|null} {code, status}
 */
AccountMethods.prototype.lastError = function (environment) {
    var error = state(this).errors[slot(this, environment)];
    if (!isObject(error) || typeof error.code !== 'string') {
        return null;
    }
    return { code: error.code, status: isInt(error.status) ? error.status : 0 };
};

/**
 * lastError() in English.
 * @param {string} environment - live or sandbox
 * @returns {string|null} message
 */
AccountMethods.prototype.lastErrorMessage = function (environment) {
    var error = this.lastError(environment);
    if (error === null) {
        return null;
    }
    if (error.code === ERROR_REFUSED) {
        return 'Pay.com refused the API key.';
    }
    if (error.code === ERROR_UNREACHABLE) {
        return 'Could not reach Pay.com.';
    }
    return 'Pay.com answered ' + error.status + '.';
};

/**
 * Every type any environment's list has had on this shop (in this stack or another).
 * @returns {Array} types
 */
AccountMethods.prototype.known = function () {
    return strings(state(this).known);
};

/**
 * Reads an environment's list with its key. A failure keeps the list it had.
 * @param {string} environment - live or sandbox
 * @param {Object} client - the environment's API client
 * @returns {boolean} whether it was read
 */
AccountMethods.prototype.refresh = function (environment, client) {
    var where = slot(this, environment);
    var types;
    try {
        types = client.paymentMethodTypes();
    } catch (e) {
        if (e instanceof errors.ApiError) {
            var refused = e.httpStatus === 401 || e.httpStatus === 403;
            fail(this, where, refused ? ERROR_REFUSED : ERROR_STATUS, e.httpStatus, environment);
            return false;
        }
        if (e instanceof errors.TransportError) {
            fail(this, where, ERROR_UNREACHABLE, 0, environment);
            return false;
        }
        throw e;
    }

    var current = state(this);
    current.lists[where] = { types: types, at: this.clock() };
    delete current.errors[where];
    var known = this.known();
    types.forEach(function (type) {
        if (known.indexOf(type) === -1) {
            known.push(type);
        }
    });
    current.known = known;
    this.store.save(current);
    return true;
};

/**
 * Drops an environment's list, for example when its key is disconnected. Its types stay known.
 * @param {string} environment - live or sandbox
 */
AccountMethods.prototype.forget = function (environment) {
    var current = state(this);
    var where = slot(this, environment);
    delete current.lists[where];
    delete current.errors[where];
    this.store.save(current);
};

/**
 * The methods that get a payment option of their own, in checkout order: Apple Pay and Google Pay (a
 * session adds them when the account has them set up, listed or not), then the environment's list,
 * then every type listed before. Never the card's (the shop's main option) or OTHER.
 * @param {string} environment - live or sandbox
 * @returns {Array} types
 */
AccountMethods.prototype.catalog = function (environment) {
    return paymentMethods.optionTypes(paymentMethods.WALLETS.concat(this.types(environment) || [], this.known()));
};

/**
 * The catalog's methods the checkout may show now: the wallets and the environment's list. Before the
 * list is read, only the wallets.
 * @param {string} environment - live or sandbox
 * @returns {Array} types
 */
AccountMethods.prototype.offered = function (environment) {
    return paymentMethods.optionTypes(paymentMethods.WALLETS.concat(this.types(environment) || []));
};

/**
 * Whether a method's option may show now: OTHER, the card, a wallet, or a method of the environment's list.
 * @param {string} environment - live or sandbox
 * @param {string} type - method type
 * @returns {boolean} whether it may
 */
AccountMethods.prototype.isOffered = function (environment, type) {
    return type === paymentMethods.OTHER || type === paymentMethods.CARD || this.offered(environment).indexOf(type) !== -1;
};

AccountMethods.ERROR_REFUSED = ERROR_REFUSED;
AccountMethods.ERROR_STATUS = ERROR_STATUS;
AccountMethods.ERROR_UNREACHABLE = ERROR_UNREACHABLE;

module.exports = AccountMethods;
