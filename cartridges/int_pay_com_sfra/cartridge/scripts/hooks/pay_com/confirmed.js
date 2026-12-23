'use strict';

/**
 * The order is confirmed (paid or authorized), from the return page, the webhook job or the
 * reconciler: SFRA's order confirmation email, once.
 */

/**
 * Sends the confirmation email.
 * @param {dw.order.Order} order - order
 */
function confirmed(order) {
    var COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
    var ordered = order.customerLocaleID || 'default';
    // The email's texts come in the request's locale, and a job's or a webhook's isn't the shopper's.
    var current = request.locale;
    request.setLocale(ordered);
    try {
        COHelpers.sendConfirmationEmail(order, ordered);
    } finally {
        request.setLocale(current || 'default');
    }
}

exports.confirmed = confirmed;
