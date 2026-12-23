'use strict';

/**
 * PlaceOrder for Pay.com baskets: SFRA's validation and createOrder, then the session is tied to the
 * order and the browser pays (scripts/pay_com/placement). SFRA's own PlaceOrder still runs for every
 * other payment method; for Pay.com it would authorize and place the order itself, which the
 * Finalizer alone may do.
 */

var server = require('server');

server.extend(module.superModule);

var BasketMgr = require('dw/order/BasketMgr');
var CSRFProtection = require('dw/web/CSRFProtection');
var Resource = require('dw/web/Resource');

/**
 * Whether this request is a Pay.com place order: the basket pays with PAY_COM, or the shopper's
 * Pay.com order waits for payment (createOrder consumed the basket).
 * @returns {boolean} whether it is
 */
function forPayCom() {
    var util = require('*/cartridge/scripts/pay_com/util');
    var basket = BasketMgr.getCurrentBasket();
    if (basket && basket.getProductLineItems().size() > 0) {
        return util.toArray(basket.getPaymentInstruments('PAY_COM')).length > 0;
    }
    return !!require('*/cartridge/scripts/pay_com/sessions').pendingOrder();
}

server.prepend('PlaceOrder', server.middleware.https, function (req, res, next) {
    if (!forPayCom()) {
        return next();
    }
    if (!CSRFProtection.validateRequest()) {
        res.json({ error: true, csrfError: true, errorMessage: Resource.msg('pay_com.error.expired', 'pay_com', 'Your session expired. Please reload the page.') });
    } else {
        res.json(require('*/cartridge/scripts/pay_com/placement').place(req));
    }
    this.emit('route:Complete', req, res);
    return undefined;
});

module.exports = server.exports();
