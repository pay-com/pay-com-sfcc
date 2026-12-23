import { type CheckoutResult, type ExpressButtons, type ExpressMountOptions, type PayGlobal, type PaymentFieldsMessages, type PaymentFieldsOptions } from './commerce-checkout/index.js';
import { type ExpressScope, type PayComApi, type PayComMount } from './api';
/**
 * Card fields and the shop's own list of the session's methods (the site's "Payment form" preference,
 * the default), on SDKs that have them; the drop-in in `container` otherwise. CSS selectors of where
 * each part goes (PayComPaymentForm renders them all).
 */
export interface HeadlessFieldsOptions {
    number: string;
    expiry: string;
    cvv: string;
    /** Wraps the card inputs and their labels: hidden while another method is picked. */
    card: string;
    /** The list of methods: all of them (one option), or the rest ("other", each method its own option). */
    methods: string;
    /** One option with the list inside it: the picked wallet's button, in place of Place order. */
    wallets: string;
    /** Each method its own option: where a wallet option's button goes. */
    walletFor?: (type: string) => string;
    /** One of the storefront's own inputs: the card boxes copy its border, corners, background, height and text. */
    inheritStyleFrom?: string;
    fieldStyle?: PaymentFieldsOptions['fieldStyle'];
    placeholders?: PaymentFieldsOptions['placeholders'];
    onFieldState?: PaymentFieldsOptions['onFieldState'];
    /** The URL of the storefront's copy of commerce-checkout's logos. */
    logos?: string;
    /** The storefront's own translations (PWA Kit's i18n: methodFieldMessages() for a method's own inputs). */
    messages?: Partial<PaymentFieldsMessages>;
    /**
     * Each method its own option: where a method's own inputs go (a BLIK code, a bank). The checkout puts
     * a box per option in it and shows the picked option's. The list's methods have theirs under the list.
     */
    methodFields?: string;
    /** Classes the inputs take as well as their pay-com-method-field__* ones, for example the storefront's label class. */
    methodFieldClasses?: PaymentFieldsOptions['methodFieldClasses'];
    /** What the storefront already has for a method's inputs, by field id: email, phone, first_name, last_name, country. */
    prefill?: PaymentFieldsOptions['prefill'];
}
/** A payment option the session offers: the card's, a wallet, a method of the account, or "other". */
export interface PayComOption {
    type: string;
    name: string;
    /** Paid with its own button, never with Place order. */
    wallet: boolean;
    /** Paying takes the shopper to the provider's site and back. */
    leaves: boolean;
    /** With `logos`, its logo's URL. */
    logo?: string;
}
/** The method the form pays with now. */
export interface PayComMethod {
    type: string;
    name: string;
    wallet: boolean;
}
/**
 * Order first on PWA Kit: Place order creates the order with Shopper Orders (status CREATED, the
 * platform's own validation), the pay-com Custom API ties the basket's session to it at its exact
 * total, and only then does the browser pay. The shopper lands on the storefront's return page, where
 * the server decides (finishReturn). The browser never marks anything as paid.
 */
/** Shopper Orders createOrder: commerce-sdk-react's useShopperOrdersMutation('createOrder'). */
export type CreateOrder = (basketId: string) => Promise<{
    orderNo: string;
}>;
export interface HeadlessCheckoutOptions {
    api: PayComApi;
    /**
     * The current basket (read on each call: a failed order gives the basket back, maybe a new one).
     * Undefined once an order took it: the checkout goes on with the basket it had.
     */
    basketId: () => string | undefined;
    createOrder: CreateOrder;
    /** The order was failed and the shopper has the basket back: fetch the baskets again. */
    onBasketBack?: () => void;
    /** CSS selector of the element the drop-in renders into. */
    container: string;
    /** The order is paid already (a second tab, a resubmit): show its confirmation. */
    onPaid: (orderNo: string) => void;
    /** A message for the page when a wallet or APM button inside the drop-in could not place the order. */
    onError?: (message: string) => void;
    /** Card fields, when the server's `options.form` says so; without them, the drop-in. */
    fields?: HeadlessFieldsOptions;
    /** The picked method changed, also when the form first shows. A wallet: its own button pays, not Place order. */
    onMethodChange?: (method: PayComMethod) => void;
    /** Names of the card's option and of "other"; the rest are the SDK's. */
    names?: {
        card?: string;
        other?: string;
    };
    locale?: string;
    loadSdk?: (src: string) => Promise<PayGlobal>;
    redirect?: (url: string) => void;
}
export type HeadlessResult = CheckoutResult | {
    status: 'paid';
    orderId: string;
};
export interface HeadlessCheckout {
    /** Fetches the basket's session, loads Pay.com's SDK and mounts the card fields or the drop-in. */
    mount(): Promise<PayComMount>;
    /** Place order: create (or reuse) the order, tie the session to it, pay. Refused while a wallet is picked. */
    pay(input?: {
        savedCardId?: string;
    }): Promise<HeadlessResult>;
    /** "fields" or "dropin", once mounted. */
    kind(): 'fields' | 'dropin' | null;
    /**
     * Each method its own option (the server's `layout`): the options this session offers, in checkout
     * order (a wallet's only when its button renders in this browser). One option with the list inside: [].
     */
    paymentOptions(): Promise<PayComOption[]>;
    /** Pay with this option from now on, as the shopper picked it. False when the session doesn't offer it. */
    select(type: string): boolean;
    /** The method the form pays with now. */
    method(): PayComMethod;
    /** The order this checkout pays, once created: a retry after a decline pays the same order. */
    orderNo(): string | null;
    destroy(): void;
}
export declare function createHeadlessCheckout(options: HeadlessCheckoutOptions): HeadlessCheckout;
export interface HeadlessExpressOptions {
    api: PayComApi;
    basketId: string;
    createOrder: CreateOrder;
    container: string;
    scope: ExpressScope;
    onError: (message: string) => void;
    onPaid: (orderNo: string) => void;
    wallets?: ExpressMountOptions['wallets'];
    style?: ExpressMountOptions['style'];
    locale?: string;
    loadSdk?: (src: string) => Promise<PayGlobal>;
    redirect?: (url: string) => void;
    /**
     * A try was declined and its order failed: fetch the baskets again. On a product page, where the
     * basket was a temporary one and may be gone, make a new one.
     */
    onBasketBack?: () => void;
}
/**
 * Apple Pay and Google Pay buttons on the product page (a temporary basket), cart, mini-cart, or at the
 * top of the checkout (scope "checkout": the basket's own session, next to the payment form). Once
 * the sheet is approved: the payer fills the basket, Shopper Orders creates the order, and the Custom
 * API ties the buttons' own session to it (express: an order on another session fails, unpaid).
 *
 * After a declined payment that order has the basket. The buttons mount again: the server fails the
 * order, and the basket it gives back takes the next try, maybe with another address.
 */
export declare function mountHeadlessExpress(options: HeadlessExpressOptions): Promise<ExpressButtons>;
export interface ReturnOptions {
    api: PayComApi;
    /** The `t` query parameter of the return page. */
    token: string;
    /**
     * The order was received: show its confirmation. A message means its payment is still being processed
     * (a bank debit, for days): show it there, so the shopper doesn't pay again.
     */
    onConfirm: (orderNo: string, message?: string) => void;
    /** Back to the payment step (the basket is back), with a message. */
    onPayment: (message: string) => void;
    /** Back to the cart, with a message. */
    onCart: (message: string) => void;
    sleep?: (ms: number) => Promise<void>;
}
/**
 * The storefront's return page: hands the token to the server and follows its decision, waiting while
 * the payment is still open (the server gives up after a few rounds and fails the order).
 */
export declare function finishPayComReturn(options: ReturnOptions): Promise<void>;
