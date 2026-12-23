/**
 * Payment-method logos the shops ship (commerce-checkout's logos/<name>.svg), named like Pay.com's
 * icon set, which the drop-in draws: the SDK's `icon` for a method is one of these names. Each
 * platform's build copies the folder; the shop passes the URL it serves it from.
 *
 * Keep LOGO_NAMES in step with the folder: logos.test.ts checks.
 */
export const LOGO_NAMES = [
    'abon', 'aeropay', 'afterpay', 'aircash', 'alipay', 'amazon_pay', 'amex', 'applepay', 'au_bank_account',
    'bancomatpay', 'bancontact', 'bank_account', 'bizum', 'blik', 'cashapp', 'clearpay', 'click_to_pay', 'crypto',
    'diners', 'discover', 'eps', 'fonix', 'giropay', 'googlepay', 'ideal', 'interac', 'jcb', 'jeton', 'kakao_pay',
    'klarna', 'maestro', 'mastercard', 'mybank', 'naver_pay', 'neosurf', 'netbanking', 'neteller', 'okto_cash',
    'okto_wallet', 'paynearme', 'paypal', 'paysafecard', 'paysafecash', 'pix', 'rapidtransfer', 'revolut',
    'satispay', 'sepa', 'skrill', 'trustly', 'unionpay', 'upi', 'us_bank_account', 'venmo', 'visa', 'vyne',
    'zimpler', 'zip'
];
/** Method types whose logo has another name. */
export const LOGO_ALIASES = {
    paypal_bnpl: 'paypal',
    paypal_billing_agreement: 'paypal',
    cash_app: 'cashapp',
    kakaopay: 'kakao_pay',
    naverpay: 'naver_pay',
    american_express: 'amex',
    americanexpress: 'amex',
    dinersclub: 'diners'
};
const NAMES = new Set(LOGO_NAMES);
/** The logo's name for a method: its SDK icon name when there's a file for it, else its type's. */
export function logoName(type, icon) {
    for (const name of [icon, type, LOGO_ALIASES[type]]) {
        if (name && NAMES.has(name)) {
            return name;
        }
    }
    return undefined;
}
/** The logo's URL under `base` (the folder's URL, with or without a trailing slash), or none. */
export function logoUrl(base, type, icon) {
    const name = logoName(type, icon);
    return base && name ? `${base.replace(/\/+$/, '')}/${name}.svg` : undefined;
}
