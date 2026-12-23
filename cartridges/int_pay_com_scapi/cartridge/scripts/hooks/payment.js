'use strict';

/**
 * dw.order.payment.authorize: Shopper Orders' payment-instrument PATCH (and OCAPI) authorize here, and
 * the platform places the order once the instruments are authorized. A Pay.com order is placed only by
 * the Finalizer, after it read the payment from Pay.com, so PAY_COM instruments are refused. Other
 * methods get nothing back, so their own cartridge's hook decides.
 */

var Status = require('dw/system/Status');

/**
 * The payment method of the instrument the platform authorizes.
 * @param {dw.order.OrderPaymentInstrument} instrument - instrument
 * @returns {string} method id
 */
function methodOf(instrument) {
    if (!instrument) {
        return '';
    }
    return String(instrument.paymentMethod || (typeof instrument.getPaymentMethod === 'function' ? instrument.getPaymentMethod() : '') || '');
}

/**
 * dw.order.payment.authorize
 * @param {dw.order.Order} order - order
 * @param {dw.order.OrderPaymentInstrument} instrument - the instrument to authorize
 * @returns {dw.system.Status|undefined} an error for PAY_COM; nothing otherwise
 */
exports.authorize = function (order, instrument) {
    if (methodOf(instrument) !== 'PAY_COM') {
        return undefined;
    }
    return new Status(Status.ERROR, 'pay_com_checkout_only', 'Pay.com orders are paid through the Pay.com checkout.');
};
