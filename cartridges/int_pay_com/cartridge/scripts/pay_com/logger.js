'use strict';

/**
 * The cartridge's log (custom log "pay_com"), always through redact: no card data, secrets, tokens,
 * keys, emails or IP addresses reach it.
 */

var Logger = require('dw/system/Logger');
var redact = require('*/cartridge/scripts/pay_com/redact');

var log = Logger.getLogger('pay_com', 'pay_com');

/**
 * One log line: the message, then the context as JSON. Passed as an argument, never as the pattern,
 * so braces in it are never read as MessageFormat placeholders.
 * @param {string} message - what happened
 * @param {Object} [context] - ids and states
 * @returns {string} line
 */
function line(message, context) {
    return redact.text(message) + (context ? ' ' + JSON.stringify(redact.context(context)) : '');
}

module.exports = {
    info: function (message, context) {
        log.info('{0}', line(message, context));
    },
    warning: function (message, context) {
        log.warn('{0}', line(message, context));
    },
    error: function (message, context) {
        log.error('{0}', line(message, context));
    },
    line: line
};
