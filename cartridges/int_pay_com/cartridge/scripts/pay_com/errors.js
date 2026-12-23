'use strict';

/**
 * Errors the Pay.com scripts throw. Messages never carry keys, secrets or card data.
 */

/**
 * Makes a named error type.
 * @param {string} name - error name
 * @param {Function} init - sets the instance's fields
 * @param {Function} [parent] - the type it is a kind of; Error by default
 * @returns {Function} constructor
 */
function errorType(name, init, parent) {
    /**
     * @constructor
     * @param {...*} args - init arguments
     */
    function PayComError() {
        this.name = name;
        init.apply(this, arguments);
        this.stack = new Error(this.message).stack;
    }
    PayComError.prototype = Object.create((parent || Error).prototype);
    PayComError.prototype.constructor = PayComError;
    return PayComError;
}

/** Pay.com answered with an error envelope: {"error": {"type", "code", "message"}}. */
var ApiError = errorType('ApiError', function (httpStatus, type, code, message, details) {
    this.httpStatus = httpStatus;
    this.type = type || null;
    this.code = code || null;
    this.message = message;
    this.details = details || {};
});

ApiError.prototype.isTransactionInFlight = function () {
    return this.code === 'transaction_in_flight';
};
ApiError.prototype.isSessionAlreadyProcessed = function () {
    return this.code === 'session_already_processed';
};
ApiError.prototype.isIdempotencyConflict = function () {
    return this.httpStatus === 409;
};
// The key was used before with another body: an earlier request reached Pay.com, and what became of it is
// not in this answer.
ApiError.prototype.isIdempotencyMismatch = function () {
    return this.httpStatus === 400 && this.type === 'idempotency_error';
};
ApiError.prototype.isRetryable = function () {
    return this.httpStatus === 409 || this.httpStatus === 429 || this.httpStatus >= 500;
};
// Whether the same request with the same idempotency key can still get its answer. Any other error is
// the stored answer to that key: Pay.com gives it again for 24 hours.
ApiError.prototype.isSameKeyRetryable = function () {
    return [409, 429, 502, 503, 504].indexOf(this.httpStatus) !== -1 && !this.isSessionAlreadyProcessed();
};
// Whether a session was refused over billing_details or shipping: a payment can go on without them.
ApiError.prototype.isAboutContactDetails = function () {
    return this.httpStatus === 400 && /billing_details|shipping/.test(String(this.message));
};
ApiError.prototype.chargeId = function () {
    return typeof this.details.charge === 'string' && this.details.charge !== '' ? this.details.charge : null;
};
ApiError.prototype.detailList = function () {
    return Array.isArray(this.details.details) ? this.details.details : [];
};

/** Pay.com could not be reached (timeout, DNS, the service is off). */
var TransportError = errorType('TransportError', function (message) {
    this.message = message || 'Could not reach Pay.com.';
});

/**
 * Pay.com answered that something went wrong while it moved money, and can't say whether the money moved:
 * its provider may have received the request before the error. Sending it again with another key could
 * move the money twice, so a person must look at the payment in the Pay.com dashboard.
 */
var UnknownOutcome = errorType('UnknownOutcome', function () {
    this.message = 'Pay.com could not confirm whether this went through. Check the payment in the Pay.com dashboard before trying again.';
}, TransportError);

/** Another request holds the order's lock. */
var LockNotAcquired = errorType('LockNotAcquired', function (key) {
    this.message = 'Another request is finalizing ' + key + '.';
    this.key = key;
});

/** Connecting failed. The message is safe to show to the merchant; the reason is for logs. */
var ConnectError = errorType('ConnectError', function (reason, message, httpStatus) {
    this.reason = reason;
    this.message = message;
    this.httpStatus = httpStatus || 0;
});
ConnectError.prototype.isUnauthorized = function () {
    return this.httpStatus === 401 || this.httpStatus === 403;
};

/** A webhook whose Pay-Signature doesn't verify. */
var InvalidSignature = errorType('InvalidSignature', function (message) {
    this.message = message;
});

module.exports = {
    ApiError: ApiError,
    TransportError: TransportError,
    UnknownOutcome: UnknownOutcome,
    LockNotAcquired: LockNotAcquired,
    ConnectError: ConnectError,
    InvalidSignature: InvalidSignature
};
