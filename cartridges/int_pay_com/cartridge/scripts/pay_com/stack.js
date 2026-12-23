'use strict';

/**
 * Which Pay.com a shop talks to.
 *
 * Each stack has the sign-in service of "Connect with Pay.com", and each environment's API and JS
 * SDK. Live payments go to api.pay.com, sandbox payments to api.sandbox.pay.com.
 *
 * A key is only ever sent to the API of its stack and environment.
 */

var LIVE = 'live';
var SANDBOX = 'sandbox';
var PRODUCTION = 'production';

var STACKS = {
    production: {
        issuer: 'https://login.pay.com',
        // Merchants enter API keys.
        connect: false,
        apis: {
            live: ['https://api.pay.com/v1', 'https://js.pay.com/v1'],
            sandbox: ['https://api.sandbox.pay.com/v1', 'https://js.staging.pay.com/v1']
        }
    },
};

/**
 * The hosts of one stack and environment.
 * @param {string} stack - the stack (stack.js)
 * @param {string} environment - live or sandbox
 * @returns {Array} [api base URL, SDK URL]
 */
function api(stack, environment) {
    if (!STACKS[stack]) {
        throw new Error('Unknown Pay.com stack "' + stack + '".');
    }
    if (!STACKS[stack].apis[environment]) {
        throw new Error('Unknown Pay.com environment "' + environment + '".');
    }
    return STACKS[stack].apis[environment];
}

module.exports = {
    LIVE: LIVE,
    SANDBOX: SANDBOX,
    PRODUCTION: PRODUCTION,
    ENVIRONMENTS: [LIVE, SANDBOX],
    STACKS: Object.keys(STACKS),
    isEnvironment: function (environment) {
        return environment === LIVE || environment === SANDBOX;
    },
    issuer: function (stack) {
        return STACKS[stack].issuer;
    },
    connectAvailable: function (stack) {
        return STACKS[stack].connect;
    },
    apiBaseUrl: function (stack, environment) {
        return api(stack, environment)[0];
    },
    sdkUrl: function (stack, environment) {
        return api(stack, environment)[1];
    }
};
