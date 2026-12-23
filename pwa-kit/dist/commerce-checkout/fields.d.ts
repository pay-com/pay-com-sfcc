import { type MountOptions, type PayGlobal, type SdkCheckout, type SdkPaymentMethod, type SdkSecureFieldStyle } from './sdk';
import { type MethodField, type MethodFieldClasses, type MethodFieldMessages } from './method-fields';
import type { DropInForm, FormCheck } from './types';
export interface PaymentFieldsOptions extends Omit<MountOptions, 'container'> {
    /**
     * The shop's containers for each card input. Each becomes one Pay.com frame. The card fields
     * mount only when the number's container is on the page: a page showing another method's own
     * option (see `separate`) has none.
     */
    inputs: {
        number: string;
        expiry: string;
        cvv?: string;
        name?: string;
    };
    /** Wraps the card inputs and their labels: hidden while another method is picked. */
    card: string;
    /**
     * Where the list of payment methods goes. With `separate`, it lists only the methods the shop
     * has no option of its own for, and none is drawn when there are none.
     */
    methods: string;
    /**
     * Methods the shop shows as payment options of its own ("card", "paypal", "applepay", …), for
     * example one payment gateway each in the shop's own list of payment methods. The shop picks
     * one with select(), when the shopper picks its option; OTHER_METHODS picks the pick of the
     * list in `methods`, the shop's option for the rest.
     */
    separate?: string[];
    /** Where the drop-in renders instead, on an SDK without secure fields. */
    dropIn: string;
    /**
     * One of the shop's own inputs (a selector, first match). The card frames copy its font,
     * colour, size and padding, and each input's container takes its border, corners and
     * background, so the card inputs look like the shop's.
     */
    inheritStyleFrom?: string;
    /**
     * The URL of the shop's copy of commerce-checkout's logos: each row of the method list shows
     * its method's logo, when there is one.
     */
    logos?: string;
    /** Text styles over `inheritStyleFrom`, for example the padding a label inside the input needs. */
    fieldStyle?: SdkSecureFieldStyle;
    /** Each input's placeholder; "" for none, when the shop's label sits in the empty input. */
    placeholders?: Partial<Record<CardFieldName, string>>;
    /**
     * A card input was focused or left, or its text or error changed. Each input's container also
     * gets the classes pay-com-field--focused, pay-com-field--filled and pay-com-field--invalid.
     */
    onFieldState?: (field: CardFieldName, state: CardFieldState) => void;
    /** The cardholder's name when there is no name input, for example the billing name. */
    cardholderName?: () => string | undefined;
    messages?: Partial<PaymentFieldsMessages>;
    /** How long to wait for the SDK's list of methods before showing the drop-in. */
    timeoutMs?: number;
    /**
     * Apple Pay and Google Pay buttons on the same checkout (the drop-in has its own). They pay
     * like the drop-in's buttons: the SDK's beforePay runs `beforePay`, which places the order from
     * the checkout form, and the outcome goes to `onButtonOutcome`. Their sheet asks for nothing:
     * the checkout form has the shopper's details.
     *
     * With `inList`, each wallet the browser can pay with is a method of the list, in the
     * session's order. While one is picked, its button shows in `container` and `onMethodChange`
     * tells the shop to hide its own Place order button: a wallet's sheet opens only inside the
     * tap on the wallet's own button. Without it, the buttons show in `container`, above the list.
     */
    wallets?: {
        container: string;
        total: string;
        label?: string;
        inList?: boolean;
        /**
         * With `separate`: where each wallet's button goes, the wallet's own option. A wallet whose
         * container isn't on the page gets no button.
         */
        containerFor?: (type: string) => string;
    };
    /**
     * With `separate`: where a method's own inputs go (a BLIK code, a bank), in the method's own
     * option. A method with inputs whose container isn't on the page can't be picked (select()
     * says false). The list's methods have theirs under the list, in `methods`.
     */
    methodFieldsFor?: (type: string) => string;
    /** Classes a method's inputs take as well as their pay-com-method-field__* classes, for example the theme's input class. */
    methodFieldClasses?: MethodFieldClasses;
    /**
     * What the shop already knows for a method's inputs, by field id ("email", "phone", …): filled in
     * while the input is empty, when the input first shows.
     */
    prefill?: () => Record<string, string | undefined>;
    /** The method to pick first when it is listed, for example the shopper's pick before the form rendered again. */
    initialMethod?: string;
    /** The picked method changed, also when the list first shows. `wallet`: its own button pays, not Place order. */
    onMethodChange?: (method: {
        type: string;
        name: string;
        wallet: boolean;
    }) => void;
}
export interface PaymentFieldsMessages extends MethodFieldMessages {
    card: string;
    /** Under a method that leaves for the provider's site. "{name}" is the method's name. */
    redirectNotice: string;
    number: string;
    expiry: string;
    cvv: string;
    name: string;
    /** submit() with a wallet picked: its own button pays. "{name}" is the wallet's name. */
    walletButton: string;
}
export interface PaymentFieldsForm extends DropInForm {
    /** "fields": secure card fields and the shop's own list of methods. "dropin": the SDK has no secure fields. */
    readonly kind: 'fields' | 'dropin';
    /** What submit() pays with: "card", "ideal", … Always "card" for the drop-in, which has its own list. */
    method(): string;
    /** A new total for the wallet sheets, for example after a shipping change. */
    updateTotal(amount: string): void;
    /**
     * Pay with this method from now on, as the shopper picked the shop's own option for it: a
     * method type, or OTHER_METHODS for the pick of the list. False when the session doesn't offer
     * it; the drop-in has its own list and takes "card" only.
     */
    select(type: string): boolean;
    /**
     * Whether the picked method can pay as it stands, before the shop places the order: its own
     * inputs are filled in right (their errors show, the first wrong one gets the focus), and it
     * isn't a wallet, whose own button pays. payForOrder() asks before placeOrder().
     */
    validate(): FormCheck;
}
/** select(): the method picked in the list of the methods without an option of their own. */
export declare const OTHER_METHODS = "other";
export type CardFieldName = 'number' | 'expiry' | 'cvv' | 'name';
/** A card input as the shopper sees it. */
export interface CardFieldState {
    focused: boolean;
    /** It has text. */
    filled: boolean;
    /** The error the frame shows for it, or "". */
    error: string;
}
/** A method the shop's own options can pay. */
export interface AvailableMethod {
    type: string;
    /** The SDK's name for it ("Card" for the card). */
    name: string;
    /** Paid with its own button, never with the shop's Place order. */
    wallet: boolean;
    /** Paying takes the shopper to the provider's site and back. */
    leaves: boolean;
    /** Its name in Pay.com's icon set (the SDK's `icon`), when it has one. */
    icon?: string;
    /** Its logo's URL, with `logos`, when there is one. */
    logo?: string;
    /** The inputs it needs before it can pay (a BLIK code, a bank), which mountPaymentFields() draws. */
    fields?: MethodField[];
}
/** How long a page that should be leaving for a provider waits before giving up on it. */
export declare const LEAVE_GRACE_MS = 15000;
/**
 * Whether the SDK has secure fields and payment by method. Its
 * getPaymentMethods() is the one that says where each method takes the shopper (`redirectMode`);
 * the released SDK's does not, and its fields() would render the card inputs on the shop's page.
 */
export declare function supportsSecureFields(checkout: SdkCheckout, methods: unknown): methods is SdkPaymentMethod[];
/**
 * The methods the shop's own list can pay: the card, and the others, with the inputs they need (a
 * bank, a code) drawn by mountPaymentFields(). A method with an input this page can't draw is left
 * out: the drop-in shows it. Wallets only with `wallets` (their sheet opens inside the tap on their
 * own button, so they pay with that button, never with the shop's Place order).
 */
export declare function listableMethods(methods: SdkPaymentMethod[], { wallets }?: {
    wallets?: boolean;
}): SdkPaymentMethod[];
/**
 * Secure card fields in the shop's own layout, next to the shop's own list of the session's
 * payment methods (from getPaymentMethods()). Each card input is a Pay.com frame, so the card
 * never exists on the shop's page.
 *
 * On an SDK without secure fields (an older build), or when the session offers
 * nothing the list can pay, it hides the list and the card inputs and mounts the drop-in in
 * `dropIn` instead, as mountUniversalForm() does.
 *
 * Order first, as with the drop-in: submit() runs after payForOrder() placed the order. A method
 * that leaves for the provider's site always takes the whole page (`redirect: 'top'`): a new tab
 * would open after the order request, outside the shopper's tap, and be blocked. The provider
 * sends the shopper back to the session's return URL, where the server decides.
 */
export declare function mountPaymentFields(pay: PayGlobal, options: PaymentFieldsOptions): Promise<PaymentFieldsForm>;
export interface AvailableMethodsOptions {
    sessionId: string;
    clientSecret: string;
    locale?: string;
    /** Ask about Apple Pay and Google Pay too: what the sheet would charge. */
    wallets?: {
        total: string;
        label?: string;
    };
    timeoutMs?: number;
    /** The URL of the shop's copy of commerce-checkout's logos, for each method's `logo`. */
    logos?: string;
}
/**
 * The methods a session offers that the shop's own options can pay, as mountPaymentFields()
 * lists them: the card, methods that need nothing more from the shopper, and (with `wallets`)
 * each wallet the browser can pay with, which the SDK decides by rendering its button, here in a
 * hidden probe. In the session's order. null on an SDK without secure fields: only the drop-in
 * can pay, and it has its own list.
 *
 * It uses the page's Pay.com checkout for the session when there is one, so the shop can ask
 * before it shows a form (for example to decide which payment options to show) and again later.
 */
export declare function availablePaymentMethods(pay: PayGlobal, options: AvailableMethodsOptions): Promise<AvailableMethod[] | null>;
