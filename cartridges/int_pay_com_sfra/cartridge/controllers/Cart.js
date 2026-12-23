'use strict';

/**
 * The cart: an unpaid Pay.com order the shopper left gives its basket back first.
 */

var server = require('server');

server.extend(module.superModule);

server.prepend('Show', function (req, res, next) {
    require('*/cartridge/scripts/pay_com/restore').restore();
    next();
});

server.append('Show', function (req, res, next) {
    require('*/cartridge/scripts/pay_com/restore').message(res);
    next();
});

module.exports = server.exports();
