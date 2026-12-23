'use strict';

/**
 * My Account > Payment methods with Pay.com's saved cards: synced with Pay.com when the list opens,
 * shown like SFRA's own cards (brand, last four, expiry), deleted at Pay.com and in the wallet, and
 * added on a Pay.com setup session (PayDotCom-AddCard) when Pay.com takes the shop's cards.
 */

var server = require('server');

server.extend(module.superModule);

var PaymentMgr = require('dw/order/PaymentMgr');
var Resource = require('dw/web/Resource');
var URLUtils = require('dw/web/URLUtils');

/**
 * Whether "Add a payment method" saves the card with Pay.com: Pay.com is on, saved cards are on, and
 * SFRA's own credit card method is not.
 * @returns {boolean} whether it does
 */
function addsCardsWithPayCom() {
    var config = require('*/cartridge/scripts/pay_com/config');
    var card = PaymentMgr.getPaymentMethod('CREDIT_CARD');
    return config.isConfigured() && config.savedCards() && !(card && card.isActive());
}

server.append('List', function (req, res, next) {
    var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
    var shopper = req.currentCustomer.raw;
    if (!savedCards.eligible(shopper)) {
        return next();
    }
    savedCards.sync(shopper);
    var ours = savedCards.list(shopper);
    var all = shopper.profile.wallet.getPaymentInstruments('PAY_COM');
    var ourIds = require('*/cartridge/scripts/pay_com/util').toArray(all).map(function (pi) {
        return pi.UUID;
    });
    var others = (res.getViewData().paymentInstruments || []).filter(function (pi) {
        return ourIds.indexOf(pi.UUID) === -1;
    });
    res.setViewData({
        paymentInstruments: others.concat(ours.map(function (card) {
            return {
                creditCardHolder: '',
                maskedCreditCardNumber: '•••• ' + card.last4,
                creditCardType: card.brand,
                creditCardExpirationMonth: card.expMonth,
                creditCardExpirationYear: card.expYear,
                UUID: card.uuid,
                cardTypeImage: { src: URLUtils.staticURL('/images/' + String(card.brand).toLowerCase() + '-dark.svg').toString(), alt: card.brand }
            };
        })),
        pay_com_add_card_url: addsCardsWithPayCom() ? URLUtils.https('PayDotCom-AddCard').toString() : null
    });
    require('*/cartridge/scripts/pay_com/restore').message(res);
    return next();
});

server.prepend('DeletePayment', function (req, res, next) {
    var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
    var shopper = req.currentCustomer.raw;
    var uuid = String(req.querystring.UUID || '');
    if (!savedCards.find(shopper, uuid)) {
        return next();
    }
    if (!savedCards.remove(shopper, uuid)) {
        res.setStatusCode(502);
        res.json({ error: true, errorMessage: Resource.msg('pay_com.error.unavailable', 'pay_com', null) });
    } else {
        var left = shopper.profile.wallet.getPaymentInstruments().size();
        res.json(left === 0 ? { UUID: uuid, message: Resource.msg('msg.no.saved.payments', 'payment', null) } : { UUID: uuid });
    }
    this.emit('route:Complete', req, res);
    return undefined;
});

server.prepend('AddPayment', function (req, res, next) {
    if (!addsCardsWithPayCom()) {
        return next();
    }
    res.redirect(URLUtils.https('PayDotCom-AddCard'));
    this.emit('route:Complete', req, res);
    return undefined;
});

module.exports = server.exports();
