'use strict';

/**
 * Refunds reach the order: those made in Business Manager (adminActions) and those made in Pay.com's
 * dashboard (refund webhooks). The order keeps every refund in pay_com_refunds and the total refunded
 * in minor units, so nothing is counted twice; a full refund sets pay_com_payment_state "refunded".
 * B2C Commerce has no refund object on orders, so each refund is also a note.
 *
 * Each record carries its Pay.com refund id (rfnd_…), as WooCommerce's refunds do: Business Manager's
 * from POST /refunds, a dashboard refund's from its signed refund.succeeded event. How much was
 * refunded always comes from GET /charges/:id (amount_refunded, which counts only refunds that went
 * through); the event only names the part that is its refund. A charge.refunded event names none (its
 * resource is the charge), so a refund whose refund.succeeded never arrives stays unnamed.
 *
 * A bank can hold a refund for days ("pending") and refuse it in the end: then the order is flagged in
 * Pay.com > Orders, once per refund, because the shopper didn't get the money.
 */

var Transaction = require('dw/system/Transaction');
var money = require('*/cartridge/scripts/pay_com/money');
var orderIndex = require('*/cartridge/scripts/pay_com/orderIndex');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var paymentActions = require('*/cartridge/scripts/pay_com/paymentActions');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * The charge refunds go through: the capture's charge after a manual capture, else the payment. A hold
 * captured in Pay.com's dashboard is read once for its charge.
 * @param {dw.order.Order} order - order
 * @param {Object} client - client of the order's environment
 * @returns {string|null} chrg_…
 */
function chargeOf(order, client) {
    if (order.custom.pay_com_capture_charge_id) {
        return String(order.custom.pay_com_capture_charge_id);
    }
    var paymentId = String(order.custom.pay_com_payment_id || order.custom.pay_com_review_payment_id || '');
    if (paymentId.indexOf('hld_') === 0 && ['paid', 'refunded', 'review'].indexOf(order.custom.pay_com_payment_state) !== -1) {
        var captured = paymentActions.itemsOf(client.getHold(paymentId).charges).filter(function (charge) {
            return charge.id && !paymentActions.isFailed(charge);
        })[0];
        if (!captured) {
            return null;
        }
        Transaction.wrap(function () {
            order.custom.pay_com_capture_charge_id = String(captured.id);
        });
        orderIndex.put(order.orderNo, { captureChargeId: String(captured.id) });
        return String(captured.id);
    }
    return paymentId.indexOf('chrg_') === 0 ? paymentId : null;
}

/**
 * The refunds the order recorded.
 * @param {dw.order.Order} order - order
 * @returns {Array} {id, amount, source, at, status?}: status is pending or failed; none once it went through
 */
function recordsOf(order) {
    var records = util.parseJson(order.custom.pay_com_refunds, []);
    return Array.isArray(records) ? records : [];
}

/**
 * "12.50 USD".
 * @param {number} minor - minor units
 * @param {dw.order.Order} order - order (currency)
 * @returns {string} text
 */
function shown(minor, order) {
    var currency = String(order.currencyCode).toLowerCase();
    return money.fromMinorUnits(minor, currency) + ' ' + currency.toUpperCase();
}

/**
 * Records refunds on the order. Must run inside a transaction.
 * @param {dw.order.Order} order - order
 * @param {number} amount - minor units refunded now
 * @param {string} refundId - Pay.com refund id, or '' when only the total is known
 * @param {string} source - business_manager or pay_com
 * @param {number} chargeAmount - the charge's amount, to tell a full refund
 * @param {boolean} [pending] - accepted, but the bank hasn't paid it back yet
 * @returns {boolean} whether it was new
 */
function record(order, amount, refundId, source, chargeAmount, pending) {
    var refunds = recordsOf(order);
    var known = refundId ? refunds.filter(function (r) {
        return r.id === refundId;
    })[0] : null;
    if (known) {
        // Its webhook was here first.
        known.source = source === 'business_manager' ? source : known.source;
        order.custom.pay_com_refunds = JSON.stringify(refunds);
        return false;
    }
    var made = {
        id: refundId || '', amount: amount, source: source, at: new Date().toISOString()
    };
    if (pending) {
        made.status = 'pending';
    }
    refunds.push(made);
    var total = (order.custom.pay_com_amount_refunded || 0) + amount;
    order.custom.pay_com_refunds = JSON.stringify(refunds);
    order.custom.pay_com_amount_refunded = total;
    orderGateway.note(order, 'Refunded ' + shown(amount, order)
        + (source === 'pay_com' ? ' in Pay.com.' : ' from Business Manager.') + (refundId ? ' Refund ' + refundId + '.' : '')
        + (pending ? ' Refund pending at the bank.' : ''));
    var entry = orderIndex.get(order.orderNo);
    if (entry && entry.custom.refundFailed) {
        // This one takes the place of the refund that failed.
        orderIndex.put(order.orderNo, { refundFailed: false });
    }
    if (chargeAmount > 0 && total >= chargeAmount) {
        order.custom.pay_com_payment_state = 'refunded';
        orderIndex.put(order.orderNo, { state: 'refunded', watchUntil: null });
    }
    return true;
}

/**
 * A refund the bank refused: it no longer counts, and the order is flagged, once per refund. The refund
 * of a payment the order didn't keep (a late or duplicate one) counts nowhere, but is flagged too.
 * @param {dw.order.Order} order - order
 * @param {Object} refund - the refund, from the API
 */
function fail(order, refund) {
    var id = String(refund.id);
    var known = util.parseJson(order.custom.pay_com_failed_refunds, []);
    if (known.indexOf(id) !== -1) {
        return;
    }
    var records = recordsOf(order);
    var made = records.filter(function (r) {
        return r.id === id && r.status !== 'failed';
    })[0];
    var amount = made ? made.amount : parseInt(refund.amount || 0, 10);
    Transaction.wrap(function () {
        known.push(id);
        order.custom.pay_com_failed_refunds = JSON.stringify(known);
        if (made) {
            made.status = 'failed';
            order.custom.pay_com_refunds = JSON.stringify(records);
            order.custom.pay_com_amount_refunded = Math.max(0, (order.custom.pay_com_amount_refunded || 0) - amount);
            if (order.custom.pay_com_payment_state === 'refunded') {
                order.custom.pay_com_payment_state = 'paid';
                orderIndex.put(order.orderNo, { state: 'paid' });
            }
        }
        orderGateway.note(order, 'Refund ' + id + (amount > 0 ? ' of ' + shown(amount, order) : '') + ' failed at the bank: the shopper did not get the money. '
            + (made ? 'Refund it again in Pay.com > Orders, or another way.' : 'Refund it in the Pay.com dashboard.'));
        orderIndex.put(order.orderNo, { refundFailed: true });
    });
}

/**
 * Reads what became of the refunds that were pending at the bank.
 * @param {dw.order.Order} order - order
 * @param {Object} client - client of the order's environment
 */
function settlePending(order, client) {
    recordsOf(order).filter(function (r) {
        return r.status === 'pending' && r.id;
    }).forEach(function (r) {
        var refund = client.getRefund(r.id);
        if (paymentActions.isFailed(refund)) {
            fail(order, refund);
        } else if (!paymentActions.isPending(refund)) {
            var records = recordsOf(order);
            records.forEach(function (made) {
                if (made.id === r.id) {
                    delete made.status;
                }
            });
            Transaction.wrap(function () {
                order.custom.pay_com_refunds = JSON.stringify(records);
                orderGateway.note(order, 'Refund ' + r.id + ' of ' + shown(r.amount, order) + ' went through.');
            });
        }
    });
}

/**
 * What the bank hasn't paid back yet.
 * @param {dw.order.Order} order - order
 * @returns {number} minor units
 */
function pendingAmount(order) {
    return recordsOf(order).reduce(function (sum, r) {
        return r.status === 'pending' ? sum + r.amount : sum;
    }, 0);
}

/**
 * What was refunded and went through, as the order recorded it: what amount_refunded counts too.
 * @param {dw.order.Order} order - order
 * @returns {number} minor units
 */
function wentThrough(order) {
    return (order.custom.pay_com_amount_refunded || 0) - pendingAmount(order);
}

/**
 * The start of the keys of Business Manager's refunds of a charge.
 * @param {string} chargeId - chrg_…
 * @returns {string} prefix
 */
function keyPrefix(chargeId) {
    return 'refund-' + chargeId + '-';
}

module.exports = {
    chargeOf: chargeOf,
    keyPrefix: keyPrefix,
    record: record,
    settlePending: settlePending,

    // Records a refund Business Manager made whose answer was lost, and returns it; null when there is none.
    recordLost: function (order, client, charge) {
        var recorded = recordsOf(order).map(function (r) {
            return r.id;
        });
        var lost = paymentActions.itemsOf(charge.refunds).filter(function (made) {
            var key = paymentActions.metadataOf(made, paymentActions.REFUND_KEY) || '';
            return key.indexOf(keyPrefix(charge.id)) === 0 && !paymentActions.isFailed(made) && recorded.indexOf(String(made.id)) === -1;
        })[0];
        if (!lost) {
            return null;
        }
        if (!paymentActions.isPending(lost)) {
            // Counted already when its charge.refunded came first: then this names it.
            this.sync(order, client, String(charge.id), { id: String(lost.id), amount: parseInt(lost.amount, 10) });
        }
        Transaction.wrap(function () {
            record(order, parseInt(lost.amount, 10), String(lost.id), 'business_manager', parseInt(charge.amount || 0, 10), paymentActions.isPending(lost));
        });
        return lost;
    },

    // How many refunds Business Manager made, and refunds failed: a new refund needs a key of its own.
    countMade: function (order) {
        return util.parseJson(order.custom.pay_com_failed_refunds, []).length + recordsOf(order).filter(function (r) {
            return r.source === 'business_manager' && r.status !== 'failed';
        }).length;
    },

    // What a merchant can still refund, in minor units: refunds on their way count as made.
    left: function (order, charge) {
        var paidBack = Math.max(parseInt(charge.amount_refunded || 0, 10), wentThrough(order));
        return parseInt(charge.amount || 0, 10) - paidBack - pendingAmount(order);
    },

    // A refund.failed event names the refund; Pay.com says whether it really failed, and of which charge.
    failed: function (order, client, refundId) {
        var refund = client.getRefund(refundId);
        var ours = [chargeOf(order, client)].concat(util.parseJson(order.custom.pay_com_voided_payment_ids, []));
        if (!paymentActions.isFailed(refund) || ours.indexOf(String(refund.charge)) === -1) {
            return false;
        }
        fail(order, refund);
        return true;
    },

    // A refund event: compare what Pay.com says was refunded with what the order recorded. `refund`
    // ({id, amount}) is the refund a refund.succeeded event names; null for charge.refunded.
    sync: function (order, client, eventChargeId, refund) {
        var chargeId = chargeOf(order, client);
        if (!chargeId || (eventChargeId && eventChargeId !== chargeId)) {
            return false;
        }
        settlePending(order, client);
        var refundId = refund && refund.id ? String(refund.id) : '';
        var recorded = recordsOf(order);
        if (refundId && recorded.some(function (r) {
            return r.id === refundId;
        })) {
            // Made from Business Manager, or its event came already.
            return false;
        }
        var charge = client.getCharge(chargeId);
        var chargeAmount = parseInt(charge.amount || 0, 10);
        var missing = parseInt(charge.amount_refunded || 0, 10) - wentThrough(order);
        var changed = false;
        Transaction.wrap(function () {
            if (missing > 0) {
                // The event's refund is (at most) what is missing; anything beyond it waits for its own event.
                var named = refundId ? Math.min(refund.amount > 0 ? refund.amount : missing, missing) : 0;
                if (named > 0) {
                    record(order, named, refundId, 'pay_com', chargeAmount);
                }
                if (missing - named > 0) {
                    record(order, missing - named, '', 'pay_com', chargeAmount);
                }
                changed = true;
                return;
            }
            if (!refundId) {
                return;
            }
            // Already counted, unnamed (its charge.refunded came first): name the record of its amount.
            var unnamed = recorded.filter(function (r) {
                return !r.id && r.source === 'pay_com' && (!(refund.amount > 0) || r.amount === refund.amount);
            });
            if (unnamed.length === 1 || (unnamed.length > 1 && refund.amount > 0)) {
                unnamed[0].id = refundId;
                order.custom.pay_com_refunds = JSON.stringify(recorded);
                orderGateway.note(order, 'The refund of ' + shown(unnamed[0].amount, order) + ' made in Pay.com is refund ' + refundId + '.');
                changed = true;
            }
        });
        return changed;
    }
};
