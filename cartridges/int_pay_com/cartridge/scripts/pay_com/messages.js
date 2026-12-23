'use strict';

/**
 * Texts for shoppers that the storefront and a headless storefront share, in the request's locale
 * (templates/resources/pay_com_core.properties). The English text is the fallback.
 */

var Resource = require('dw/web/Resource');

var TEXTS = {
    'payment.processing': 'Your payment is still being processed. You don\'t need to pay again; we\'ll confirm your order when it clears.',
    'payment.paid': 'This order is already paid.',
    'payment.notreceived': 'We haven\'t received your payment yet. If you just paid, don\'t pay again: we\'ll confirm your order by email. Otherwise, please try again.',
    'payment.incomplete': 'Your payment was not completed. Please try again.',
    'payment.declined': 'Your payment was declined. Please try again or use another payment method.',
    'payment.refunded': 'This order was already closed, so your payment was refunded.',
    'payment.unconfirmed': 'We could not confirm this payment. Please contact us if you were charged.',
    'payment.limit': 'Too many payment attempts. Please wait a few minutes and try again.',
    'payment.remount': 'Please enter your payment details again, then place the order.',
    'payment.savedcard': 'This saved card can no longer be used. Please choose another.',
    'payment.unavailable': 'Pay.com is not available right now. Please try again in a moment.',
    'order.unknown': 'We could not find your order. Please check your account or try again.',
    'order.closed': 'This order can no longer be paid. Please check your basket.',
    'order.failed': 'Your order could not be placed. Please try again.',
    'order.express': 'Express checkout is not available here.',
    'basket.unknown': 'This basket is no longer available.',
    'account.signin': 'Sign in again to continue.',
    'account.signincards': 'Sign in to see your saved cards.',
    'account.signinsave': 'Sign in to save a card.',
    'account.cardunknown': 'This card is no longer saved.'
};

/**
 * A text for the shopper.
 * @param {string} key - key of TEXTS
 * @returns {string} text in the request's locale
 */
function text(key) {
    return Resource.msg('pay_com.' + key, 'pay_com_core', TEXTS[key]);
}

module.exports = {
    TEXTS: TEXTS,
    text: text
};
