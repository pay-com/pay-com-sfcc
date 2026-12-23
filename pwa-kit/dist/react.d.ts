import { type ReactElement } from 'react';
import type { ExpressWallet } from './commerce-checkout/index.js';
import type { ExpressScope, PayComApi } from './api';
import { type CreateOrder, type HeadlessFieldsOptions, type HeadlessResult, type PayComMethod, type PayComOption } from './checkout';
export interface UsePayComCheckoutOptions {
    api: PayComApi;
    /**
     * The current basket's id (commerce-sdk-react's useCurrentBasket().data?.basketId). The form stays
     * mounted when an order takes the basket; the component that calls this hook must stay mounted too.
     */
    basketId: string | undefined;
    /**
     * Shopper Orders createOrder: basketId => ({ orderNo }). Call the API itself (README), not
     * commerce-sdk-react's mutation, which drops the basket from the page before the payment.
     */
    createOrder: CreateOrder;
    /** The order was failed and the shopper has the basket back: fetch the baskets again (their query's refetch). */
    onBasketBack?: () => void;
    /** The order is paid already: navigate to its confirmation page. */
    onPaid: (orderNo: string) => void;
    /**
     * How the card fields look (the site's "Payment form" preference decides whether they show; false
     * keeps the drop-in). Point inheritStyleFrom at one of the storefront's own inputs, for example
     * "input.chakra-input": each card box takes its border, corners, background, height and text, and so
     * do a method's own inputs (a BLIK code). `messages`: the storefront's translations
     * (methodFieldMessages(intl) for a method's own inputs); `prefill`: the basket's email, phone, names
     * and country, for a method's inputs of the same name. `methodFields` defaults to PayComPaymentForm's own box.
     */
    fields?: false | Omit<HeadlessFieldsOptions, 'number' | 'expiry' | 'cvv' | 'card' | 'methods' | 'wallets' | 'walletFor'>;
    /** Names of the card's option and of "other payment methods"; the others are the SDK's. */
    names?: {
        card?: string;
        other?: string;
    };
    locale?: string;
    redirect?: (url: string) => void;
}
export interface PayComCheckoutState {
    /** Render <div id={containerId} /> (or use <PayComPaymentForm />). */
    containerId: string;
    ready: boolean;
    busy: boolean;
    /** A message for the shopper: the order was refused, the payment failed, or Pay.com is unavailable. */
    error: string | null;
    /** Place order. Resolves once the browser is on its way to the return page, or with what went wrong. */
    pay: (input?: {
        savedCardId?: string;
    }) => Promise<HeadlessResult | null>;
    /** "fields" (card fields and the method list) or "dropin", once ready. */
    form: 'fields' | 'dropin' | null;
    /**
     * Each payment method its own option (the site's "Payment methods at checkout" preference): the
     * options this session offers, in checkout order, for the payment step's own radio list (a wallet's
     * only when its button renders in this browser). [] with one Pay.com option and the list inside it.
     */
    options: PayComOption[];
    /** The option picked, "card" first. */
    selected: string;
    /** The shopper picked an option. False when the session doesn't offer it. */
    select: (type: string) => boolean;
    /** The method the form pays with now. */
    method: PayComMethod;
    /** A wallet is picked: hide Place order. Its own button, in the form, places the order and pays. */
    walletPicked: boolean;
}
/**
 * The Pay.com payment form on PWA Kit's checkout payment step, order first. Mounts card fields and the
 * method list (or the drop-in) on the basket's session once the basket exists (with its PAY_COM payment
 * instrument); `pay` is the Place order button. Every option is the one PAY_COM payment instrument.
 */
export declare function usePayComCheckout(options: UsePayComCheckoutOptions): PayComCheckoutState;
export interface PayComPaymentFormProps {
    checkout: PayComCheckoutState;
    className?: string;
    /** The card inputs' labels, above each input. */
    labels?: {
        number?: string;
        expiry?: string;
        cvv?: string;
    };
    /** Classes for each label, for example the storefront's own form label's. */
    labelClassName?: string;
}
/**
 * Where usePayComCheckout's form renders: the method list, the card inputs (one Pay.com frame each, the
 * card never on the storefront's page), the picked wallet's button, and the drop-in on SDKs without card
 * fields. Each method its own option: render `checkout.options` as the payment step's choices and call
 * `checkout.select(type)`; the list shows for "other", a wallet's button for its option, and a method's
 * own inputs (a BLIK code, a bank) for its option. They have no name and no form: the storefront never
 * posts them, and their values go to Pay.com's SDK only.
 */
export declare function PayComPaymentForm(props: PayComPaymentFormProps): ReactElement;
export interface PayComExpressButtonsProps {
    api: PayComApi;
    basketId: string | undefined;
    createOrder: CreateOrder;
    scope: ExpressScope;
    onPaid: (orderNo: string) => void;
    onError: (message: string) => void;
    /**
     * A try was declined, and its order gave the basket back: fetch the baskets again. On a product page,
     * make a new temporary basket.
     */
    onBasketBack?: () => void;
    wallets?: ExpressWallet[];
    className?: string;
}
/**
 * Apple Pay and Google Pay on the product page (a temporary basket), cart, mini-cart, or at the top of the
 * checkout above the shopper's details (scope "checkout"; the site's "Express checkout at the top of the
 * checkout page" preference): the sheet collects the details and the order comes from it.
 */
export declare function PayComExpressButtons(props: PayComExpressButtonsProps): ReactElement;
export interface UsePayComReturnOptions {
    api: PayComApi;
    /** The return page's `t` query parameter. */
    token: string | null;
    /**
     * Show the order's confirmation. With a message, the payment is still being processed (a bank debit,
     * for days): show the message there too, so the shopper doesn't pay again.
     */
    onConfirm: (orderNo: string, message?: string) => void;
    onPayment: (message: string) => void;
    onCart: (message: string) => void;
}
/** The storefront's return page (the site preference pay_com_headless_return_url points at it). */
export declare function usePayComReturn(options: UsePayComReturnOptions): {
    error: string | null;
};
