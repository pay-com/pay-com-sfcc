'use strict';

/**
 * Job step custom.PayCom.CaptureShipped: captures authorized orders whose shipping status became
 * SHIPPED (B2C Commerce has no hook on shipping status changes: an OMS or an import sets them).
 */

var Status = require('dw/system/Status');

/**
 * Runs the step.
 * @param {Object} parameters - job step parameters (Limit)
 * @returns {dw.system.Status} OK with the counts
 */
function execute(parameters) {
    var limit = parameters && parameters.Limit ? Number(parameters.Limit) : 200;
    var counts = require('*/cartridge/scripts/pay_com/adminActions').captureShipped(limit);
    return new Status(Status.OK, 'OK', JSON.stringify(counts));
}

exports.execute = execute;
