import type { ExpressPayer, SdkExpressOptions, SdkExpress } from './express';
import type { BeforePayData, BeforePayDecision, BeforePayHook } from './order-first';
import { type Page } from './page';
import type { DropInForm, PaymentForm, PaymentOutcome, SavedSourcePayer, SaveCardMode } from './types';
/** The slice of today's Pay.com JS SDK this package uses. */
export interface PayGlobal {
    com(options: {
        identifier: string;
        internalSource?: string;
    }): {
        checkout(options: SdkCheckoutOptions): SdkCheckout;
    };
}
export interface SdkCheckoutOptions {
    clientSecret: string | (() => Promise<string>);
    onSuccess?: (payment: Record<string, unknown>) => void;
    onFailure?: (error: {
        message: string;
        data?: Record<string, unknown>;
    }) => void;
    onPending?: (payment: Record<string, unknown>) => void;
    /**
     * Runs right before money moves (SDK with `beforePay`). Express checkout
     * passes the payer the wallet sheet collected. Only `{ proceed: true }` lets it pay.
     */
    beforePay?: (data: BeforePayData & {
        payer?: ExpressPayer;
    }) => Promise<BeforePayDecision>;
    locale?: string;
    toggles?: {
        disableSetupFutureUsageCheckbox?: boolean;
    };
}
export interface SdkCheckout {
    universal(options: {
        container: string;
        toggles?: {
            submitButton?: boolean;
            saveSourceForFutureUseDefaultChecked?: boolean;
        };
        /** Runs before the drop-in pays. Only used on SDKs without `beforePay`. */
        onValidateSession?: (data: BeforePayData) => Promise<boolean>;
    }): unknown;
    submit(options?: SdkSubmitOptions): Promise<void | Record<string, unknown>>;
    /**
     * Pays a saved payment method of the session's customer (pm_…), or, on SDKs with
     * secure fields, a method from getPaymentMethods().
     */
    pay?(options: {
        source: string;
        cvv?: string;
    } | SdkPayMethodOptions): Promise<unknown>;
    /** Apple Pay and Google Pay buttons outside the drop-in. Missing from older SDKs. */
    express?(options: SdkExpressOptions): SdkExpress;
    /** The session's payment methods. Entries carry `redirectMode` on SDKs with secure fields. */
    getPaymentMethods?(options?: {
        includeWalletAvailability?: boolean;
    }): Promise<SdkPaymentMethod[]>;
    /** Card inputs. `mode: 'secure'` (one Pay.com frame per input) needs an SDK with secure fields. */
    fields?(options: SdkSecureFieldsOptions): unknown;
    on?(event: string, handler: (data: Record<string, unknown>) => void): unknown;
}
export interface SdkSubmitOptions {
    cardholderName?: string;
    /** Honoured only when no Pay.com form shows its own "save card" checkbox. */
    saveSourceForFutureUse?: boolean;
    [key: string]: unknown;
}
/** `checkout.pay({ method })`. */
export interface SdkPayMethodOptions {
    method: string;
    data?: unknown;
    /** "top" sends the whole page to the provider and back to the session's return_url. */
    redirect?: 'top';
}
/** An entry of `checkout.getPaymentMethods()`. */
export interface SdkPaymentMethod {
    paymentMethodType: string;
    name?: string;
    redirect?: boolean;
    /** SDKs with secure fields: where paying takes the shopper on this device. */
    redirectMode?: 'none' | 'new_tab' | 'top';
    /** Inputs the method needs before it can pay (a bank, a code). */
    fields?: unknown[];
    icon?: string;
    color?: string;
}
/** `checkout.fields({ mode: 'secure' })`. */
export interface SdkSecureFieldsOptions {
    mode: 'secure';
    inputs: {
        number: {
            container: string;
            ariaLabel?: string;
            placeholder?: string;
        };
        expiry: {
            container: string;
            ariaLabel?: string;
            placeholder?: string;
        };
        cvv?: {
            container: string;
            ariaLabel?: string;
            placeholder?: string;
        };
        name?: {
            container: string;
            ariaLabel?: string;
            placeholder?: string;
        };
    };
    /** One of the shop's own inputs: the frames copy its font, colour, size and padding. */
    inheritStyleFrom?: string;
    /** Text styles per state, over `inheritStyleFrom`. The SDK drops any property not listed here. */
    style?: SdkSecureFieldStyle;
}
/** What a secure frame's text takes, per state. */
export type SdkSecureFieldStyle = Partial<Record<'base' | 'focus' | 'invalid' | 'complete' | 'disabled', Partial<Record<'color' | 'fontFamily' | 'fontSize' | 'fontStyle' | 'fontWeight' | 'letterSpacing' | 'lineHeight' | 'padding' | 'textAlign' | 'textTransform', string>> & {
    '::placeholder'?: {
        color?: string;
    };
}>>;
declare global {
    interface Window {
        Pay?: PayGlobal;
    }
}
/**
 * Loads the Pay.com JS SDK from Pay.com. The platform passes the URL (commerce-core's
 * Environment::sdkUrl(), overridable per shop), so the SDK itself is never bundled.
 */
export declare function loadPayComSdk(src: string, doc?: Document): Promise<PayGlobal>;
export interface MountOptions {
    /** The payment session id (ps_…); the SDK takes it as `identifier`. */
    sessionId: string;
    clientSecret: string | (() => Promise<string>);
    /** CSS selector of the element the drop-in renders into. */
    container: string;
    locale?: string;
    /**
     * Wire createBeforePay() here so wallet and APM buttons inside the drop-in place the order
     * first. Payments started through submit() never call it: payForOrder() placed their order.
     */
    beforePay?: BeforePayHook;
    /** @deprecated Pass beforePay. */
    onValidateSession?: () => Promise<boolean>;
    /**
     * The session's save mode, from the server. "off" hides the drop-in's "save card" checkbox,
     * "required" hides it and saves the card. Default "off".
     */
    saveCard?: SaveCardMode;
    /**
     * Outcome of a payment the drop-in started by itself (a wallet or APM button) rather than
     * through submit(). Send the shopper to the return URL of the order the validator placed.
     */
    onButtonOutcome?: (outcome: PaymentOutcome) => void;
}
/**
 * Whether the loaded SDK runs `beforePay`. It shipped with `checkout.express()`,
 * so an SDK that has one has the other. Older SDKs ignore
 * `beforePay` and only know the drop-in's `onValidateSession`.
 */
export declare function supportsBeforePay(checkout: SdkCheckout): boolean;
/**
 * Mounts the Universal drop-in without its own submit button: the shop's Place order
 * button drives it through payForOrder(). mountPaymentFields() mounts secure card fields
 * instead, on SDKs that have them.
 *
 * Order first: the SDK's `beforePay` (or, on older SDKs, the drop-in's `onValidateSession`)
 * runs right before any money moves. For a payment started through submit() the order already
 * exists, so it lets the payment go ahead. For a wallet or APM button inside the drop-in it
 * runs `options.beforePay`, which places the order first.
 */
export declare function mountUniversalForm(pay: PayGlobal, options: MountOptions): DropInForm;
/** A checkout on the session, with the order-first gate wired in. */
export interface CheckoutParts {
    checkout: SdkCheckout;
    attempts: Attempts;
    /** What the shop runs before a button's payment (it places the order). */
    hook: BeforePayHook | undefined;
    /** The SDK's beforePay: lets submit() pay, runs `hook` for anything else. */
    gate: (data?: BeforePayData) => Promise<BeforePayDecision>;
    saveCard: SaveCardMode;
    /** The SDK's router: the form and express buttons on one page share the SDK's callbacks. */
    page: Page;
}
export declare function createCheckout(pay: PayGlobal, options: Omit<MountOptions, 'container'>): CheckoutParts;
/** Renders the Universal drop-in of `parts.checkout` into `container`. */
export declare function renderDropIn({ checkout, attempts, hook, gate, saveCard }: CheckoutParts, container: string): DropInForm;
/**
 * Pays saved payment methods on a session without rendering the drop-in, for a page that shows
 * a list of saved cards instead (the Checkout block's saved-card view). Create it when the list
 * shows, so the SDK is ready when the shopper pays.
 */
export declare function prepareSavedSourcePayment(pay: PayGlobal, options: {
    sessionId: string;
    clientSecret: string;
    locale?: string;
}): SavedSourcePayer;
export interface Attempts {
    active(): boolean;
    /** An outcome from the SDK's callbacks: settles the running attempt, if any. */
    finish(outcome: PaymentOutcome): void;
    /**
     * Starts an attempt; `run` may settle it, and the SDK's callbacks may settle it first.
     * `deliver`, when given, decides when the attempt's outcome reaches the caller.
     */
    start(run: (settle: (outcome: PaymentOutcome) => void) => void, deliver?: (outcome: PaymentOutcome, resolve: (outcome: PaymentOutcome) => void) => void): Promise<PaymentOutcome>;
}
export declare function createAttempts(onUnclaimed?: (outcome: PaymentOutcome) => void): Attempts;
export declare function outcomeCallbacks(attempts: Attempts): Required<Pick<SdkCheckoutOptions, 'onSuccess' | 'onPending' | 'onFailure'>>;
export declare function savedSourceForm(checkout: SdkCheckout, attempts: Attempts, source: string): PaymentForm;
export declare function isPending(payment: unknown): boolean;
export declare function failedOutcome(error: unknown): PaymentOutcome;
