'use strict';

/**
 * SFRA's payment model, with the Pay.com option each PAY_COM instrument was picked with
 * (payComMethod, payComMethodName), so the payment summary, the confirmation and the order history say
 * "PayPal" or "Apple Pay" rather than "Pay.com". Every option is the one PAY_COM payment method.
 */

var base = module.superModule;

/**
 * @constructor
 * @param {dw.order.LineItemCtnr} lineItemContainer - basket or order
 * @param {dw.customer.Customer} currentCustomer - customer
 * @param {string} countryCode - country
 */
function Payment(lineItemContainer, currentCustomer, countryCode) {
    base.call(this, lineItemContainer, currentCustomer, countryCode);
    require('*/cartridge/scripts/pay_com/summary').describe(this.selectedPaymentInstruments, lineItemContainer);
}

module.exports = Payment;
