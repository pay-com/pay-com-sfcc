'use strict';

/**
 * HTTP to Pay.com through one generic service ("pay_com.http" in services.xml,
 * no credential): the URL, method and headers are set on each call, so a key only ever goes to the
 * host the caller chose from the Stack. No request follows a redirect,
 * and a 3xx is a failed call. The communication log gets the method, path and status, never a header
 * or a body, and whatever else the platform logs goes through redact.
 */

var HTTPClient = require('dw/net/HTTPClient');
var LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');
var errors = require('*/cartridge/scripts/pay_com/errors');
var redact = require('*/cartridge/scripts/pay_com/redact');

var SERVICE_ID = 'pay_com.http';

/**
 * The URL without its query string, for logs.
 * @param {string} url - URL
 * @returns {string} scheme, host and path
 */
function withoutQuery(url) {
    return String(url).split('?')[0].split('#')[0];
}

/**
 * Sends one request.
 * @param {string} method - GET, POST, PATCH, DELETE
 * @param {string} url - absolute https URL
 * @param {Object} headers - header name to value
 * @param {string|null} body - request body
 * @returns {{status: number, body: string}} the response, whatever its status but a redirect's
 * @throws {TransportError} when nothing answered, or a redirect did
 */
function send(method, url, headers, body) {
    var service = LocalServiceRegistry.createService(SERVICE_ID, {
        // Where an HTTP service is given its client. A new one follows redirects, taking the key along, and
        // waits up to 2 minutes, so it gets both settings here.
        initServiceClient: function (svc) {
            var client = new HTTPClient();
            client.setAllowRedirect(false);
            client.setTimeout(svc.getConfiguration().getProfile().getTimeoutMillis());
            return client;
        },
        createRequest: function (svc) {
            svc.setRequestMethod(method);
            svc.setURL(url);
            // The default, BASIC, authenticates from the service's credential and may replace the caller's Authorization.
            svc.setAuthentication('NONE');
            Object.keys(headers).forEach(function (name) {
                svc.addHeader(name, headers[name]);
            });
            return body;
        },
        parseResponse: function (svc, client) {
            return { status: client.statusCode, body: client.text || '' };
        },
        getRequestLogMessage: function () {
            return method + ' ' + withoutQuery(url);
        },
        getResponseLogMessage: function (client) {
            return 'HTTP ' + client.statusCode;
        },
        filterLogMessage: function (message) {
            return redact.text(message);
        }
    });

    var result = service.call({});
    var response;
    if (result.ok) {
        response = result.object;
    } else if (typeof result.error === 'number' && result.error >= 100) {
        // An HTTP service puts the status code of a non-2xx answer in error, and its body in errorMessage.
        response = { status: result.error, body: result.errorMessage || '' };
    } else {
        throw new errors.TransportError(result.status === 'SERVICE_UNAVAILABLE' ? 'Pay.com is not reachable right now.' : 'Could not reach Pay.com.');
    }
    // Not an ApiError: nothing says whether the call was refused or done. The error never carries the Location.
    if (response.status >= 300 && response.status < 400) {
        throw new errors.TransportError('Pay.com answered with a redirect, which is never followed.');
    }
    return response;
}

module.exports = {
    SERVICE_ID: SERVICE_ID,
    send: send
};
