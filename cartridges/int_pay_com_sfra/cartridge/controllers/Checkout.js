'use strict';

/**
 * The checkout: an unpaid Pay.com order the shopper left (they came back to the checkout) gives its
 * basket back first, so they can pay again. The page gets the storefront script's configuration and the
 * payment step's Pay.com options.
 */

var server = require('server');

server.extend(module.superModule);

server.prepend('Begin', function (req, res, next) {
    require('*/cartridge/scripts/pay_com/restore').restore();
    next();
});

server.append('Begin', function (req, res, next) {
    require('*/cartridge/scripts/pay_com/restore').message(res);
    var config = require('*/cartridge/scripts/pay_com/config');
    if (config.isConfigured()) {
        var savedCards = require('*/cartridge/scripts/pay_com/savedCards');
        var pageConfig = require('*/cartridge/scripts/pay_com/pageConfig');
        res.setViewData({
            pay_com: {
                configJson: pageConfig.checkout(req, savedCards.list(req.currentCustomer.raw)),
                // A payment-step tab per option (each payment method its own option), or none: one tab.
                options: config.methodsLayout() === 'separate' ? pageConfig.options() : []
            }
        });
    }
    next();
});

module.exports = server.exports();
