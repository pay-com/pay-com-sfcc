import { availablePaymentMethods, createBeforePay, loadPayComSdk, mountExpressButtons, mountPaymentFields, mountUniversalForm, offeredOptions, payForOrder } from './commerce-checkout/index.js';
import { PayComApiError } from './api';
const WALLETS = ['applepay', 'googlepay'];
const OTHER = 'other';
/** Answers about an order that can't be paid any more. */
const CLOSED = ['order-closed', 'order-not-found'];
/** The box in `methodFields` for each option's own inputs: data-pay-com-method-fields-for="<type>". */
const BOX = 'data-pay-com-method-fields-for';
/**
 * A box per option that may need inputs of its own (not the card's or a wallet's), in the storefront's
 * element, before the form mounts: commerce-checkout draws a method's inputs only where its box already is.
 */
function methodBoxes(host, types) {
    const boxes = new Map();
    const element = host ? document.querySelector(host) : null;
    if (!element) {
        return boxes;
    }
    element.textContent = '';
    const base = element.id || 'pay-com-method-fields';
    types
        .filter(type => /^[a-z0-9_]{1,40}$/.test(type) && type !== 'card' && type !== OTHER && !WALLETS.includes(type))
        .forEach(type => {
        const box = document.createElement('div');
        box.id = `${base}-${type}`;
        box.className = 'pay-com-method-fields-box';
        box.setAttribute(BOX, type);
        box.hidden = true;
        element.append(box);
        boxes.set(type, box);
    });
    return boxes;
}
/** The box look the method inputs copy from the storefront's own input (inheritStyleFrom), as the card boxes do. */
const LOOK = [
    'background-color',
    'color',
    'font-family',
    'font-size',
    'line-height',
    ...['top', 'right', 'bottom', 'left'].flatMap(side => [`border-${side}-width`, `border-${side}-style`, `border-${side}-color`, `padding-${side}`]),
    ...['top-left', 'top-right', 'bottom-right', 'bottom-left'].map(corner => `border-${corner}-radius`)
];
function matchInputs(root, from) {
    let sample = null;
    try {
        sample = from ? document.querySelector(from) : null;
    }
    catch {
        return;
    }
    if (!(sample instanceof HTMLElement)) {
        return;
    }
    const computed = window.getComputedStyle(sample);
    const height = sample.offsetHeight;
    root.querySelectorAll('.pay-com-method-field__input, .pay-com-method-field__select').forEach(input => {
        LOOK.forEach(property => {
            const value = computed.getPropertyValue(property);
            if (value) {
                input.style.setProperty(property, value);
            }
        });
        input.style.setProperty('box-sizing', 'border-box');
        input.style.setProperty('width', '100%');
        if (height > 0) {
            input.style.setProperty('height', `${height}px`);
        }
    });
}
class AlreadyPaid extends Error {
    constructor(orderNo) {
        super('This order is already paid.');
        this.orderNo = orderNo;
    }
}
const defaultRedirect = (url) => {
    window.location.assign(url);
};
export function createHeadlessCheckout(options) {
    var _a, _b, _c, _d, _e, _f, _g;
    const loadSdk = (_a = options.loadSdk) !== null && _a !== void 0 ? _a : ((src) => loadPayComSdk(src));
    const redirect = (_b = options.redirect) !== null && _b !== void 0 ? _b : defaultRedirect;
    let mounted = null;
    let picked = 'card';
    let current = { type: 'card', name: (_d = (_c = options.names) === null || _c === void 0 ? void 0 : _c.card) !== null && _d !== void 0 ? _d : 'Card', wallet: false };
    const walletMessage = (_g = (_f = (_e = options.fields) === null || _e === void 0 ? void 0 : _e.messages) === null || _f === void 0 ? void 0 : _f.walletButton) !== null && _g !== void 0 ? _g : 'Use the {name} button to pay.';
    let orderNo = null;
    // The basket the order was made from. Shopper Orders deletes it, and the storefront's query then has
    // none, but the server keeps the session under its id.
    let orderedBasket = null;
    let savedCardId;
    let placed = null;
    let destroyed = false;
    // Each option's box for its own inputs (each method its own option): only the picked one's shows.
    let boxes = new Map();
    function showBox() {
        boxes.forEach((box, type) => {
            box.hidden = type !== picked;
        });
    }
    function basketId() {
        var _a;
        const id = (_a = options.basketId()) !== null && _a !== void 0 ? _a : orderedBasket;
        if (!id) {
            throw new Error('Your basket is no longer available. Please reload the page.');
        }
        return id;
    }
    async function mountOn(session) {
        var _a, _b;
        const pay = await loadSdk(session.sdkUrl);
        if (destroyed) {
            return session;
        }
        const element = document.querySelector(options.container);
        if (element) {
            element.innerHTML = '';
        }
        const common = {
            sessionId: session.sessionId,
            clientSecret: session.clientSecret,
            saveCard: session.saveCard,
            ...(options.locale !== undefined && { locale: options.locale }),
            // Wallet and APM buttons pay on their own tap: they place the order first.
            beforePay: createBeforePay(placeOrder, message => { var _a; return (_a = options.onError) === null || _a === void 0 ? void 0 : _a.call(options, message); }),
            onButtonOutcome: (outcome) => buttonOutcome(outcome)
        };
        const fields = options.fields;
        const settings = session.options;
        let form;
        if (fields && (settings === null || settings === void 0 ? void 0 : settings.form) === 'fields' && document.querySelector(fields.number)) {
            const separate = settings.layout === 'separate';
            [fields.number, fields.expiry, fields.cvv, fields.methods, fields.wallets].forEach(selector => {
                const target = document.querySelector(selector);
                if (target) {
                    target.textContent = '';
                }
            });
            boxes = separate ? methodBoxes(fields.methodFields, settings.types) : new Map();
            form = await mountPaymentFields(pay, {
                ...common,
                inputs: { number: fields.number, expiry: fields.expiry, cvv: fields.cvv },
                card: fields.card,
                methods: fields.methods,
                dropIn: options.container,
                ...(fields.inheritStyleFrom !== undefined && { inheritStyleFrom: fields.inheritStyleFrom }),
                ...(fields.fieldStyle !== undefined && { fieldStyle: fields.fieldStyle }),
                ...(fields.placeholders !== undefined && { placeholders: fields.placeholders }),
                ...(fields.onFieldState !== undefined && { onFieldState: fields.onFieldState }),
                ...(fields.logos !== undefined && { logos: fields.logos }),
                ...(fields.messages !== undefined && { messages: fields.messages }),
                ...(fields.methodFieldClasses !== undefined && { methodFieldClasses: fields.methodFieldClasses }),
                ...(fields.prefill !== undefined && { prefill: fields.prefill }),
                ...(separate && {
                    separate: ['card', ...settings.types],
                    methodFieldsFor: (type) => (boxes.has(type) ? `#${boxes.get(type).id}` : '')
                }),
                ...(settings.walletsInList && {
                    wallets: {
                        container: fields.wallets,
                        total: session.amount,
                        inList: true,
                        ...(separate && fields.walletFor && { containerFor: fields.walletFor })
                    }
                }),
                initialMethod: picked,
                onMethodChange: method => {
                    var _a;
                    current = method;
                    (_a = options.onMethodChange) === null || _a === void 0 ? void 0 : _a.call(options, method);
                }
            });
            if (!destroyed) {
                // A method's own inputs look like the storefront's (Chakra's styles are its own, not classes to reuse).
                ;
                [fields.methodFields, fields.methods].forEach(selector => {
                    const root = selector ? document.querySelector(selector) : null;
                    if (root) {
                        matchInputs(root, fields.inheritStyleFrom);
                    }
                });
                showBox();
            }
        }
        else {
            form = mountUniversalForm(pay, { ...common, container: options.container });
            current = { type: 'card', name: (_b = (_a = options.names) === null || _a === void 0 ? void 0 : _a.card) !== null && _b !== void 0 ? _b : 'Card', wallet: false };
        }
        if (destroyed) {
            return session;
        }
        mounted = { session, form, pay };
        return session;
    }
    function kindOf(form) {
        return 'kind' in form && form.kind === 'fields' ? 'fields' : 'dropin';
    }
    function buttonOutcome(outcome) {
        var _a;
        if (outcome.status === 'failed') {
            (_a = options.onError) === null || _a === void 0 ? void 0 : _a.call(options, outcome.message);
        }
        else if (placed) {
            redirect(placed.returnUrl);
        }
    }
    async function placeOrder() {
        var _a, _b;
        if (!mounted) {
            throw new Error('The payment form is still loading.');
        }
        const again = orderNo !== null;
        if (!orderNo) {
            const basket = basketId();
            orderNo = (await options.createOrder(basket)).orderNo;
            orderedBasket = basket;
        }
        let attached;
        try {
            attached = await options.api.attachOrder(orderNo, {
                ...(orderedBasket !== null && { basketId: orderedBasket }),
                sessionId: mounted.session.sessionId,
                ...(savedCardId !== undefined && { savedCardId })
            });
        }
        catch (error) {
            // Any other error leaves open what became of the order: the next try asks about the same one.
            if (error instanceof PayComApiError && CLOSED.includes(error.type)) {
                orderNo = null;
                (_a = options.onBasketBack) === null || _a === void 0 ? void 0 : _a.call(options);
                if (again) {
                    // It was failed since the last try, and the basket is back: a new order.
                    return placeOrder();
                }
            }
            throw error;
        }
        if (attached.paid) {
            orderNo = null;
            throw new AlreadyPaid(attached.orderNo);
        }
        if (attached.remount && attached.clientSecret && attached.sdkUrl && attached.saveCard && attached.amount && attached.currency) {
            const settings = mounted.session.options;
            await mountOn({
                sessionId: attached.sessionId,
                clientSecret: attached.clientSecret,
                saveCard: attached.saveCard,
                amount: attached.amount,
                currency: attached.currency,
                sdkUrl: attached.sdkUrl,
                ...(settings !== undefined && { options: settings })
            });
            throw new Error((_b = attached.message) !== null && _b !== void 0 ? _b : 'Please enter your payment details again, then place the order.');
        }
        placed = { orderId: attached.orderNo, returnUrl: attached.returnUrl, ...(attached.source !== undefined && { source: attached.source }) };
        return placed;
    }
    return {
        async mount() {
            return mountOn(await options.api.basketSession(basketId()));
        },
        async pay(input) {
            if (current.wallet) {
                // Place order should not show: the wallet's own button pays. No order is created.
                return { status: 'order_rejected', message: walletMessage.replace('{name}', current.name) };
            }
            // Saved cards are the card's: another option never pays one.
            savedCardId = picked === 'card' ? input === null || input === void 0 ? void 0 : input.savedCardId : undefined;
            placed = null;
            let paidAlready = null;
            const form = {
                // Before Shopper Orders creates the order: the picked method's own inputs are right (a BLIK code).
                validate() {
                    var _a, _b, _c;
                    return (_c = (_b = mounted === null || mounted === void 0 ? void 0 : (_a = mounted.form).validate) === null || _b === void 0 ? void 0 : _b.call(_a)) !== null && _c !== void 0 ? _c : { valid: true };
                },
                submit() {
                    if (!mounted || !placed) {
                        return Promise.resolve({ status: 'failed', message: 'The payment form is still loading.', final: false });
                    }
                    return (placed.source ? mounted.form.withSource(placed.source) : mounted.form).submit();
                }
            };
            const result = await payForOrder({
                form,
                placeOrder: () => placeOrder().catch((error) => {
                    if (error instanceof AlreadyPaid) {
                        paidAlready = error.orderNo;
                    }
                    throw error;
                }),
                redirect
            });
            if (paidAlready !== null) {
                options.onPaid(paidAlready);
                return { status: 'paid', orderId: paidAlready };
            }
            return result;
        },
        orderNo: () => orderNo,
        kind: () => (mounted ? kindOf(mounted.form) : null),
        async paymentOptions() {
            var _a;
            const settings = mounted === null || mounted === void 0 ? void 0 : mounted.session.options;
            if (!mounted || !settings || settings.layout !== 'separate') {
                return [];
            }
            const { session, form } = mounted;
            const methods = kindOf(form) === 'fields'
                ? await availablePaymentMethods(mounted.pay, {
                    sessionId: session.sessionId,
                    clientSecret: session.clientSecret,
                    ...(options.locale !== undefined && { locale: options.locale }),
                    ...(((_a = options.fields) === null || _a === void 0 ? void 0 : _a.logos) !== undefined && { logos: options.fields.logos }),
                    ...(settings.walletsInList && { wallets: { total: session.amount } })
                }).catch(() => null)
                : null;
            const offered = offeredOptions(methods, ['card', ...settings.types]);
            // A method that needs inputs of its own needs its box, in `methodFields`.
            const reachable = (type) => { var _a, _b; return !((_b = (_a = offered.methods.get(type)) === null || _a === void 0 ? void 0 : _a.fields) === null || _b === void 0 ? void 0 : _b.length) || boxes.has(type); };
            return ['card', ...settings.types, OTHER]
                .filter(type => offered.types.has(type) && reachable(type))
                .map(type => {
                var _a, _b, _c, _d, _e;
                const method = offered.methods.get(type);
                const name = type === 'card' ? (_b = (_a = options.names) === null || _a === void 0 ? void 0 : _a.card) !== null && _b !== void 0 ? _b : 'Card' : type === OTHER ? (_d = (_c = options.names) === null || _c === void 0 ? void 0 : _c.other) !== null && _d !== void 0 ? _d : 'Other payment methods' : (_e = method === null || method === void 0 ? void 0 : method.name) !== null && _e !== void 0 ? _e : type;
                return {
                    type,
                    name,
                    wallet: WALLETS.includes(type),
                    leaves: Boolean(method === null || method === void 0 ? void 0 : method.leaves),
                    ...((method === null || method === void 0 ? void 0 : method.logo) !== undefined && { logo: method.logo })
                };
            });
        },
        select(type) {
            if (!mounted) {
                picked = type;
                return true;
            }
            const form = mounted.form;
            const ok = 'select' in form ? form.select(type) : type === 'card';
            if (ok) {
                picked = type;
                showBox();
            }
            return ok;
        },
        method: () => current,
        destroy() {
            destroyed = true;
            mounted = null;
        }
    };
}
/**
 * Apple Pay and Google Pay buttons on the product page (a temporary basket), cart, mini-cart, or at the
 * top of the checkout (scope "checkout": the basket's own session, next to the payment form). Once
 * the sheet is approved: the payer fills the basket, Shopper Orders creates the order, and the Custom
 * API ties the buttons' own session to it (express: an order on another session fails, unpaid).
 *
 * After a declined payment that order has the basket. The buttons mount again: the server fails the
 * order, and the basket it gives back takes the next try, maybe with another address.
 */
export async function mountHeadlessExpress(options) {
    let current = null;
    let destroyed = false;
    async function mount(basketId, declined) {
        var _a;
        const { api, scope } = options;
        if (declined === undefined) {
            const [session, quote] = await Promise.all([api.basketSession(basketId), api.expressQuote(basketId, { scope })]);
            return expressOn(options, basketId, session, quote, orderNo => again(basketId, orderNo));
        }
        const session = await api.basketSession(basketId, { orderNo: declined });
        const basket = (_a = session.basketId) !== null && _a !== void 0 ? _a : basketId;
        const quote = await api.expressQuote(basket, { scope });
        return expressOn(options, basket, session, quote, orderNo => again(basket, orderNo));
    }
    function again(basketId, orderNo) {
        current === null || current === void 0 ? void 0 : current.destroy();
        current = null;
        mount(basketId, orderNo)
            .then(buttons => {
            if (destroyed) {
                buttons.destroy();
            }
            else {
                current = buttons;
            }
        })
            // The basket didn't come back, or the payment went through after all: no buttons, and why.
            .catch((error) => !destroyed && options.onError(error instanceof Error ? error.message : 'Pay.com is not available right now.'))
            .finally(() => { var _a; return !destroyed && ((_a = options.onBasketBack) === null || _a === void 0 ? void 0 : _a.call(options)); });
    }
    const first = await mount(options.basketId);
    current = first;
    return {
        ready: first.ready,
        update: quote => current === null || current === void 0 ? void 0 : current.update(quote),
        destroy: () => {
            destroyed = true;
            current === null || current === void 0 ? void 0 : current.destroy();
            current = null;
        }
    };
}
/** One mount of the buttons. onOrderLost: a try's order can't be paid on them; it has the basket. */
async function expressOn(options, basketId, session, quote, onOrderLost) {
    var _a;
    const { api, scope } = options;
    let ordered = null;
    // After this turn: the SDK still closes its sheet with what it just told the page.
    const lost = () => {
        if (ordered !== null) {
            const orderNo = ordered;
            ordered = null;
            setTimeout(() => onOrderLost(orderNo), 0);
        }
    };
    const pay = await ((_a = options.loadSdk) !== null && _a !== void 0 ? _a : ((src) => loadPayComSdk(src)))(session.sdkUrl);
    return mountExpressButtons(pay, {
        sessionId: session.sessionId,
        clientSecret: session.clientSecret,
        container: options.container,
        request: quote.request,
        quote,
        onError: message => {
            options.onError(message);
            lost();
        },
        ...(options.wallets !== undefined && { wallets: options.wallets }),
        ...(options.style !== undefined && { style: options.style }),
        ...(options.locale !== undefined && { locale: options.locale }),
        ...(options.redirect !== undefined && { redirect: options.redirect }),
        shop: {
            quote: input => api.expressQuote(basketId, { scope, ...input }),
            async placeOrder(payer) {
                await api.expressPayer(basketId, payer);
                const { orderNo } = await options.createOrder(basketId);
                ordered = orderNo;
                const attached = await api.attachOrder(orderNo, { basketId, sessionId: session.sessionId, express: true }).catch((error) => {
                    lost();
                    throw error;
                });
                if (attached.paid) {
                    ordered = null;
                    options.onPaid(attached.orderNo);
                    throw new Error('This order is already paid.');
                }
                return { orderId: attached.orderNo, returnUrl: attached.returnUrl };
            }
        }
    });
}
/**
 * The storefront's return page: hands the token to the server and follows its decision, waiting while
 * the payment is still open (the server gives up after a few rounds and fails the order).
 */
export async function finishPayComReturn(options) {
    var _a, _b, _c, _d;
    const sleep = (_a = options.sleep) !== null && _a !== void 0 ? _a : ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    let round = 0;
    for (;;) {
        let answer;
        try {
            answer = await options.api.finishReturn(options.token, round);
        }
        catch (error) {
            if (error instanceof PayComApiError && error.status >= 500 && round < 10) {
                round += 1;
                await sleep(2000);
                continue;
            }
            throw error;
        }
        if (answer.action === 'confirm' && answer.orderNo) {
            options.onConfirm(answer.orderNo, answer.message);
            return;
        }
        if (answer.action === 'wait') {
            round = (_b = answer.round) !== null && _b !== void 0 ? _b : round + 1;
            await sleep((_c = answer.retryAfterMs) !== null && _c !== void 0 ? _c : 2000);
            continue;
        }
        const message = (_d = answer.message) !== null && _d !== void 0 ? _d : 'Your payment was not completed. Please try again.';
        if (answer.action === 'payment') {
            options.onPayment(message);
        }
        else {
            options.onCart(message);
        }
        return;
    }
}
