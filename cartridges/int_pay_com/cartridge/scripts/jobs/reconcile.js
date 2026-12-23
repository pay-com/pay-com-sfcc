'use strict';

/**
 * Job step custom.PayCom.Reconcile: finalizes orders the return page and the webhook both missed.
 */

var Status = require('dw/system/Status');

/**
 * Runs the step.
 * @param {Object} parameters - job step parameters (Limit)
 * @returns {dw.system.Status} OK with the counts
 */
function execute(parameters) {
    var limit = parameters && parameters.Limit ? Number(parameters.Limit) : 1000;
    var counts = require('*/cartridge/scripts/pay_com/reconciler').run(limit);
    return new Status(Status.OK, 'OK', JSON.stringify(counts));
}

exports.execute = execute;
