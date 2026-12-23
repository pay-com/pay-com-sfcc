const defaultRedirect = (url) => {
    window.location.assign(url);
};
/**
 * Order first, then payment: the shop accepts the order before any money moves, and the
 * server, not this code, decides the order is paid.
 */
export async function payForOrder({ form, placeOrder, redirect = defaultRedirect }) {
    var _a;
    // Before the order: a form that can't pay (a method's inputs left empty) never leaves one pending.
    const check = (_a = form.validate) === null || _a === void 0 ? void 0 : _a.call(form);
    if (check && !check.valid) {
        return { status: 'order_rejected', message: check.message };
    }
    let order;
    try {
        order = await placeOrder();
    }
    catch (error) {
        return { status: 'order_rejected', message: messageOf(error) };
    }
    const outcome = await form.submit();
    if (outcome.status === 'failed') {
        return {
            status: 'payment_failed',
            orderId: order.orderId,
            message: outcome.message,
            final: outcome.final
        };
    }
    // Succeeded or pending (for example ACH): either way the server checks the API at the
    // return URL. The browser never marks anything as paid.
    redirect(order.returnUrl);
    return { status: 'redirected', orderId: order.orderId, returnUrl: order.returnUrl };
}
/**
 * The SDK's `beforePay` for payments the drop-in starts by itself: wallet and APM buttons
 * inside it pay on their own click, so they must run the same placeOrder step first.
 * Concurrent calls share one placeOrder request. A rejected order stops the payment before
 * any money moves; `onRejected` gets the message to show, because the drop-in does not.
 */
export function createBeforePay(placeOrder, onRejected, onPlaced) {
    let inFlight = null;
    return () => {
        if (!inFlight) {
            inFlight = placeOrder()
                .then(order => {
                onPlaced === null || onPlaced === void 0 ? void 0 : onPlaced(order);
                return { proceed: true };
            })
                .catch((error) => {
                const message = messageOf(error);
                onRejected(message);
                return { proceed: false, message };
            })
                .finally(() => {
                inFlight = null;
            });
        }
        return inFlight;
    };
}
/**
 * @deprecated Use createBeforePay(). The same hook as a boolean, for SDKs without
 * `beforePay`, which only know `onValidateSession`. mountUniversalForm() picks
 * the right one by itself.
 */
export function createSessionValidator(placeOrder, onRejected, onPlaced) {
    const hook = createBeforePay(placeOrder, onRejected, onPlaced);
    return () => hook().then(decision => decision.proceed);
}
function messageOf(error) {
    if (error instanceof Error && error.message) {
        return error.message;
    }
    return 'Your order could not be placed. Please check your details and try again.';
}
