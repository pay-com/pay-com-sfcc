import { pageOf } from './page';
/** Narrower than this, a button wraps under the one before it. */
export const EXPRESS_BUTTON_MIN_WIDTH = '160px';
const DEFAULT_MESSAGES = {
    noShipping: 'We do not ship to this address.',
    failed: 'Your payment was not completed. Please try again.',
    orderFailed: 'Your order could not be placed. Please try again.'
};
const defaultRedirect = (url) => {
    window.location.assign(url);
};
const NONE = {
    ready: Promise.resolve([]),
    update: () => undefined,
    destroy: () => undefined
};
/**
 * Renders the express buttons for one session. Renders nothing on an SDK without
 * `checkout.express()`, so the shop keeps working until the SDK ships it.
 *
 * On a checkout page, next to a payment form on the same session, the buttons pay through the
 * form's checkout, and their sheet's order comes from `shop.placeOrder`, never from the form.
 */
export function mountExpressButtons(pay, options) {
    var _a, _b, _c;
    const messages = { ...DEFAULT_MESSAGES, ...options.i18n };
    const redirect = (_a = options.redirect) !== null && _a !== void 0 ? _a : defaultRedirect;
    let placed = null;
    let lastAddress;
    const done = () => {
        if (placed) {
            redirect(placed.returnUrl);
        }
    };
    const route = {
        // Paid or processing: either way the server checks Pay.com at the return URL.
        onSuccess: done,
        onPending: done,
        onFailure: error => options.onError(error.message || messages.failed),
        beforePay: async (data) => {
            // Only a sheet of these buttons, which collected the payer, places an order here.
            if (!(data === null || data === void 0 ? void 0 : data.express) || !data.payer) {
                return { proceed: false };
            }
            try {
                placed = await options.shop.placeOrder(data.payer);
                return { proceed: true };
            }
            catch (error) {
                placed = null;
                return { proceed: false, message: messageOf(error, messages.orderFailed) };
            }
        }
    };
    // On a page whose payment form pays the same session (a checkout page), the buttons go on the
    // form's checkout: a second checkout() would replace the form's settings, such as its "save
    // card" toggle. The page's router hands each payment to the side whose button started it.
    const page = pageOf(pay);
    const checkout = (_b = page.formCheckoutFor(options.sessionId)) !== null && _b !== void 0 ? _b : pay.com({ identifier: options.sessionId, internalSource: 'commerce_plugin' }).checkout({
        clientSecret: options.clientSecret,
        ...page.callbacks(),
        ...(options.locale !== undefined && { locale: options.locale })
    });
    if (typeof checkout.express !== 'function') {
        return NONE;
    }
    page.setRoute('express', route);
    const express = checkout.express({
        container: options.container,
        ...(options.wallets && { wallets: options.wallets }),
        request: options.request,
        total: options.quote.total,
        lineItems: options.quote.lineItems,
        ...(options.style && { style: options.style }),
        onClick: () => {
            var _a, _b;
            const reason = (_b = (_a = options.blockedReason) === null || _a === void 0 ? void 0 : _a.call(options)) !== null && _b !== void 0 ? _b : null;
            if (reason) {
                options.onError(reason);
                return false;
            }
            page.tapped('express');
            return undefined;
        },
        onShippingAddressChange: async (address) => {
            lastAddress = address;
            try {
                const quote = await options.shop.quote({ address });
                if (!quote.shippingOptions.length) {
                    return { error: { reason: 'address_unserviceable', message: messages.noShipping } };
                }
                return { total: quote.total, lineItems: quote.lineItems, shippingOptions: quote.shippingOptions };
            }
            catch (error) {
                return { error: { reason: 'address_unserviceable', message: messageOf(error, messages.noShipping) } };
            }
        },
        onShippingOptionChange: async (option) => {
            // A failed quote keeps the shown total; the SDK's final amount check still guards the payment.
            const quote = await options.shop.quote({
                ...(lastAddress && { address: lastAddress }),
                shippingOptionId: option.id
            });
            return { total: quote.total, lineItems: quote.lineItems };
        }
    });
    if (((_c = options.layout) !== null && _c !== void 0 ? _c : 'row') === 'row') {
        express.ready.then(wallets => wallets.length > 1 && inARow(options.container)).catch(() => undefined);
    }
    return {
        ready: express.ready,
        update: quote => express.update({ total: quote.total, lineItems: quote.lineItems }),
        destroy: () => {
            express.destroy();
            page.clearRoute('express', route);
        }
    };
}
/**
 * The SDK stacks its buttons in one wrapper (a column); this puts them side by side, wrapping
 * when the container is too narrow for both.
 */
function inARow(container) {
    var _a;
    const root = document.querySelector(container);
    const wrapper = (_a = root === null || root === void 0 ? void 0 : root.querySelector('[data-pay-com-express]')) !== null && _a !== void 0 ? _a : root === null || root === void 0 ? void 0 : root.firstElementChild;
    if (!wrapper) {
        return;
    }
    wrapper.style.flexDirection = 'row';
    wrapper.style.flexWrap = 'wrap';
    Array.from(wrapper.children).forEach(child => {
        if (child instanceof HTMLElement) {
            child.style.flex = `1 1 ${EXPRESS_BUTTON_MIN_WIDTH}`;
            child.style.minWidth = '0';
        }
    });
}
function messageOf(error, fallback) {
    return error instanceof Error && error.message ? error.message : fallback;
}
