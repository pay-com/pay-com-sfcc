import type { ExpressAddress, ExpressPayer, ExpressQuote, SaveCardMode } from './commerce-checkout/index.js';
/**
 * The pay-com Custom API (cartridge int_pay_com_scapi, rest-apis/pay-com) as the storefront calls it,
 * with the shopper's SLAS token. Every call is scoped to that token's customer on the server.
 */
/**
 * The payment form the storefront shows (site preferences): card fields (with the drop-in where the
 * SDK has none) or the drop-in; each method an option of its own ("separate") or one option with the
 * list inside it; whether Apple Pay and Google Pay are listed with the methods; the account's options in
 * checkout order, without the card's and "other"; whether express buttons show at the top of checkout.
 * The session still decides, in the browser, which options show (usePayComCheckout's `options`).
 */
export interface PayComPaymentOptions {
    form: 'fields' | 'dropin';
    layout: 'separate' | 'list';
    walletsInList: boolean;
    types: string[];
    expressCheckout: boolean;
}
/** What the payment form mounts with. */
export interface PayComMount {
    /** The basket the session is for: another one than asked for when a declined order gave it back anew. */
    basketId?: string;
    sessionId: string;
    clientSecret: string;
    saveCard: SaveCardMode;
    /** Decimal, in the session's currency. */
    amount: string;
    currency: string;
    /** Pay.com's SDK for the active environment: loaded from Pay.com, never bundled. */
    sdkUrl: string;
    /** The basket session's answer carries them; a cartridge before them sends none (the drop-in). */
    options?: PayComPaymentOptions;
}
export type PayComAttached = {
    paid: true;
    orderNo: string;
} | ({
    paid: false;
    orderNo: string;
    sessionId: string;
    returnUrl: string;
    /** The form shows another session: mount this one (the fields below) and ask the shopper again. */
    remount: boolean;
    /** The saved card (pm_…) to pay with, after the server's ownership check. */
    source?: string;
    message?: string;
} & Partial<PayComMount>);
export interface PayComReturn {
    action: 'confirm' | 'wait' | 'payment' | 'cart';
    orderNo: string | null;
    message?: string;
    round?: number;
    retryAfterMs?: number;
}
export interface PayComSavedCard {
    uuid: string;
    brand: string;
    last4: string;
    expMonth: number;
    expYear: number;
    wallet: string;
}
/** Where express buttons are: the product page, the cart, the mini-cart, or the top of the checkout. */
export type ExpressScope = 'product' | 'cart' | 'minicart' | 'checkout';
export interface PayComExpressQuote extends ExpressQuote {
    request: {
        shipping: boolean;
        email: boolean;
        phone: boolean;
    };
}
export interface PayComApi {
    /** The basket's session. `orderNo`: a declined express payment's order, which gives the basket back first. */
    basketSession(basketId: string, body?: {
        orderNo?: string;
    }): Promise<PayComMount>;
    attachOrder(orderNo: string, body: {
        basketId?: string;
        sessionId?: string;
        savedCardId?: string;
        express?: boolean;
    }): Promise<PayComAttached>;
    finishReturn(token: string, round?: number): Promise<PayComReturn>;
    expressQuote(basketId: string, body: {
        scope?: ExpressScope;
        address?: ExpressAddress;
        shippingOptionId?: string;
    }): Promise<PayComExpressQuote>;
    expressPayer(basketId: string, payer: ExpressPayer): Promise<{
        total: string;
        currency: string;
    }>;
    savedCards(): Promise<PayComSavedCard[]>;
    syncSavedCards(): Promise<PayComSavedCard[]>;
    deleteSavedCard(cardId: string): Promise<void>;
    startCardSetup(): Promise<{
        setupId: string;
        clientSecret: string;
        returnUrl: string;
        sdkUrl: string;
    }>;
    finishCardSetup(token: string): Promise<{
        status: 'saved' | 'pending' | 'failed' | 'unknown';
    }>;
}
export interface PayComApiOptions {
    /** Commerce API short code and organization id (PWA Kit's config/default.js, app.commerceAPI). */
    shortCode: string;
    organizationId: string;
    siteId: string;
    /** The shopper's SLAS access token: commerce-sdk-react's useAccessToken().getTokenWhenReady. */
    getAccessToken: () => Promise<string>;
    /**
     * Where the API is, for example PWA Kit's proxy ("/mobify/proxy/api/custom/pay-com/v1/organizations/<org>").
     * Default: https://<shortCode>.api.commercecloud.salesforce.com/custom/pay-com/v1/organizations/<org>.
     */
    baseUrl?: string;
    /** The language of the messages for the shopper, for example "en-US" (the site's own locale ids). */
    locale?: string;
    fetch?: typeof fetch;
}
/** An error answer: `message` is for the shopper, `type` says what happened. */
export declare class PayComApiError extends Error {
    readonly status: number;
    readonly type: string;
    constructor(status: number, type: string, message: string);
}
export declare function createPayComApi(options: PayComApiOptions): PayComApi;
