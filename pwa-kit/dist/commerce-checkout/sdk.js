import { pageOf } from './page';
const loading = new Map();
/**
 * Loads the Pay.com JS SDK from Pay.com. The platform passes the URL (commerce-core's
 * Environment::sdkUrl(), overridable per shop), so the SDK itself is never bundled.
 */
export function loadPayComSdk(src, doc = document) {
    if (!src) {
        return Promise.reject(new Error('No Pay.com SDK URL is configured.'));
    }
    const existing = loading.get(src);
    if (existing) {
        return existing;
    }
    const promise = new Promise((resolve, reject) => {
        const win = doc.defaultView;
        if (win === null || win === void 0 ? void 0 : win.Pay) {
            resolve(win.Pay);
            return;
        }
        const script = doc.createElement('script');
        script.src = src;
        script.async = true;
        script.addEventListener('load', () => {
            var _a;
            const pay = (_a = doc.defaultView) === null || _a === void 0 ? void 0 : _a.Pay;
            if (pay) {
                resolve(pay);
            }
            else {
                reject(new Error('The Pay.com SDK loaded but did not define window.Pay.'));
            }
        });
        script.addEventListener('error', () => {
            loading.delete(src);
            reject(new Error('The Pay.com SDK could not be loaded.'));
        });
        doc.head.appendChild(script);
    });
    loading.set(src, promise);
    return promise;
}
/**
 * Whether the loaded SDK runs `beforePay`. It shipped with `checkout.express()`,
 * so an SDK that has one has the other. Older SDKs ignore
 * `beforePay` and only know the drop-in's `onValidateSession`.
 */
export function supportsBeforePay(checkout) {
    return typeof checkout.express === 'function';
}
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
export function mountUniversalForm(pay, options) {
    const parts = createCheckout(pay, options);
    return renderDropIn(parts, options.container);
}
export function createCheckout(pay, options) {
    var _a, _b;
    const attempts = createAttempts(options.onButtonOutcome);
    const legacy = options.onValidateSession;
    const hook = (_a = options.beforePay) !== null && _a !== void 0 ? _a : (legacy && (() => legacy().then(proceed => ({ proceed }))));
    // submit() and withSource() run only after payForOrder() placed the order and the server tied
    // the session to its exact total; anything else paying on this session is a button inside
    // the drop-in.
    const gate = (data) => {
        if (attempts.active() || !hook) {
            return Promise.resolve({ proceed: true });
        }
        return hook(data);
    };
    const saveCard = (_b = options.saveCard) !== null && _b !== void 0 ? _b : 'off';
    // The page's router answers the SDK: express buttons on the same page may pay this session too.
    const page = pageOf(pay);
    page.setRoute('form', { beforePay: gate, ...outcomeCallbacks(attempts) });
    const checkout = pay.com({ identifier: options.sessionId, internalSource: 'commerce_plugin' }).checkout({
        clientSecret: options.clientSecret,
        ...page.callbacks(),
        // The drop-in's own "save card" checkbox: only when the shopper may choose.
        ...(saveCard !== 'optional' && { toggles: { disableSetupFutureUsageCheckbox: true } }),
        ...(options.locale !== undefined && { locale: options.locale })
    });
    page.setFormCheckout(options.sessionId, checkout);
    return { checkout, attempts, hook, gate, saveCard, page };
}
/** Renders the Universal drop-in of `parts.checkout` into `container`. */
export function renderDropIn({ checkout, attempts, hook, gate, saveCard }, container) {
    checkout.universal({
        container,
        toggles: { submitButton: false, ...(saveCard === 'required' && { saveSourceForFutureUseDefaultChecked: true }) },
        // Both would run on an SDK that has beforePay, and place the order twice.
        ...(hook && !supportsBeforePay(checkout) && { onValidateSession: (data) => gate(data).then(d => d.proceed) })
    });
    return {
        submit() {
            return attempts.start(settle => {
                checkout.submit().then(payment => {
                    // The SDK's callbacks settle a payment first. A submit() that ends with no payment
                    // and no callback stopped before paying (the drop-in's own validation): free the form.
                    if (payment) {
                        settle(isPending(payment) ? { status: 'pending' } : { status: 'succeeded' });
                    }
                    else {
                        settle({ status: 'failed', message: 'Please check your payment details.', final: false });
                    }
                }, (error) => settle(failedOutcome(error)));
            });
        },
        withSource: source => savedSourceForm(checkout, attempts, source)
    };
}
/**
 * Pays saved payment methods on a session without rendering the drop-in, for a page that shows
 * a list of saved cards instead (the Checkout block's saved-card view). Create it when the list
 * shows, so the SDK is ready when the shopper pays.
 */
export function prepareSavedSourcePayment(pay, options) {
    const attempts = createAttempts();
    const page = pageOf(pay);
    page.setRoute('form', {
        // Only withSource() pays on this side, after payForOrder() placed the order.
        beforePay: () => Promise.resolve({ proceed: attempts.active() }),
        ...outcomeCallbacks(attempts)
    });
    const checkout = pay.com({ identifier: options.sessionId, internalSource: 'commerce_plugin' }).checkout({
        clientSecret: options.clientSecret,
        ...page.callbacks(),
        ...(options.locale !== undefined && { locale: options.locale })
    });
    page.setFormCheckout(options.sessionId, checkout);
    return { withSource: source => savedSourceForm(checkout, attempts, source) };
}
export function createAttempts(onUnclaimed) {
    let current = null;
    return {
        active: () => current !== null,
        finish(outcome) {
            const resolve = current;
            current = null;
            if (resolve) {
                resolve(outcome);
            }
            else {
                onUnclaimed === null || onUnclaimed === void 0 ? void 0 : onUnclaimed(outcome);
            }
        },
        start(run, deliver) {
            if (current) {
                return Promise.reject(new Error('A payment is already in progress.'));
            }
            return new Promise(resolve => {
                const own = (outcome) => (deliver ? deliver(outcome, resolve) : resolve(outcome));
                current = own;
                run(outcome => {
                    // Only this attempt: the SDK's callbacks may have settled it already.
                    if (current === own) {
                        current = null;
                        own(outcome);
                    }
                });
            });
        }
    };
}
export function outcomeCallbacks(attempts) {
    return {
        onSuccess: () => attempts.finish({ status: 'succeeded' }),
        onPending: () => attempts.finish({ status: 'pending' }),
        onFailure: error => {
            var _a, _b, _c;
            return attempts.finish({
                status: 'failed',
                message: error.message || 'The payment was not completed.',
                final: Boolean((_b = (_a = error.data) === null || _a === void 0 ? void 0 : _a['maxAttemptsReached']) !== null && _b !== void 0 ? _b : (_c = error.data) === null || _c === void 0 ? void 0 : _c['maxAttempts'])
            });
        }
    };
}
export function savedSourceForm(checkout, attempts, source) {
    return {
        submit() {
            return attempts.start(settle => {
                if (typeof checkout.pay !== 'function') {
                    settle({ status: 'failed', message: 'Saved cards are unavailable right now.', final: false });
                    return;
                }
                checkout.pay({ source }).then(payment => settle(isPending(payment) ? { status: 'pending' } : { status: 'succeeded' }), (error) => settle(failedOutcome(error)));
            });
        }
    };
}
export function isPending(payment) {
    // No payment object: an APM source redirected or will confirm later. The server decides.
    if (!payment || typeof payment !== 'object') {
        return true;
    }
    return payment.status === 'pending';
}
export function failedOutcome(error) {
    var _a;
    const data = error === null || error === void 0 ? void 0 : error.data;
    const message = error === null || error === void 0 ? void 0 : error.message;
    return {
        status: 'failed',
        message: typeof message === 'string' && message ? message : 'The payment was not completed.',
        final: Boolean((_a = data === null || data === void 0 ? void 0 : data['maxAttemptsReached']) !== null && _a !== void 0 ? _a : data === null || data === void 0 ? void 0 : data['maxAttempts'])
    };
}
