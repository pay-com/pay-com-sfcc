'use strict';

/**
 * Why the shop can't take payments for want of a key, for its settings page.
 * With one environment connected and the sandbox-mode preference picking the other, "Connect Pay.com
 * first" would be wrong: the shop is connected. The reason names the environment that has no key, and
 * the two ways out.
 *
 * message() says to connect. Where Connect isn't available (stack.connectAvailable()), the way out is
 * entering a key: messageOn() names the key preference and the sandbox-mode preference as Business
 * Manager labels them (metadata/site_import/meta/system-objecttype-extensions.xml), and where the key is
 * entered.
 */

var stack = require('*/cartridge/scripts/pay_com/stack');

/** Neither environment has a key. */
var NOT_CONNECTED = 'not_connected';

/** Sandbox mode is on, and only the production workspace is connected. */
var NO_SANDBOX_KEY = 'no_sandbox_key';

/** Sandbox mode is off, and only the sandbox is connected. */
var NO_LIVE_KEY = 'no_live_key';

var MESSAGES = {};
MESSAGES[NOT_CONNECTED] = 'Connect Pay.com first.';
MESSAGES[NO_SANDBOX_KEY] = 'Sandbox mode is on, but only your production workspace is connected. Connect again and pick a sandbox, or turn off Sandbox mode.';
MESSAGES[NO_LIVE_KEY] = 'Sandbox mode is off, but only your sandbox is connected. Connect again and pick your production workspace, or turn on Sandbox mode.';

/**
 * The reason, or null when the active environment has a key.
 * @param {string} active - the environment the preferences pick (live or sandbox)
 * @param {boolean} sandboxHasKey - whether the sandbox has a key
 * @param {boolean} liveHasKey - whether live has a key
 * @returns {string|null} reason
 */
function of(active, sandboxHasKey, liveHasKey) {
    var sandbox = active === stack.SANDBOX;
    if (sandbox ? sandboxHasKey : liveHasKey) {
        return null;
    }
    if (sandbox ? !liveHasKey : !sandboxHasKey) {
        return NOT_CONNECTED;
    }
    return sandbox ? NO_SANDBOX_KEY : NO_LIVE_KEY;
}

/**
 * A reason in English.
 * @param {string} reason - one of the constants
 * @returns {string} message
 */
function message(reason) {
    return Object.prototype.hasOwnProperty.call(MESSAGES, reason) ? MESSAGES[reason] : MESSAGES[NOT_CONNECTED];
}

/** Each stack's sandbox-mode preference, as Business Manager labels it. */
var SANDBOX_MODE = {};
SANDBOX_MODE[stack.PRODUCTION] = 'Sandbox mode';

/** The first word of each stack's key preferences in Business Manager: "Production live API key". */
var KEY_STACK = {};
KEY_STACK[stack.PRODUCTION] = 'Production';

/**
 * A key preference, as Business Manager labels it: "Production sandbox API key".
 * @param {string} stackName - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {string} label
 */
function keyLabel(stackName, environment) {
    return (KEY_STACK[stackName] || KEY_STACK[stack.PRODUCTION]) + ' ' + (environment === stack.LIVE ? stack.LIVE : stack.SANDBOX) + ' API key';
}

/**
 * Where the merchant enters an environment's key: its part of Pay.com > Settings and Connect, which
 * checks the key with Pay.com and saves it in the preference.
 * @param {string} environment - live or sandbox
 * @returns {string} place
 */
function entered(environment) {
    return 'under ' + (environment === stack.LIVE ? 'Live' : 'Sandbox') + ' in Pay.com > Settings and Connect';
}

/**
 * What to do without a key where Connect isn't available: enter one.
 * @param {string} reason - one of the constants
 * @param {string} stackName - the stack (stack.js)
 * @param {string} active - the environment the preferences pick (live or sandbox)
 * @returns {string} message
 */
function keyMessage(reason, stackName, active) {
    var sandboxMode = SANDBOX_MODE[stackName] || SANDBOX_MODE[stack.PRODUCTION];
    if (reason === NO_SANDBOX_KEY) {
        return sandboxMode + ' is on, but only the ' + keyLabel(stackName, stack.LIVE) + ' is saved. Enter the '
            + keyLabel(stackName, stack.SANDBOX) + ' ' + entered(stack.SANDBOX) + ', or turn off ' + sandboxMode + '.';
    }
    if (reason === NO_LIVE_KEY) {
        return sandboxMode + ' is off, but only the ' + keyLabel(stackName, stack.SANDBOX) + ' is saved. Enter the '
            + keyLabel(stackName, stack.LIVE) + ' ' + entered(stack.LIVE) + ', or turn on ' + sandboxMode + '.';
    }
    return 'Enter your Pay.com API key first: ' + keyLabel(stackName, active) + ', ' + entered(active) + '.';
}

/**
 * A reason in English for a stack: to connect where Connect is available, otherwise what to enter and
 * where.
 * @param {string} reason - one of the constants
 * @param {string} stackName - the stack (stack.js)
 * @param {string} active - the environment the preferences pick (live or sandbox)
 * @returns {string} message
 */
function messageOn(reason, stackName, active) {
    return stack.connectAvailable(stackName) ? message(reason) : keyMessage(reason, stackName, active);
}

module.exports = {
    NOT_CONNECTED: NOT_CONNECTED,
    NO_SANDBOX_KEY: NO_SANDBOX_KEY,
    NO_LIVE_KEY: NO_LIVE_KEY,
    of: of,
    message: message,
    messageOn: messageOn,
    keyLabel: keyLabel
};
