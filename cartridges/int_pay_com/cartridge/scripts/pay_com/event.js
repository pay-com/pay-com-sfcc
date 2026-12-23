'use strict';

/**
 * A webhook event envelope {"id", "type", "created", "data"}. Only a trigger: the
 * Finalizer re-reads the session from the API and never trusts data.
 */

var ORDER_PAYMENT_TYPES = [
    'payment_session.completed',
    'payment_session.failed',
    'charge.succeeded',
    'charge.failed',
    'charge.pending',
    'hold.requires_capture',
    'hold.succeeded',
    'hold.captured',
    'hold.failed',
    'hold.canceled'
];

var REFUND_TYPES = ['charge.refunded', 'refund.succeeded', 'refund.failed'];

var FAILURE_TYPES = ['payment_session.failed', 'charge.failed', 'hold.failed', 'hold.canceled'];

/**
 * A string id from a value, or null.
 * @param {*} value - value
 * @returns {string|null} id
 */
function id(value) {
    return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Parses an event. Call only after the signature verified the same raw body.
 * @param {string} rawBody - request body
 * @returns {Object} event
 * @throws {Error} when the body is not a Pay.com event
 */
function fromJson(rawBody) {
    var decoded;
    try {
        decoded = JSON.parse(rawBody);
    } catch (e) {
        decoded = null;
    }
    if (!decoded || typeof decoded !== 'object' || !decoded.id || !decoded.type) {
        throw new Error('Webhook body is not a Pay.com event.');
    }
    var data = decoded.data && typeof decoded.data === 'object' ? decoded.data : {};
    var type = String(decoded.type);
    var dot = type.indexOf('.');
    var resource = dot === -1 ? type : type.substring(0, dot);
    var sessionRef = data.payment_session && typeof data.payment_session === 'object' ? data.payment_session.id : data.payment_session;
    return {
        id: String(decoded.id),
        type: type,
        resource: resource,
        reference: data.reference !== undefined && data.reference !== null ? String(data.reference) : null,
        orderId: data.metadata && typeof data.metadata === 'object' && data.metadata.order_id !== undefined ? String(data.metadata.order_id) : null,
        sessionId: resource === 'payment_session' ? id(data.id) : id(sessionRef),
        chargeId: resource === 'charge' ? id(data.id) : id(data.charge),
        // A refund event's resource is the refund: its id names it on the order. Its amount only
        // splits what GET /charges/:id says was refunded; it never adds to it.
        refundId: resource === 'refund' && /^\w{1,64}$/.test(String(data.id || '')) ? String(data.id) : null,
        refundAmount: resource === 'refund' && typeof data.amount === 'number' && data.amount > 0 ? Math.floor(data.amount) : null,
        affectsOrderPayment: ORDER_PAYMENT_TYPES.indexOf(type) !== -1,
        affectsRefunds: REFUND_TYPES.indexOf(type) !== -1,
        isFailure: FAILURE_TYPES.indexOf(type) !== -1,
        // A refund the bank refused after Pay.com had accepted it: the shopper didn't get the money.
        isRefundFailure: type === 'refund.failed'
    };
}

module.exports = {
    ORDER_PAYMENT_TYPES: ORDER_PAYMENT_TYPES,
    REFUND_TYPES: REFUND_TYPES,
    fromJson: fromJson
};
