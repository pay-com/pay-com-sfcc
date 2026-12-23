'use strict';

/**
 * The fields of v1 objects the cartridge acts on. The raw answer stays in raw.
 */

var util = require('*/cartridge/scripts/pay_com/util');

/**
 * A payment method as a shop shows it: brand, last four digits and expiry. Never the card number.
 * @param {string} id - pm_…
 * @param {string} type - card, paypal…
 * @param {Object} card - card fields
 * @returns {Object|null} the method, or null without a pm_ id
 */
function buildMethod(id, type, card) {
    if (!/^pm_[a-z0-9_]+$/i.test(String(id || ''))) {
        return null;
    }
    var month = util.str(card, 'exp_month') || '';
    var year = util.str(card, 'exp_year') || '';
    var wallet = card && card.wallet && typeof card.wallet === 'object' ? util.str(card.wallet, 'type') : null;
    return {
        id: String(id),
        type: type || 'card',
        brand: (util.str(card, 'brand') || '').toLowerCase(),
        last4: util.str(card, 'last4') || '',
        expMonth: /^\d{1,2}$/.test(month) ? util.padLeft(month, 2, '0') : month,
        expYear: /^\d{2}$/.test(year) ? '20' + year : year,
        wallet: wallet
    };
}

/**
 * Whether a saved method is a card with everything a shop needs to show it.
 * @param {Object} method - from buildMethod
 * @returns {boolean} whether it is
 */
function isCard(method) {
    return !!method && method.type === 'card' && /^\d{4}$/.test(method.last4)
        && /^(0[1-9]|1[0-2])$/.test(method.expMonth) && /^\d{4}$/.test(method.expYear);
}

/**
 * From a session's or a charge's payment_method and payment_method_details.
 * @param {string} id - pm_…
 * @param {Object} details - payment_method_details
 * @returns {Object|null} the method
 */
function methodFromDetails(id, details) {
    var d = details || {};
    return buildMethod(id, util.str(d, 'type') || 'card', d.card || {});
}

/**
 * From GET /payment_methods/:id or an item of GET /customers/:ref/payment_methods.
 * @param {Object} pm - the payment method
 * @returns {Object|null} the method
 */
function methodFromPaymentMethod(pm) {
    var p = pm || {};
    return buildMethod(p.id, util.str(p, 'type') || '', p.card || {});
}

/**
 * A payment session.
 * @param {Object} data - API answer
 * @returns {Object} session
 */
function paymentSession(data) {
    ['id', 'amount', 'currency'].forEach(function (field) {
        if (data[field] === undefined || data[field] === null) {
            throw new Error('Payment session response is missing "' + field + '".');
        }
    });
    var session = {
        id: String(data.id),
        // The API leaves it out of some answers: '' is unknown, never "not paid".
        status: util.str(data, 'status') || '',
        amount: parseInt(data.amount, 10),
        currency: String(data.currency).toLowerCase(),
        capture: data.capture === undefined || data.capture === null ? true : !!data.capture,
        reference: util.str(data, 'reference'),
        metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
        chargeId: util.str(data, 'charge'),
        holdId: util.str(data, 'hold'),
        clientSecret: util.str(data, 'client_secret'),
        paymentMethodId: util.str(data, 'payment_method'),
        customerReferenceId: util.str(data, 'customer_reference_id'),
        failureCode: util.str(data, 'failure_code'),
        // The API sends failure_message; its docs call it failure_reason.
        failureReason: util.str(data, 'failure_message') || util.str(data, 'failure_reason'),
        raw: data
    };
    session.paymentId = function () {
        return session.chargeId || session.holdId;
    };
    // Nothing was paid on it and nothing can be: declined, expired, or ended in an error at the
    // provider, which reads "completed" without a charge or hold but with the reason.
    session.hasFailed = function () {
        return session.status === 'failed'
            || (session.status === 'completed' && !session.paymentId() && !!(session.failureCode || session.failureReason));
    };
    // Failed without anyone trying to pay on it: it ran out of time.
    session.expiredUnused = function () {
        return session.status === 'failed' && !session.paymentMethodId;
    };
    session.savedPaymentMethod = function () {
        var details = data.payment_method_details && typeof data.payment_method_details === 'object' ? data.payment_method_details : {};
        if (!session.paymentMethodId || !details.setup_future_usage) {
            return null;
        }
        return methodFromDetails(session.paymentMethodId, details);
    };
    return session;
}

/**
 * A setup session (ss_…): saves a payment method without charging it.
 * @param {Object} data - API answer
 * @returns {Object} setup session
 */
function setupSession(data) {
    if (!data.id) {
        throw new Error('Setup session response is missing "id".');
    }
    var session = {
        id: String(data.id),
        status: util.str(data, 'status') || 'open',
        customerReferenceId: util.str(data, 'customer_reference_id'),
        clientSecret: util.str(data, 'client_secret'),
        paymentMethodId: util.str(data, 'payment_method'),
        metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
        failureReason: util.str(data, 'failure_message') || util.str(data, 'failure_reason'),
        raw: data
    };
    session.savedPaymentMethod = function () {
        if (session.status !== 'completed' || !session.paymentMethodId) {
            return null;
        }
        return methodFromDetails(session.paymentMethodId, data.payment_method_details || {});
    };
    return session;
}

module.exports = {
    paymentSession: paymentSession,
    setupSession: setupSession,
    methodFromDetails: methodFromDetails,
    methodFromPaymentMethod: methodFromPaymentMethod,
    isCard: isCard
};
