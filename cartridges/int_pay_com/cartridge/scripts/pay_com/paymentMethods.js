'use strict';

/**
 * The Pay.com SDK's payment method types, as a shop's checkout lists them: the card, the wallets (paid with their own button), each other method as
 * an option of its own, and "other" for what a session offers beyond those.
 */

var CARD = 'card';
var APPLE_PAY = 'applepay';
var GOOGLE_PAY = 'googlepay';

/** Paid with their own button, never with the shop's Place order. */
var WALLETS = [APPLE_PAY, GOOGLE_PAY];

/** The option for the session's methods that have no option of their own. */
var OTHER = 'other';

/**
 * Each method's name, for an option's default title. Brand names stay as the brand writes them; the
 * storefront translates the generic ones itself.
 */
var NAMES = {
    card: 'Card',
    applepay: 'Apple Pay',
    googlepay: 'Google Pay',
    paypal: 'PayPal',
    paypal_bnpl: 'PayPal Pay Later',
    venmo: 'Venmo',
    amazon_pay: 'Amazon Pay',
    cashapp: 'Cash App Pay',
    revolut: 'Revolut Pay',
    alipay: 'Alipay',
    klarna: 'Klarna',
    afterpay: 'Afterpay',
    clearpay: 'Clearpay',
    zip: 'Zip',
    skrill: 'Skrill',
    neteller: 'Neteller',
    paysafecard: 'paysafecard',
    crypto: 'Crypto',
    vyne: 'Vyne',
    aircash: 'Aircash',
    abon: 'Abon',
    blik: 'BLIK',
    bancontact: 'Bancontact',
    interac: 'Interac',
    jeton: 'Jeton',
    fonix: 'Fonix',
    trustly: 'Trustly',
    mobile: 'Pay by mobile',
    bank_account: 'Bank account',
    us_bank_account: 'US bank account',
    au_bank_account: 'Australian bank account',
    pay_by_bank: 'Pay by bank',
    giropay: 'giropay',
    okto_cash: 'OKTO Cash',
    okto_wallet: 'OKTO Wallet',
    eps: 'EPS',
    neosurf: 'Neosurf',
    paynearme: 'PayNearMe',
    aeropay: 'Aeropay',
    mybank: 'MyBank',
    bancomatpay: 'Bancomat Pay',
    satispay: 'Satispay',
    kakao_pay: 'Kakao Pay',
    naver_pay: 'Naver Pay',
    volt: 'Volt',
    upi: 'UPI',
    bizum: 'Bizum',
    pix: 'Pix',
    other: 'Other payment methods'
};

/**
 * The logos the shops ship, in int_pay_com_sfra's static files (images/pay_com).
 */
var LOGO_NAMES = [
    'abon', 'aeropay', 'afterpay', 'aircash', 'alipay', 'amazon_pay', 'amex', 'applepay', 'au_bank_account',
    'bancomatpay', 'bancontact', 'bank_account', 'bizum', 'blik', 'cashapp', 'clearpay', 'click_to_pay', 'crypto',
    'diners', 'discover', 'eps', 'fonix', 'giropay', 'googlepay', 'ideal', 'interac', 'jcb', 'jeton', 'kakao_pay',
    'klarna', 'maestro', 'mastercard', 'mybank', 'naver_pay', 'neosurf', 'netbanking', 'neteller', 'okto_cash',
    'okto_wallet', 'paynearme', 'paypal', 'paysafecard', 'paysafecash', 'pix', 'rapidtransfer', 'revolut',
    'satispay', 'sepa', 'skrill', 'trustly', 'unionpay', 'upi', 'us_bank_account', 'venmo', 'visa', 'vyne',
    'zimpler', 'zip'
];

/** Method types whose logo has another name (commerce-checkout's LOGO_ALIASES). */
var LOGO_ALIASES = {
    paypal_bnpl: 'paypal',
    paypal_billing_agreement: 'paypal',
    cash_app: 'cashapp',
    kakaopay: 'kakao_pay',
    naverpay: 'naver_pay',
    american_express: 'amex',
    americanexpress: 'amex',
    dinersclub: 'diners'
};

/**
 * A method's logo file name without ".svg", or null when the shops ship none for it.
 * @param {string} type - method type
 * @returns {string|null} name
 */
function logoName(type) {
    var alias = Object.prototype.hasOwnProperty.call(LOGO_ALIASES, type) ? LOGO_ALIASES[type] : '';
    var found = [type, alias].filter(function (candidate) {
        return candidate !== '' && LOGO_NAMES.indexOf(candidate) !== -1;
    });
    return found.length ? found[0] : null;
}

/**
 * A method type as the API and the SDK write it: lower case, digits and underscores.
 * @param {*} type - candidate
 * @returns {boolean} whether it is one
 */
function isType(type) {
    return typeof type === 'string' && /^[a-z0-9_]{1,40}$/.test(type);
}

/**
 * Whether a type is paid with its own button.
 * @param {string} type - method type
 * @returns {boolean} whether it is a wallet
 */
function isWallet(type) {
    return WALLETS.indexOf(type) !== -1;
}

/**
 * A method's name: the catalog's, else its type in words ("new_method" -> "New Method").
 * @param {string} type - method type
 * @returns {string} name
 */
function name(type) {
    if (Object.prototype.hasOwnProperty.call(NAMES, type)) {
        return NAMES[type];
    }
    return String(type).split('_').map(function (word) {
        return word.charAt(0).toUpperCase() + word.slice(1);
    }).join(' ');
}

/**
 * The types that get a payment option of their own, in order, each once: well-formed, never the
 * card's (the shop's main option) or OTHER.
 * @param {Array} types - candidates
 * @returns {Array} option types
 */
function optionTypes(types) {
    var options = [];
    (types || []).forEach(function (type) {
        if (isType(type) && type !== CARD && type !== OTHER && options.indexOf(type) === -1) {
            options.push(type);
        }
    });
    return options;
}

module.exports = {
    CARD: CARD,
    APPLE_PAY: APPLE_PAY,
    GOOGLE_PAY: GOOGLE_PAY,
    WALLETS: WALLETS,
    OTHER: OTHER,
    NAMES: NAMES,
    LOGO_NAMES: LOGO_NAMES,
    LOGO_ALIASES: LOGO_ALIASES,
    logoName: logoName,
    isType: isType,
    isWallet: isWallet,
    name: name,
    optionTypes: optionTypes
};
