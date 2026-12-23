'use strict';

/**
 * Webhooks: store, then process (README "Webhooks").
 *
 * receive() runs in PayDotCom-Webhook: it verifies Pay-Signature (current and previous secret of each
 * environment of the active stack), keeps only the ids in a PayComWebhookEvent keyed by the event id
 * (a second delivery is a no-op), and answers at once. Non-2xx makes Pay.com retry, so only a bad
 * signature, a missing secret or a failed write get one.
 *
 * process() runs in the "Pay.com: process webhooks" job. Each due event is processed once: its order
 * is found (session, then charge, then reference, then metadata.order_id), finalized, and refunds are
 * recorded. Failures wait 10 minutes first, so a failure can't undo an order whose retry succeeded.
 * An event whose order isn't there yet, or whose processing failed, is retried after 1, 5, 15, 30, 60
 * and 120 minutes. Events are kept 3 days (the custom object type's retention).
 */

var CustomObjectMgr = require('dw/object/CustomObjectMgr');
var Transaction = require('dw/system/Transaction');
var app = require('*/cartridge/scripts/pay_com/app');
var config = require('*/cartridge/scripts/pay_com/config');
var credentials = require('*/cartridge/scripts/pay_com/credentials');
var eventParser = require('*/cartridge/scripts/pay_com/event');
var logger = require('*/cartridge/scripts/pay_com/logger');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var refunds = require('*/cartridge/scripts/pay_com/refunds');
var signature = require('*/cartridge/scripts/pay_com/signature');
var stack = require('*/cartridge/scripts/pay_com/stack');
var util = require('*/cartridge/scripts/pay_com/util');

var TYPE = 'PayComWebhookEvent';
var FAILURE_DELAY_MS = 10 * 60 * 1000;
var RETRY_MINUTES = [1, 5, 15, 30, 60, 120];
var COMPLETIONS = ['payment_session.completed', 'charge.succeeded', 'hold.requires_capture'];

/**
 * The secrets of each environment of the active stack.
 * @returns {Array} {environment, secrets}
 */
function secretsByEnvironment() {
    var stackName = config.stack();
    return stack.ENVIRONMENTS.map(function (environment) {
        return { environment: environment, secrets: credentials.webhookSecrets(stackName, environment) };
    }).filter(function (entry) {
        return entry.secrets.length > 0;
    });
}

/**
 * The order whose reference this is.
 * @param {string|null} reference - prefix + order number
 * @returns {string|null} order number
 */
function byReference(reference) {
    var prefix = config.referencePrefix();
    if (!reference || reference.indexOf(prefix) !== 0) {
        return null;
    }
    var order = orderIndex.order(reference.substring(prefix.length));
    return order && order.custom.pay_com_reference === reference ? order.orderNo : null;
}

/**
 * The order an event is about.
 * @param {Object} event - stored ids
 * @returns {dw.order.Order|null} order
 */
function findOrder(event) {
    var orderNo = orderIndex.bySession(event.sessionId) || orderIndex.byCharge(event.chargeId) || byReference(event.reference);
    if (!orderNo && event.chargeId && eventParser.REFUND_TYPES.indexOf(event.type) !== -1) {
        // A refund names its charge; an old order's index entry may be gone: the charge has the reference.
        try {
            var client = app.clientAt(event.where);
            orderNo = client ? byReference(String(client.getCharge(event.chargeId).reference || '')) : null;
        } catch (e) {
            orderNo = null;
        }
    }
    if (!orderNo && event.orderId) {
        var byId = orderIndex.order(event.orderId);
        // The Finalizer still checks the session belongs to it.
        if (byId && orderGateway.instrument(byId)) {
            orderNo = byId.orderNo;
        }
    }
    return orderIndex.order(orderNo);
}

/**
 * Queues the event again with backoff, until the retries run out.
 * @param {dw.object.CustomObject} stored - the event
 * @returns {boolean} whether it was queued again
 */
function retry(stored) {
    var attempt = stored.custom.attempt || 0;
    return Transaction.wrap(function () {
        if (attempt >= RETRY_MINUTES.length) {
            stored.custom.status = 'dropped';
            return false;
        }
        stored.custom.attempt = attempt + 1;
        stored.custom.processAfter = new Date(Date.now() + (RETRY_MINUTES[attempt] * 60 * 1000));
        return true;
    });
}

/**
 * Processes one stored event.
 * @param {dw.object.CustomObject} stored - the event
 * @returns {string} processed, retry or dropped
 */
function processOne(stored) {
    var c = stored.custom;
    var event = {
        id: c.ID,
        type: c.type,
        sessionId: c.sessionId,
        chargeId: c.chargeId,
        reference: c.reference,
        orderId: c.orderId,
        // The environment whose secret signed it, in its stack.
        where: c.environment,
        refundId: c.refundId || null,
        refundAmount: c.refundAmount || null
    };
    var order = findOrder(event);
    if (!order) {
        var queued = retry(stored);
        var loud = !queued && COMPLETIONS.indexOf(event.type) !== -1;
        // A completed payment that matches no order is exactly the mis-sync this cartridge prevents.
        logger[loud ? 'error' : 'info'](queued ? 'Pay.com webhook for an order not found yet; will retry' : 'Pay.com webhook for an unknown order', {
            event_id: event.id,
            type: event.type,
            reference: event.reference
        });
        return queued ? 'retry' : 'dropped';
    }
    try {
        var isRefund = eventParser.REFUND_TYPES.indexOf(event.type) !== -1;
        // Also for an order that has another session by now: a payment on an earlier one is taken for it, or
        // given back.
        app.finalize(order, 'webhook', event.sessionId, event.where);
        if (event.type === 'refund.failed') {
            if (event.refundId) {
                refunds.failed(orderIndex.order(order.orderNo), app.clientFor(order), event.refundId);
            }
        } else if (isRefund) {
            var named = event.refundId ? { id: event.refundId, amount: event.refundAmount } : null;
            refunds.sync(orderIndex.order(order.orderNo), app.clientFor(order), event.chargeId, named);
        }
    } catch (e) {
        logger.error('Pay.com webhook processing failed', { event_id: event.id, order_id: order.orderNo, error: e });
        return retry(stored) ? 'retry' : 'dropped';
    }
    Transaction.wrap(function () {
        c.status = 'processed';
        c.orderNo = String(order.orderNo);
    });
    return 'processed';
}

module.exports = {
    TYPE: TYPE,
    FAILURE_DELAY_MS: FAILURE_DELAY_MS,
    RETRY_MINUTES: RETRY_MINUTES,
    findOrder: findOrder,
    processOne: processOne,

    // PayDotCom-Webhook. Returns {status, body}.
    receive: function (rawBody, header) {
        var environments = secretsByEnvironment();
        if (!environments.length) {
            return { status: 500, body: { error: 'webhook secret not configured' } };
        }
        var verified = null;
        environments.some(function (entry) {
            try {
                signature.verify(header, rawBody, entry.secrets);
                verified = config.stack() + '/' + entry.environment;
                return true;
            } catch (e) {
                return false;
            }
        });
        var event = null;
        if (verified) {
            try {
                event = eventParser.fromJson(rawBody);
            } catch (e) {
                event = null;
            }
        }
        if (!event) {
            logger.warning('Rejected a Pay.com webhook', { verified: !!verified });
            return { status: 400, body: { error: 'invalid signature' } };
        }
        if (!event.affectsOrderPayment && !event.affectsRefunds) {
            return { status: 200, body: { received: true } };
        }
        if (CustomObjectMgr.getCustomObject(TYPE, event.id)) {
            return { status: 200, body: { received: true, duplicate: true } };
        }
        try {
            Transaction.wrap(function () {
                var stored = CustomObjectMgr.createCustomObject(TYPE, event.id);
                stored.custom.type = event.type;
                stored.custom.environment = verified;
                stored.custom.sessionId = event.sessionId;
                stored.custom.chargeId = event.chargeId;
                stored.custom.reference = event.reference;
                stored.custom.orderId = event.orderId;
                stored.custom.refundId = event.refundId;
                stored.custom.refundAmount = event.refundAmount;
                stored.custom.attempt = 0;
                stored.custom.status = 'queued';
                stored.custom.processAfter = new Date(Date.now() + (event.isFailure ? FAILURE_DELAY_MS : 0));
            });
        } catch (e) {
            if (CustomObjectMgr.getCustomObject(TYPE, event.id)) {
                // The same event, delivered twice at once.
                return { status: 200, body: { received: true, duplicate: true } };
            }
            logger.error('Pay.com webhook could not be stored', { event_id: event.id, error: e });
            return { status: 503, body: { error: 'retry' } };
        }
        return { status: 200, body: { received: true, queued: true } };
    },

    // The job step: processes due events, oldest first. Returns counts.
    process: function (limit) {
        var due = util.toArray(CustomObjectMgr.queryCustomObjects(TYPE, 'custom.status = {0} AND custom.processAfter <= {1}', 'custom.processAfter asc', 'queued', new Date()));
        var counts = { processed: 0, retry: 0, dropped: 0 };
        due.slice(0, limit || 200).forEach(function (stored) {
            counts[processOne(stored)] += 1;
        });
        return counts;
    }
};
