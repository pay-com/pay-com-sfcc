'use strict';

/**
 * Job step custom.PayCom.ProcessWebhooks: processes the stored webhook events that are due.
 */

var Status = require('dw/system/Status');

/**
 * Runs the step.
 * @param {Object} parameters - job step parameters (Limit)
 * @returns {dw.system.Status} OK with the counts
 */
function execute(parameters) {
    var limit = parameters && parameters.Limit ? Number(parameters.Limit) : 200;
    var counts = require('*/cartridge/scripts/pay_com/webhooks').process(limit);
    return new Status(Status.OK, 'OK', JSON.stringify(counts));
}

exports.execute = execute;
