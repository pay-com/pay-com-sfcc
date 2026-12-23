'use strict';

/**
 * Express checkout's basket work, for every channel (SFRA's express controller, the headless Custom
 * API): the totals and shipping options the wallet sheet shows at an address, and filling the basket
 * from what the approved sheet collected. Each channel passes its own basket calculation (SFRA's
 * calculateTotals, or the site's dw.order.calculate hook).
 */

var Resource = require('dw/web/Resource');
var ShippingMgr = require('dw/order/ShippingMgr');
var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var addresses = require('*/cartridge/scripts/pay_com/addresses');
var money = require('*/cartridge/scripts/pay_com/money');
var orderGateway = require('*/cartridge/scripts/pay_com/orderGateway');
var util = require('*/cartridge/scripts/pay_com/util');

/**
 * A wallet address with the payer's name (ES5: no Object.assign).
 * @param {Object} address - wallet address
 * @param {string} name - payer's name
 * @returns {Object} address with name
 */
function withName(address, name) {
    var out = { name: name };
    Object.keys(address || {}).forEach(function (key) {
        out[key] = address[key];
    });
    if (!out.name) {
        out.name = name;
    }
    return out;
}

/**
 * The shipping methods that can ship the basket's default shipment.
 * @param {dw.order.Basket} basket - basket
 * @returns {Array} methods
 */
function shippingMethods(basket) {
    return util.toArray(ShippingMgr.getShipmentShippingModel(basket.defaultShipment).getApplicableShippingMethods());
}

/**
 * A Money as the wallets' decimal string.
 * @param {dw.value.Money} amount - amount
 * @returns {string} "12.50"
 */
function decimal(amount) {
    return money.decimalOf(amount);
}

/**
 * The totals and shipping options of a basket, as the wallet sheet shows them.
 * @param {dw.order.Basket} basket - basket (calculated)
 * @param {Array} methods - shipping methods
 * @returns {Object} ExpressQuote
 */
function quoteOf(basket, methods) {
    var model = ShippingMgr.getShipmentShippingModel(basket.defaultShipment);
    var chosen = basket.defaultShipment.shippingMethod;
    var lineItems = util.toArray(basket.getProductLineItems()).map(function (line) {
        var qty = line.quantityValue !== undefined ? line.quantityValue : line.quantity.value;
        return { label: line.productName + (qty !== 1 ? ' × ' + qty : ''), amount: decimal(line.adjustedPrice), kind: 'item' };
    });
    var merchandise = money.ofMoney(basket.getMerchandizeTotalPrice());
    var adjusted = money.ofMoney(basket.getAdjustedMerchandizeTotalPrice());
    var currency = basket.currencyCode;
    if (adjusted < merchandise) {
        // Negative amounts are kept, as they are.
        lineItems.push({ label: Resource.msg('label.order.discount', 'common', 'Discount'), amount: money.fromMinorUnits(adjusted - merchandise, currency), kind: 'discount' });
    }
    if (chosen) {
        lineItems.push({ label: chosen.displayName, amount: decimal(basket.getAdjustedShippingTotalPrice()), kind: 'shipping' });
    }
    var tax = money.ofMoney(basket.getTotalTax());
    if (tax > 0) {
        lineItems.push({ label: Resource.msg('label.order.sales.tax', 'common', 'Tax'), amount: money.fromMinorUnits(tax, currency), kind: 'tax' });
    }
    var options = methods.map(function (method) {
        return {
            id: String(method.ID),
            label: String(method.displayName || method.ID),
            amount: decimal(model.getShippingCost(method).getAmount()),
            detail: method.description ? String(method.description) : ''
        };
    });
    if (chosen) {
        // The chosen option first: the sheet selects the first.
        options.sort(function (a, b) {
            return (a.id === chosen.ID ? -1 : 0) - (b.id === chosen.ID ? -1 : 0);
        });
    }
    return {
        total: { amount: decimal(basket.totalGrossPrice), label: Site.getCurrent().getName() },
        lineItems: lineItems,
        shippingOptions: options
    };
}

/**
 * Sets the shipping address the sheet shows (partial: no name or street while it is open) and the
 * shipping option, and re-prices the basket.
 * @param {dw.order.Basket} basket - basket
 * @param {Object|null} address - wallet address
 * @param {string|null} optionId - shipping method id
 * @param {Function} calculate - the channel's basket calculation
 * @returns {Object} ExpressQuote
 */
function quote(basket, address, optionId, calculate) {
    var methods = [];
    Transaction.wrap(function () {
        var shipment = basket.defaultShipment;
        if (address) {
            var target = shipment.shippingAddress || shipment.createShippingAddress();
            target.setCountryCode(String(address.country || '').toUpperCase());
            target.setStateCode(addresses.stateCode(address.state));
            target.setCity(String(address.city || ''));
            target.setPostalCode(String(address.postalCode || ''));
        }
        methods = shippingMethods(basket);
        var wanted = optionId || (shipment.shippingMethod ? shipment.shippingMethod.ID : null);
        var chosen = methods.filter(function (m) {
            return m.ID === wanted;
        })[0] || methods[0] || null;
        shipment.setShippingMethod(chosen);
        calculate(basket);
    });
    return quoteOf(basket, methods);
}

/**
 * quote() for the checkout page: the basket keeps the shopper's own shipping address and method. The
 * sheet's partial address and option only price the quote, then the basket is put back and re-priced,
 * so a sheet the shopper cancels never changes what the checkout form holds. Approving the sheet fills
 * the basket from it (applyPayer).
 * @param {dw.order.Basket} basket - basket
 * @param {Object|null} address - wallet address
 * @param {string|null} optionId - shipping method id
 * @param {Function} calculate - the channel's basket calculation
 * @returns {Object} ExpressQuote
 */
function quoteKeeping(basket, address, optionId, calculate) {
    var shipment = basket.defaultShipment;
    var before = shipment.shippingAddress;
    var kept = before ? {
        countryCode: before.countryCode ? String(before.countryCode.value || before.countryCode) : '',
        stateCode: before.stateCode || '',
        city: before.city || '',
        postalCode: before.postalCode || ''
    } : null;
    var method = shipment.shippingMethod;
    var quoted = quote(basket, address, optionId, calculate);
    Transaction.wrap(function () {
        if (kept && address) {
            before.setCountryCode(kept.countryCode);
            before.setStateCode(kept.stateCode);
            before.setCity(kept.city);
            before.setPostalCode(kept.postalCode);
        }
        if (method) {
            shipment.setShippingMethod(method);
        }
        calculate(basket);
    });
    return quoted;
}

/**
 * Fills the basket from the approved sheet: addresses with the payer's name and phone, email, the
 * chosen shipping option, and one PAY_COM instrument for the new total.
 * @param {dw.order.Basket} basket - basket
 * @param {Object} payer - name, email, phone, billingAddress, shippingAddress, shippingOption
 * @param {Function} calculate - the channel's basket calculation
 * @param {Function} [settlePayment] - sets the instruments' amounts (SFRA's calculatePaymentTransaction)
 */
function applyPayer(basket, payer, calculate, settlePayment) {
    var ship = payer.shippingAddress || null;
    var bill = payer.billingAddress || ship;
    Transaction.wrap(function () {
        var shipment = basket.defaultShipment;
        var target = shipment.shippingAddress || shipment.createShippingAddress();
        addresses.apply(target, withName(ship, payer.name), payer.phone);
        var billing = basket.billingAddress || basket.createBillingAddress();
        addresses.apply(billing, withName(bill, payer.name), payer.phone);
        basket.setCustomerEmail(String(payer.email));
        var wanted = payer.shippingOption ? payer.shippingOption.id : null;
        var chosen = shippingMethods(basket).filter(function (m) {
            return m.ID === wanted;
        })[0];
        if (chosen) {
            shipment.setShippingMethod(chosen);
        }
        util.toArray(basket.getPaymentInstruments()).forEach(function (pi) {
            basket.removePaymentInstrument(pi);
        });
        calculate(basket);
        basket.createPaymentInstrument(orderGateway.METHOD_ID, basket.totalGrossPrice);
        if (settlePayment) {
            settlePayment(basket);
        }
    });
}

module.exports = {
    shippingMethods: shippingMethods,
    quoteOf: quoteOf,
    quote: quote,
    quoteKeeping: quoteKeeping,
    applyPayer: applyPayer
};
