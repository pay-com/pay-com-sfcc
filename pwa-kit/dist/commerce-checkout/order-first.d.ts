import type { CheckoutResult, PaymentForm, PlacedOrder } from './types';
export interface OrderFirstOptions {
    form: PaymentForm;
    /**
     * Runs the shop's own checkout validation and creates (or reuses) the pending order. The
     * server ties the Pay.com session to the order and its exact total before resolving.
     * Reject with an Error whose message can be shown to the shopper.
     */
    placeOrder: () => Promise<PlacedOrder>;
    redirect?: (url: string) => void;
}
/**
 * Order first, then payment: the shop accepts the order before any money moves, and the
 * server, not this code, decides the order is paid.
 */
export declare function payForOrder({ form, placeOrder, redirect }: OrderFirstOptions): Promise<CheckoutResult>;
/** What the SDK is told before money moves: pay, or stop with a message for the shopper. */
export interface BeforePayDecision {
    proceed: boolean;
    message?: string;
}
/** What the SDK passes to `beforePay` (and, on older SDKs, to `onValidateSession`). */
export interface BeforePayData {
    paymentMethodType?: string;
    express?: true;
    [key: string]: unknown;
}
export type BeforePayHook = (data?: BeforePayData) => Promise<BeforePayDecision>;
/**
 * The SDK's `beforePay` for payments the drop-in starts by itself: wallet and APM buttons
 * inside it pay on their own click, so they must run the same placeOrder step first.
 * Concurrent calls share one placeOrder request. A rejected order stops the payment before
 * any money moves; `onRejected` gets the message to show, because the drop-in does not.
 */
export declare function createBeforePay(placeOrder: () => Promise<PlacedOrder>, onRejected: (message: string) => void, onPlaced?: (order: PlacedOrder) => void): BeforePayHook;
/**
 * @deprecated Use createBeforePay(). The same hook as a boolean, for SDKs without
 * `beforePay`, which only know `onValidateSession`. mountUniversalForm() picks
 * the right one by itself.
 */
export declare function createSessionValidator(placeOrder: () => Promise<PlacedOrder>, onRejected: (message: string) => void, onPlaced?: (order: PlacedOrder) => void): () => Promise<boolean>;
