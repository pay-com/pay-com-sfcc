'use strict';

/**
 * Builds the objects the controllers and jobs use, for the active stack and environment, or for the
 * one an order was paid in (an order keeps its environment, so switching modes never sends its
 * capture or refund to the other one).
 */

var Client = require('*/cartridge/scripts/pay_com/client');
var Finalizer = require('*/cartridge/scripts/pay_com/finalizer');
var config = require('*/cartridge/scripts/pay_com/config');
var credentials = require('*/cartridge/scripts/pay_com/credentials');
var lock = require('*/cartridge/scripts/pay_com/lock');
var logger = require('*/cartridge/scripts/pay_com/logger');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var stack = require('*/cartridge/scripts/pay_com/stack');

/**
 * The client of a stack and environment.
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {Object} client
 */
function clientIn(stackName, environment) {
    var client = new Client(credentials.apiKey(stackName, environment), stack.apiBaseUrl(stackName, environment), config.USER_AGENT);
    client.where = stackName + '/' + environment;
    return client;
}

/**
 * A recorded stack and environment, or the active ones.
 * @param {string} recorded - "production/sandbox"
 * @returns {{stack: string, environment: string}} where
 */
function parsed(recorded) {
    var parts = recorded ? String(recorded).split('/') : [];
    if (parts.length === 2 && stack.STACKS.indexOf(parts[0]) !== -1 && stack.isEnvironment(parts[1])) {
        return { stack: parts[0], environment: parts[1] };
    }
    return { stack: config.stack(), environment: config.environment() };
}

/**
 * The stack and environment an order was paid in, or the active ones.
 * @param {dw.order.Order} order - order
 * @returns {{stack: string, environment: string}} where
 */
function whereOf(order) {
    return parsed(order ? order.custom.pay_com_environment : null);
}

/**
 * The client of where a session or card was made: its key is the only one that knows it.
 * @param {string} recorded - "production/sandbox"
 * @returns {Object|null} client, or null when the shop has no key for it any more
 */
function clientAt(recorded) {
    var where = parsed(recorded);
    return credentials.apiKey(where.stack, where.environment) ? clientIn(where.stack, where.environment) : null;
}

/**
 * The client for an order's environment.
 * @param {dw.order.Order} order - order
 * @returns {Object} client
 */
function clientFor(order) {
    var where = whereOf(order);
    return clientIn(where.stack, where.environment);
}

module.exports = {
    client: function () {
        return clientIn(config.stack(), config.environment());
    },
    clientIn: clientIn,
    clientAt: clientAt,
    clientFor: clientFor,
    whereOf: whereOf,

    // The Finalizer for an order, with the client of the order's environment.
    finalizer: function (order) {
        return new Finalizer(order ? clientFor(order) : clientIn(config.stack(), config.environment()), orderGateway, lock, logger);
    },

    // finalize() for an order object. A webhook names its session and where that is: the order may have
    // moved on to another one since, even from live to sandbox. Never the other way: test money doesn't
    // pay an order.
    finalize: function (order, trigger, sessionId, recorded) {
        var elsewhere = sessionId && sessionId !== order.custom.pay_com_session_id && recorded === stack.PRODUCTION + '/' + stack.LIVE;
        var earlier = elsewhere ? clientAt(recorded) : null;
        return new Finalizer(earlier || clientFor(order), orderGateway, lock, logger).finalize(orderGateway.snapshot(order), trigger, sessionId);
    }
};
