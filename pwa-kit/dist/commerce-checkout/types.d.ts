/** What the shop's server returns once it has validated the checkout and created a pending order. */
export interface PlacedOrder {
    orderId: string;
    /**
     * Where the shopper lands after paying. The server finalizes the order there, from the
     * Pay.com API, before showing the thank-you page.
     */
    returnUrl: string;
    /**
     * The saved payment method (pm_…) the shopper picked, when the server confirmed it is theirs.
     * The browser pays it on the session instead of the card form.
     */
    source?: string;
}
export type PaymentOutcome = {
    status: 'succeeded';
} | {
    status: 'pending';
} | {
    status: 'failed';
    message: string;
    final: boolean;
};
/** Whether a form can pay as it stands, before the shop places an order. */
export type FormCheck = {
    valid: true;
} | {
    valid: false;
    message: string;
};
/** A mounted payment form that can be told to pay: the Universal drop-in, or secure fields and the shop's own list. */
export interface PaymentForm {
    submit(): Promise<PaymentOutcome>;
    /**
     * Whether the form can pay as it stands (for example a method's own inputs are filled in), asked
     * before the order is placed so a form that can't pay never leaves a pending order behind.
     */
    validate?(): FormCheck;
}
/** Pays saved payment methods (pm_…) on a session: the SDK's checkout.pay({ source }). */
export interface SavedSourcePayer {
    /** A form that pays `source` instead of what the drop-in shows. */
    withSource(source: string): PaymentForm;
}
/** The drop-in, which can also pay a saved payment method on its session. */
export type DropInForm = PaymentForm & SavedSourcePayer;
/**
 * Whether a payment may save the card: "off" (no "save card" checkbox), "optional" (the drop-in
 * asks) or "required" (saved without asking, for example for a subscription). It must match the
 * session's setup_future_usage, which only the server sets.
 */
export type SaveCardMode = 'off' | 'optional' | 'required';
export type CheckoutResult = 
/** The shop refused the order, or the payment form can't pay yet (its message says why). No payment was attempted. */
{
    status: 'order_rejected';
    message: string;
}
/** Payment went through or is processing; the browser is on its way to returnUrl. */
 | {
    status: 'redirected';
    orderId: string;
    returnUrl: string;
}
/** Payment failed. The order stays pending and the shopper can try again. */
 | {
    status: 'payment_failed';
    orderId: string;
    message: string;
    final: boolean;
};
