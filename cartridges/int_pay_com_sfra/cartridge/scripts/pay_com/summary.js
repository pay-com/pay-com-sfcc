'use strict';

/**
 * The Pay.com option a PAY_COM payment instrument was picked with, for the payment summary.
 */

var Resource = require('dw/web/Resource');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * The shopper's name for an option, or '' for none (the summary then says "Pay.com").
 * @param {string} type - card, applepay, paypal, other, … or ''
 * @returns {string} name
 */
function nameOf(type) {
    if (!type || type === 'other') {
        return '';
    }
    if (type === 'card') {
        return Resource.msg('pay_com.option.card', 'pay_com', null);
    }
    return require('*/cartridge/scripts/pay_com/paymentOptions').name(type);
}

/**
 * Adds payComMethod and payComMethodName to the PAY_COM entries of SFRA's selectedPaymentInstruments,
 * which follow the container's payment instruments in order.
 * @param {Array|null} selected - the payment model's selectedPaymentInstruments
 * @param {dw.order.LineItemCtnr} ctnr - basket or order
 */
function describe(selected, ctnr) {
    if (!selected || !ctnr) {
        return;
    }
    var instruments = util.toArray(ctnr.getPaymentInstruments());
    util.toArray(selected).forEach(function (entry, index) {
        var pi = instruments[index];
        if (entry && entry.paymentMethod === 'PAY_COM' && pi && pi.paymentMethod === 'PAY_COM') {
            var type = pi.custom.pay_com_method ? String(pi.custom.pay_com_method) : '';
            entry.payComMethod = type;
            entry.payComMethodName = nameOf(type);
        }
    });
}

module.exports = {
    describe: describe,
    nameOf: nameOf
};
