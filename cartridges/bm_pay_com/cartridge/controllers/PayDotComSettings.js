'use strict';

/**
 * Business Manager: Pay.com > Settings and Connect. Connect with Pay.com (both environments), keys by
 * hand as a fallback (checked with Pay.com first), webhook secrets, disconnect, the account's payment
 * methods (the checkout's options; Refresh reads them again), and the Apple Pay domain. Without a key for
 * the active environment the page says which environment has none (NoKeyReason). Keys and secrets are
 * write-only: the page shows their last four characters. Everything else is a site preference
 * (Merchant Tools > Site Preferences > Custom Preferences > Pay.com).
 */

var ISML = require('dw/template/ISML');
var Site = require('dw/system/Site');
var System = require('dw/system/System');
var URLAction = require('dw/web/URLAction');
var URLUtils = require('dw/web/URLUtils');
var bm = require('*/cartridge/scripts/pay_com/bm');

/**
 * The storefront's host.
 * @returns {string} host
 */
function storefrontHost() {
    return String(Site.getCurrent().getHttpsHostName() || System.getInstanceHostname());
}

/**
 * A storefront URL from Business Manager.
 * @param {string} action - controller-route
 * @returns {string} absolute URL
 */
function storefront(action) {
    return URLUtils.https(new URLAction(action, Site.getCurrent().getID())).toString();
}

/**
 * What the page shows about each environment of the active stack.
 * @returns {Array} environments
 */
function environments() {
    var config = require('*/cartridge/scripts/pay_com/config');
    var credentials = require('*/cartridge/scripts/pay_com/credentials');
    var paymentOptions = require('*/cartridge/scripts/pay_com/paymentOptions');
    var stackName = config.stack();
    var noKey = paymentOptions.noKeyMessage();
    return ['live', 'sandbox'].map(function (environment) {
        var connection = credentials.connection(stackName, environment);
        var state = credentials.state(stackName, environment);
        return {
            name: environment,
            active: config.environment() === environment,
            keyHint: credentials.hint(stackName, environment, credentials.API_KEY),
            source: credentials.keySource(stackName, environment),
            keySite: credentials.keySite(stackName, environment),
            keyHere: credentials.keyConnectedHere(stackName, environment),
            merchant: connection && connection.merchant ? connection.merchant.name : '',
            endpoint: credentials.webhookEndpoint(stackName, environment),
            endpointHere: credentials.webhookEndpointHere(stackName, environment),
            secretHint: credentials.hint(stackName, environment, credentials.WEBHOOK_SECRET),
            previousUntil: state.previous_until ? new Date(Number(state.previous_until)).toISOString() : '',
            // The active environment without a key: which one, and the ways out.
            noKey: config.environment() === environment ? noKey || '' : '',
            methods: paymentOptions.view(environment)
        };
    });
}

/**
 * Renders the page.
 * @param {Array} [notes] - what happened
 * @param {boolean} [failed] - whether it went wrong
 */
function show(notes, failed) {
    var config = require('*/cartridge/scripts/pay_com/config');
    var stack = require('*/cartridge/scripts/pay_com/stack');
    ISML.renderTemplate('pay_com/settings', {
        stack: config.stack(),
        environment: config.environment(),
        enabled: config.enabled(),
        connectAvailable: stack.connectAvailable(config.stack()),
        environments: environments(),
        noKey: require('*/cartridge/scripts/pay_com/paymentOptions').noKeyMessage() || '',
        thisSite: require('*/cartridge/scripts/pay_com/credentials').thisSite(),
        storefrontHost: storefrontHost(),
        webhookUrl: storefront('PayDotCom-Webhook'),
        appleFileUrl: 'https://' + storefrontHost() + require('*/cartridge/scripts/pay_com/applePay').PATH,
        notes: notes || [],
        failed: !!failed,
        csrf: bm.csrf(),
        urls: {
            connect: URLUtils.url('PayDotComSettings-Connect').toString(),
            disconnect: URLUtils.url('PayDotComSettings-Disconnect').toString(),
            saveKey: URLUtils.url('PayDotComSettings-SaveKey').toString(),
            registerApplePay: URLUtils.url('PayDotComSettings-RegisterApplePay').toString(),
            refreshMethods: URLUtils.url('PayDotComSettings-RefreshPaymentMethods').toString()
        }
    });
}

/**
 * Runs a step and shows its notes, or its error.
 * @param {Function} fn - returns notes
 */
function run(fn) {
    if (!bm.validPost()) {
        show(['The form expired. Reload the page and try again.'], true);
        return;
    }
    try {
        show(fn(), false);
    } catch (e) {
        var errors = require('*/cartridge/scripts/pay_com/errors');
        if (!(e instanceof errors.ConnectError)) {
            require('*/cartridge/scripts/pay_com/logger').error('Pay.com settings action failed', { error: e });
        }
        show([e instanceof errors.ConnectError ? e.message : 'That did not work. See the pay_com log.'], true);
    }
}

/**
 * The environments a form asked for.
 * @returns {Array} live and/or sandbox
 */
function askedEnvironments() {
    return ['live', 'sandbox'].filter(function (environment) {
        return bm.param('env_' + environment) === 'on' || bm.param('environment') === environment;
    });
}

/**
 * The page.
 */
function Start() {
    show();
}

/**
 * Connect with Pay.com: sends the browser to Pay.com's sign-in.
 */
function Connect() {
    if (!bm.validPost()) {
        show(['The form expired. Reload the page and try again.'], true);
        return;
    }
    try {
        var url = require('*/cartridge/scripts/pay_com/connectService').start(askedEnvironments(), session.userName, {
            siteUrl: 'https://' + storefrontHost() + '/',
            redirectUri: storefront('PayDotCom-ConnectReturn'),
            bmReturnUrl: URLUtils.https('PayDotComSettings-ConnectReturn').toString()
        });
        response.redirect(url);
    } catch (e) {
        var errors = require('*/cartridge/scripts/pay_com/errors');
        show([e instanceof errors.ConnectError || /Connect live|return address/.test(String(e.message)) ? e.message : 'Pay.com could not be reached. Try again.'], true);
    }
}

/**
 * Back from Pay.com (through the storefront): keys arrive server to server here.
 */
function ConnectReturn() {
    var errors = require('*/cartridge/scripts/pay_com/errors');
    try {
        var notes = require('*/cartridge/scripts/pay_com/connectService').complete({
            code: bm.param('code'),
            state: bm.param('state'),
            iss: bm.param('iss'),
            error: bm.param('error')
        }, session.userName, { webhookUrl: storefront('PayDotCom-Webhook'), host: storefrontHost() });
        show(notes, false);
    } catch (e) {
        if (!(e instanceof errors.ConnectError)) {
            require('*/cartridge/scripts/pay_com/logger').error('Pay.com connect failed', { error: e });
        }
        show([e instanceof errors.ConnectError ? e.message : 'Pay.com could not connect the shop. Please try again.'], true);
    }
}

/**
 * Disconnect an environment.
 */
function Disconnect() {
    run(function () {
        return require('*/cartridge/scripts/pay_com/connectService').disconnect(bm.param('environment') === 'live' ? 'live' : 'sandbox');
    });
}

/**
 * Save a key and/or a webhook secret entered by hand.
 */
function SaveKey() {
    run(function () {
        var service = require('*/cartridge/scripts/pay_com/connectService');
        var environment = bm.param('environment') === 'live' ? 'live' : 'sandbox';
        var notes = [];
        if (bm.param('apiKey')) {
            notes = notes.concat(service.saveManualKey(environment, bm.param('apiKey')));
        }
        if (bm.param('webhookSecret')) {
            notes = notes.concat(service.saveWebhookSecret(environment, bm.param('webhookSecret')));
        }
        return notes.length ? notes : ['Nothing to save.'];
    });
}

/**
 * Register the storefront's domain for Apple Pay in the active environment.
 */
function RegisterApplePay() {
    run(function () {
        var result = require('*/cartridge/scripts/pay_com/applePay').register(bm.param('domain') || storefrontHost());
        if (!result.ok) {
            var errors = require('*/cartridge/scripts/pay_com/errors');
            throw new errors.ConnectError('apple_pay', result.message, 0);
        }
        return [result.message];
    });
}

/**
 * Read an environment's payment methods from Pay.com again.
 */
function RefreshPaymentMethods() {
    run(function () {
        var config = require('*/cartridge/scripts/pay_com/config');
        var credentials = require('*/cartridge/scripts/pay_com/credentials');
        var paymentOptions = require('*/cartridge/scripts/pay_com/paymentOptions');
        var errors = require('*/cartridge/scripts/pay_com/errors');
        var environment = bm.param('environment') === 'live' ? 'live' : 'sandbox';
        if (!credentials.apiKey(config.stack(), environment)) {
            var noKeyReason = require('*/cartridge/scripts/pay_com/noKeyReason');
            var noKey = config.environment() === environment ? paymentOptions.noKeyMessage() : null;
            // The other environment: connect, or (where Connect isn't available) enter its key.
            throw new errors.ConnectError('no_key', noKey || 'There is no ' + environment + ' key. '
                + noKeyReason.messageOn(noKeyReason.NOT_CONNECTED, config.stack(), environment), 0);
        }
        if (!paymentOptions.refresh(config.stack(), environment)) {
            var why = paymentOptions.methods().lastErrorMessage(environment);
            throw new errors.ConnectError('methods_unread', 'Your ' + environment + ' payment methods could not be read' + (why ? ': ' + why : '.') + ' The last list is kept.', 0);
        }
        return ['Read your ' + environment + ' payment methods.'];
    });
}

exports.Start = Start;
exports.Start.public = true;
exports.Connect = Connect;
exports.Connect.public = true;
exports.ConnectReturn = ConnectReturn;
exports.ConnectReturn.public = true;
exports.Disconnect = Disconnect;
exports.Disconnect.public = true;
exports.SaveKey = SaveKey;
exports.SaveKey.public = true;
exports.RegisterApplePay = RegisterApplePay;
exports.RegisterApplePay.public = true;
exports.RefreshPaymentMethods = RefreshPaymentMethods;
exports.RefreshPaymentMethods.public = true;
