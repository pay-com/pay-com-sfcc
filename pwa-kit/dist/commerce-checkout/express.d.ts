import type { PayGlobal } from './sdk';
import type { PlacedOrder } from './types';
/**
 * Express checkout: Apple Pay and Google Pay buttons on product and cart pages, outside the
 * payment form. Order first, as everywhere else: once the buyer approves the wallet sheet,
 * the shop creates the pending order from what the sheet collected and ties the session to
 * the order's exact total; only then does the SDK pay, and only if the session charges the
 * total the buyer approved. The server decides the order is paid, at the return URL.
 */
export type ExpressWallet = 'applepay' | 'googlepay';
/** A postal address from the wallet. Partial while the sheet is open (no street, no name). */
export interface ExpressAddress {
    name?: string;
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    /** ISO 3166-1 alpha-2. */
    country?: string;
}
/** Decimal amounts in the session's currency: `'12.50'`. */
export interface ExpressLineItem {
    label: string;
    amount: string;
    kind?: 'item' | 'subtotal' | 'tax' | 'discount' | 'shipping';
}
export interface ExpressShippingOption {
    id: string;
    label: string;
    amount: string;
    detail?: string;
}
/** The buyer, as the approved sheet collected them. */
export interface ExpressPayer {
    name?: string;
    email?: string;
    phone?: string;
    billingAddress?: ExpressAddress;
    shippingAddress?: ExpressAddress;
    shippingOption?: ExpressShippingOption;
}
/** What the shop's server answers for the cart (or the product) at an address. */
export interface ExpressQuote {
    total: {
        amount: string;
        label?: string;
    };
    lineItems: ExpressLineItem[];
    /** Empty when the items don't ship, or nothing ships to the address. */
    shippingOptions: ExpressShippingOption[];
}
/** The shop's server, as express checkout needs it. */
export interface ExpressShop {
    /**
     * Totals, and the shipping options at an address; with `shippingOptionId`, the totals with
     * that option. Without an address, at the shopper's current location. Reject with an Error
     * whose message can be shown in the sheet.
     */
    quote(input: {
        address?: ExpressAddress;
        shippingOptionId?: string;
    }): Promise<ExpressQuote>;
    /**
     * Create (or resume) the pending order from the payer, then set the session amount to the
     * order's exact total. Reject with an Error whose message can be shown in the sheet.
     */
    placeOrder(payer: ExpressPayer): Promise<PlacedOrder>;
}
export interface ExpressMountOptions {
    /** The session the buttons pay on (ps_…). */
    sessionId: string;
    clientSecret: string;
    /** CSS selector of the element the buttons go into. */
    container: string;
    locale?: string;
    shop: ExpressShop;
    /** What the sheet asks for. Shipping only when the items ship. */
    request: {
        shipping: boolean;
        email: boolean;
        phone: boolean;
    };
    /** The totals to open the sheet with, from the server. */
    quote: ExpressQuote;
    wallets?: ExpressWallet[];
    /** Called on each tap; a message means the buttons can't be used yet (no variation chosen). */
    blockedReason?: () => string | null;
    /** A message for the page: the sheet is closed, or the payment failed after it closed. */
    onError: (message: string) => void;
    redirect?: (url: string) => void;
    style?: SdkExpressOptions['style'];
    /**
     * "row" (the default): the buttons side by side, each at least 160px wide, so a narrow
     * container still stacks them. "column": one under the other, as the SDK draws them.
     */
    layout?: 'row' | 'column';
    /** Messages shown in the sheet. */
    i18n?: Partial<ExpressMessages>;
}
/** Narrower than this, a button wraps under the one before it. */
export declare const EXPRESS_BUTTON_MIN_WIDTH = "160px";
export interface ExpressMessages {
    noShipping: string;
    failed: string;
    orderFailed: string;
}
export interface ExpressButtons {
    /** The wallets that rendered; none when the browser, the session or the SDK has none. */
    ready: Promise<ExpressWallet[]>;
    /** New totals for the next sheet, for example after a quantity change. */
    update(quote: ExpressQuote): void;
    destroy(): void;
}
/** The slice of the SDK's `checkout.express()` used here . */
export interface SdkExpressOptions {
    container: string;
    wallets?: ExpressWallet[];
    request?: {
        shipping?: boolean;
        email?: boolean;
        phone?: boolean;
    };
    total?: {
        amount: string;
        label?: string;
    };
    lineItems?: ExpressLineItem[];
    onClick?: (context: {
        wallet: ExpressWallet;
    }) => void | boolean;
    onShippingAddressChange?: (address: ExpressAddress, context: {
        wallet: ExpressWallet;
    }) => Promise<{
        total: {
            amount: string;
            label?: string;
        };
        lineItems?: ExpressLineItem[];
        shippingOptions: ExpressShippingOption[];
    } | {
        error: {
            reason?: 'address_unserviceable' | 'address_invalid';
            message?: string;
        };
    }>;
    onShippingOptionChange?: (option: ExpressShippingOption, context: {
        wallet: ExpressWallet;
    }) => Promise<{
        total: {
            amount: string;
            label?: string;
        };
        lineItems?: ExpressLineItem[];
    } | void>;
    onCancel?: (context: {
        wallet: ExpressWallet;
    }) => void;
    style?: {
        height?: number;
        borderRadius?: number;
        applepay?: {
            buttonStyle?: 'black' | 'white' | 'white-outline';
            type?: string;
        };
        googlepay?: {
            buttonColor?: 'default' | 'black' | 'white';
            buttonType?: string;
        };
    };
}
export interface SdkExpress {
    ready: Promise<ExpressWallet[]>;
    update(update: {
        total?: {
            amount: string;
            label?: string;
        };
        lineItems?: ExpressLineItem[];
    }): void;
    destroy(): void;
}
/**
 * Renders the express buttons for one session. Renders nothing on an SDK without
 * `checkout.express()`, so the shop keeps working until the SDK ships it.
 *
 * On a checkout page, next to a payment form on the same session, the buttons pay through the
 * form's checkout, and their sheet's order comes from `shop.placeOrder`, never from the form.
 */
export declare function mountExpressButtons(pay: PayGlobal, options: ExpressMountOptions): ExpressButtons;
