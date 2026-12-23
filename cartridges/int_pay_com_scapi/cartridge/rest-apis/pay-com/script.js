'use strict';

/**
 * The pay-com Custom API (SCAPI, ShopperToken): one function per operationId in schema.yaml. Each reads
 * its path parameters and JSON body, runs scripts/pay_com/headless (scoped to the SLAS token's customer)
 * and renders the answer; problems are RFC 9457 errors. Error details never carry keys, tokens, card
 * data or Pay.com's raw error text.
 */

var RESTResponseMgr = require('dw/system/RESTResponseMgr');
var headless = require('*/cartridge/scripts/pay_com/headless');
var logger = require('*/cartridge/scripts/pay_com/logger');
var messages = require('*/cartridge/scripts/pay_com/messages');

/**
 * A path parameter of this request.
 * @param {string} name - name in schema.yaml
 * @returns {string} value
 */
function pathParam(name) {
    var params = request.getSCAPIPathParameters();
    var value = params ? params.get(name) : null;
    return value ? String(value) : '';
}

/**
 * The JSON body, or an empty object.
 * @returns {Object} body
 */
function body() {
    var raw = request.httpParameterMap.requestBodyAsString;
    if (!raw) {
        return {};
    }
    try {
        var parsed = JSON.parse(String(raw));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
        return {};
    }
}

/**
 * Runs a handler and renders its answer.
 * @param {Function} handler - returns the response body
 * @param {number} [status] - success status
 */
function respond(handler, status) {
    var answer;
    try {
        answer = handler();
    } catch (e) {
        if (e instanceof headless.HeadlessError) {
            RESTResponseMgr.createError(e.status, e.type, e.message, null).render();
            return;
        }
        logger.error('Pay.com Custom API failed', { error: e });
        RESTResponseMgr.createError(503, 'pay-com-unavailable', messages.text('payment.unavailable'), null).render();
        return;
    }
    RESTResponseMgr.createSuccess(answer, status || 200).render();
}

exports.createBasketSession = function () {
    respond(function () {
        return headless.basketSession(pathParam('basketId'), body());
    });
};
exports.createBasketSession.public = true;

exports.quoteExpress = function () {
    respond(function () {
        return headless.expressQuote(pathParam('basketId'), body());
    });
};
exports.quoteExpress.public = true;

exports.applyExpressPayer = function () {
    respond(function () {
        return headless.expressPayer(pathParam('basketId'), body());
    });
};
exports.applyExpressPayer.public = true;

exports.attachOrderSession = function () {
    respond(function () {
        return headless.attachOrder(pathParam('orderNo'), body());
    });
};
exports.attachOrderSession.public = true;

exports.finalizeReturn = function () {
    respond(function () {
        return headless.finishReturn(body());
    });
};
exports.finalizeReturn.public = true;

exports.listSavedCards = function () {
    respond(function () {
        return headless.savedCards();
    });
};
exports.listSavedCards.public = true;

exports.syncSavedCards = function () {
    respond(function () {
        return headless.syncSavedCards();
    });
};
exports.syncSavedCards.public = true;

exports.deleteSavedCard = function () {
    respond(function () {
        return headless.deleteSavedCard(pathParam('cardId'));
    });
};
exports.deleteSavedCard.public = true;

exports.startCardSetup = function () {
    respond(function () {
        return headless.startCardSetup();
    });
};
exports.startCardSetup.public = true;

exports.finishCardSetup = function () {
    respond(function () {
        return headless.finishCardSetup(body());
    });
};
exports.finishCardSetup.public = true;
