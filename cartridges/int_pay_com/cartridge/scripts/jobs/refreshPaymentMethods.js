'use strict';

/**
 * Job step custom.PayCom.RefreshPaymentMethods (daily): reads the Pay.com account's payment methods for
 * each environment of the active stack that has a key. A failed read keeps the list it had.
 */

var Status = require('dw/system/Status');

/**
 * Runs the step.
 * @returns {dw.system.Status} OK with the counts
 */
function execute() {
    var counts = require('*/cartridge/scripts/pay_com/paymentOptions').refreshAll();
    return new Status(Status.OK, 'OK', JSON.stringify(counts));
}

exports.execute = execute;
