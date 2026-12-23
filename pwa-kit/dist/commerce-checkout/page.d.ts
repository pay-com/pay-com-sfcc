import type { ExpressPayer } from './express';
import type { BeforePayData, BeforePayDecision } from './order-first';
import type { PayGlobal, SdkCheckout, SdkCheckoutOptions } from './sdk';
/**
 * The page's Pay.com checkout, as the SDK sees it: there is one. The SDK keeps one set of
 * callbacks per page, so each checkout() replaces the previous one's onSuccess, onPending,
 * onFailure and beforePay, while buttons made on an earlier checkout of the same session keep
 * paying it.
 *
 * A checkout page can hold two things that pay one session: the payment form (Place order, and
 * the form's own wallet and APM buttons, which pay with the details the shopper typed) and
 * express checkout buttons (whose sheet collects the shopper's details, and whose order comes
 * from the sheet). So every checkout made by this package answers through its SDK's router,
 * which hands each payment to the side that started it, whichever checkout() came last.
 */
export type PageSide = 'form' | 'express';
export type PageBeforePayData = BeforePayData & {
    payer?: ExpressPayer;
};
/** One side's answers to the SDK. */
export interface PageRoute {
    beforePay(data?: PageBeforePayData): Promise<BeforePayDecision>;
    onSuccess(payment: Record<string, unknown>): void;
    onPending(payment: Record<string, unknown>): void;
    onFailure(error: {
        message: string;
        data?: Record<string, unknown>;
    }): void;
}
export interface Page {
    /** The form's side, or the express buttons' side. The last one of each side wins. */
    setRoute(side: PageSide, route: PageRoute): void;
    /** Forget `route`, if it is still its side's. */
    clearRoute(side: PageSide, route: PageRoute): void;
    /** The payment form's checkout, so express buttons on the same session don't make a second one. */
    setFormCheckout(sessionId: string, checkout: SdkCheckout): void;
    formCheckoutFor(sessionId: string): SdkCheckout | null;
    /**
     * A wallet button of `side` was tapped. Its sheet's payment is that side's: call it from the
     * button's onClick, which the SDK runs on every tap, before the sheet opens.
     */
    tapped(side: PageSide): void;
    /** What every checkout() on this SDK is given. */
    callbacks(): Required<Pick<SdkCheckoutOptions, 'beforePay' | 'onSuccess' | 'onPending' | 'onFailure'>>;
}
export declare function pageOf(pay: PayGlobal): Page;
