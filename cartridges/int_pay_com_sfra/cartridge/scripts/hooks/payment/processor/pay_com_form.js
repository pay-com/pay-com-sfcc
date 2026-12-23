'use strict';

/**
 * The PAY_COM billing form: the method, and which Pay.com option the shopper picked (pay_com_method:
 * "card", "applepay", "paypal", "other", …; each option is a tab of its own, all of them the PAY_COM
 * method). Card data only ever goes to Pay.com's frames.
 */

/**
 * Reads the payment method from the billing form.
 * @param {Object} req - SFRA request
 * @param {Object} paymentForm - the billing form
 * @param {Object} viewFormData - view data so far
 * @returns {Object} {error: false, viewData}
 */
function processForm(req, paymentForm, viewFormData) {
    var viewData = viewFormData;
    viewData.paymentMethod = {
        value: paymentForm.paymentMethod.value,
        htmlName: paymentForm.paymentMethod.htmlName
    };
    // The option's tab posts it; the review step's form pays with it.
    viewData.paymentInformation = {
        payComMethod: require('*/cartridge/scripts/pay_com/paymentOptions').pickedType(req && req.form ? req.form.pay_com_method : '')
    };
    return { error: false, viewData: viewData };
}

/**
 * Nothing to save: cards are saved at Pay.com, from the session, after the payment.
 */
function savePaymentInformation() {}

exports.processForm = processForm;
exports.savePaymentInformation = savePaymentInformation;
