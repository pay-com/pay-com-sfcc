'use strict';

/**
 * The PAY_COM payment processor's SFRA hooks.
 *
 * Handle (SubmitPayment): the basket pays with one PAY_COM instrument for what gift certificates
 * leave, which keeps the Pay.com option the shopper picked (pay_com_method). Nothing is charged; the
 * payment details are entered on the review step.
 *
 * Authorize: refuses. A Pay.com order is placed only by the Finalizer, after it read the payment from
 * the API (CheckoutServices-PlaceOrder is prepended for Pay.com baskets). Any other path that tries to
 * authorize and place a Pay.com order (SFRA's own PlaceOrder, a custom checkout) stops here.
 */

var Transaction = require('dw/system/Transaction');
var util = require('*/cartridge/scripts/pay_com/util');

var METHOD_ID = 'PAY_COM';

/**
 * SubmitPayment: one PAY_COM instrument on the basket, with the option picked.
 * @param {dw.order.Basket} basket - basket
 * @param {Object} [paymentInformation] - from the billing form (payComMethod)
 * @returns {Object} {error: boolean}
 */
function Handle(basket, paymentInformation) {
    var picked = paymentInformation && paymentInformation.payComMethod ? String(paymentInformation.payComMethod) : '';
    Transaction.wrap(function () {
        util.toArray(basket.getPaymentInstruments()).forEach(function (pi) {
            if (pi.paymentMethod !== 'GIFT_CERTIFICATE') {
                basket.removePaymentInstrument(pi);
            }
        });
        var pi = basket.createPaymentInstrument(METHOD_ID, basket.totalGrossPrice);
        pi.custom.pay_com_method = picked;
    });
    return { error: false };
}

/**
 * Never authorizes: see the file comment.
 * @returns {Object} {error: true}
 */
function Authorize() {
    return { error: true, errorMessage: 'Pay.com orders are paid and placed by the Pay.com checkout.' };
}

exports.Handle = Handle;
exports.Authorize = Authorize;
