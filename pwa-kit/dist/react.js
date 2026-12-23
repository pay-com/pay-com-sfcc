import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { createHeadlessCheckout, finishPayComReturn, mountHeadlessExpress } from './checkout';
const WALLETS = ['applepay', 'googlepay'];
let sequence = 0;
/** An element id for Pay.com's SDK, which takes a CSS selector (React's useId isn't one). */
function useContainerId(prefix) {
    const ref = useRef(null);
    if (ref.current === null) {
        sequence += 1;
        ref.current = `${prefix}-${sequence}`;
    }
    return ref.current;
}
/** The latest value, for callbacks that must not re-run effects. */
function useLatest(value) {
    const ref = useRef(value);
    ref.current = value;
    return ref;
}
/**
 * The basket to pay for. Shopper Orders deletes the basket it creates an order from, and the storefront's
 * basket query then has none, while the payment is still to come. So the basket an order took is held,
 * and with it the form or the buttons the shopper pays with, until the storefront has a basket again.
 */
function useHeldBasket(basketId, createOrder) {
    var _a;
    const latest = useLatest(createOrder);
    const taken = useRef(null);
    /** A payment runs: whatever the storefront's query says, nothing is taken off the page. */
    const paying = useRef(false);
    const place = useCallback(async (id) => {
        const before = taken.current;
        taken.current = id;
        paying.current = true;
        try {
            return await latest.current(id);
        }
        catch (error) {
            taken.current = before;
            paying.current = false;
            throw error;
        }
    }, [latest]);
    const held = taken.current !== null && (paying.current || !basketId);
    return { id: held ? ((_a = taken.current) !== null && _a !== void 0 ? _a : undefined) : basketId, taken, paying, createOrder: place };
}
/**
 * The Pay.com payment form on PWA Kit's checkout payment step, order first. Mounts card fields and the
 * method list (or the drop-in) on the basket's session once the basket exists (with its PAY_COM payment
 * instrument); `pay` is the Place order button. Every option is the one PAY_COM payment instrument.
 */
export function usePayComCheckout(options) {
    var _a, _b;
    const containerId = useContainerId('pay-com-checkout');
    const latest = useLatest(options);
    const checkout = useRef(null);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [form, setForm] = useState(null);
    const [offered, setOffered] = useState([]);
    const [selected, setSelected] = useState('card');
    const [method, setMethod] = useState({ type: 'card', name: (_b = (_a = options.names) === null || _a === void 0 ? void 0 : _a.card) !== null && _b !== void 0 ? _b : 'Card', wallet: false });
    const [generation, setGeneration] = useState(0);
    const { id: basketId, taken, paying, createOrder } = useHeldBasket(options.basketId, options.createOrder);
    const hasBasket = Boolean(basketId);
    useEffect(() => {
        // Another basket than the one the last order took: that order is over, the form starts again.
        if (basketId && taken.current !== null && basketId !== taken.current) {
            taken.current = null;
            setGeneration(count => count + 1);
        }
    }, [basketId, taken]);
    useEffect(() => {
        var _a;
        if (!hasBasket) {
            return undefined;
        }
        let live = true;
        const look = latest.current.fields;
        const current = createHeadlessCheckout({
            api: latest.current.api,
            basketId: () => latest.current.basketId,
            createOrder,
            onBasketBack: () => { var _a, _b; return (_b = (_a = latest.current).onBasketBack) === null || _b === void 0 ? void 0 : _b.call(_a); },
            container: `#${containerId}`,
            onPaid: orderNo => latest.current.onPaid(orderNo),
            onError: message => {
                paying.current = false;
                if (live) {
                    setError(message);
                }
            },
            ...(look !== false && {
                fields: {
                    ...look,
                    number: `#${containerId}-number`,
                    expiry: `#${containerId}-expiry`,
                    cvv: `#${containerId}-cvv`,
                    card: `#${containerId}-card`,
                    methods: `#${containerId}-methods`,
                    wallets: `#${containerId}-wallets`,
                    walletFor: (type) => `#${containerId}-wallet-${type}`,
                    methodFields: (_a = look === null || look === void 0 ? void 0 : look.methodFields) !== null && _a !== void 0 ? _a : `#${containerId}-method-fields`
                }
            }),
            onMethodChange: picked => live && setMethod(picked),
            ...(latest.current.names !== undefined && { names: latest.current.names }),
            ...(latest.current.locale !== undefined && { locale: latest.current.locale }),
            redirect: url => { var _a; return ((_a = latest.current.redirect) !== null && _a !== void 0 ? _a : ((to) => window.location.assign(to)))(url); }
        });
        checkout.current = current;
        setReady(false);
        setOffered([]);
        setSelected('card');
        current
            .mount()
            .then(async () => {
            if (!live) {
                return;
            }
            setReady(true);
            setForm(current.kind());
            const list = await current.paymentOptions();
            if (live) {
                setOffered(list);
            }
        })
            .catch((reason) => live && setError(reason instanceof Error ? reason.message : 'Pay.com is not available right now.'));
        return () => {
            live = false;
            current.destroy();
            if (checkout.current === current) {
                checkout.current = null;
            }
        };
    }, [hasBasket, generation, containerId, latest, createOrder, paying]);
    const pay = useCallback(async (input) => {
        const current = checkout.current;
        if (!current) {
            return null;
        }
        setBusy(true);
        setError(null);
        paying.current = true;
        try {
            const result = await current.pay(input);
            if (result.status === 'order_rejected' || result.status === 'payment_failed') {
                // Otherwise the browser is on its way to the return page or the confirmation.
                paying.current = false;
                setError(result.message);
            }
            return result;
        }
        finally {
            setBusy(false);
        }
    }, [paying]);
    const select = useCallback((type) => {
        const current = checkout.current;
        if (!current || !current.select(type)) {
            return false;
        }
        setSelected(type);
        return true;
    }, []);
    return { containerId, ready, busy, error, pay, form, options: offered, selected, select, method, walletPicked: method.wallet };
}
/**
 * Where usePayComCheckout's form renders: the method list, the card inputs (one Pay.com frame each, the
 * card never on the storefront's page), the picked wallet's button, and the drop-in on SDKs without card
 * fields. Each method its own option: render `checkout.options` as the payment step's choices and call
 * `checkout.select(type)`; the list shows for "other", a wallet's button for its option, and a method's
 * own inputs (a BLIK code, a bank) for its option. They have no name and no form: the storefront never
 * posts them, and their values go to Pay.com's SDK only.
 */
export function PayComPaymentForm(props) {
    const { checkout } = props;
    const id = checkout.containerId;
    const separate = checkout.options.length > 0;
    const labels = { number: 'Card number', expiry: 'Expiration date', cvv: 'Security code', ...props.labels };
    const field = (name) => createElement('div', { key: name, className: `pay-com-field pay-com-field--${name}` }, createElement('label', { htmlFor: `${id}-${name}`, className: ['pay-com-field__label', props.labelClassName].filter(Boolean).join(' ') }, labels[name]), createElement('div', { id: `${id}-${name}`, className: 'pay-com-field__input' }), createElement('div', { className: 'pay-com-field__error', 'data-pay-com-field-error': name, role: 'alert' }));
    return createElement('div', { className: props.className, 'data-pay-com': 'payment-form' }, 
    // Each method its own option: the list holds the rest, under "other" only.
    createElement('div', { key: 'methods', hidden: separate && checkout.selected !== 'other' }, createElement('div', { id: `${id}-methods` })), 
    // The picked option's own inputs: the checkout puts a box per option in it, before the form mounts.
    createElement('div', { key: 'method-fields', id: `${id}-method-fields`, className: 'pay-com-method-fields-host' }), 
    // commerce-checkout shows the card's inputs while the card is picked.
    createElement('div', { key: 'card', id: `${id}-card`, className: 'pay-com-card', hidden: true }, field('number'), createElement('div', { className: 'pay-com-card__row' }, field('expiry'), field('cvv'))), createElement('div', { key: 'wallets', id: `${id}-wallets`, className: 'pay-com-wallets' }), ...WALLETS.map(type => createElement('div', { key: `wallet-${type}`, id: `${id}-wallet-${type}`, className: 'pay-com-wallets', hidden: !(separate && checkout.selected === type) })), createElement('div', { key: 'dropin', id, 'data-pay-com': 'checkout' }));
}
/**
 * Apple Pay and Google Pay on the product page (a temporary basket), cart, mini-cart, or at the top of the
 * checkout above the shopper's details (scope "checkout"; the site's "Express checkout at the top of the
 * checkout page" preference): the sheet collects the details and the order comes from it.
 */
export function PayComExpressButtons(props) {
    const containerId = useContainerId('pay-com-express');
    const latest = useLatest(props);
    const { scope } = props;
    const { id: basketId, paying, createOrder } = useHeldBasket(props.basketId, props.createOrder);
    useEffect(() => {
        if (!basketId) {
            return undefined;
        }
        let live = true;
        let destroy = null;
        mountHeadlessExpress({
            api: latest.current.api,
            basketId,
            scope,
            createOrder,
            container: `#${containerId}`,
            onPaid: orderNo => latest.current.onPaid(orderNo),
            onError: message => {
                paying.current = false;
                latest.current.onError(message);
            },
            onBasketBack: () => { var _a, _b; return (_b = (_a = latest.current).onBasketBack) === null || _b === void 0 ? void 0 : _b.call(_a); },
            ...(latest.current.wallets !== undefined && { wallets: latest.current.wallets })
        }).then(buttons => {
            if (live) {
                destroy = () => buttons.destroy();
            }
            else {
                buttons.destroy();
            }
        }, 
        // No buttons: express isn't available for this basket. The page's own checkout still works.
        () => undefined);
        return () => {
            live = false;
            destroy === null || destroy === void 0 ? void 0 : destroy();
        };
    }, [basketId, scope, containerId, latest, createOrder, paying]);
    return createElement('div', { id: containerId, className: props.className, 'data-pay-com': 'express' });
}
/** The storefront's return page (the site preference pay_com_headless_return_url points at it). */
export function usePayComReturn(options) {
    const latest = useLatest(options);
    const [error, setError] = useState(null);
    const { token } = options;
    useEffect(() => {
        if (!token) {
            latest.current.onCart('We could not find your order. Please check your account or try again.');
            return;
        }
        finishPayComReturn({
            api: latest.current.api,
            token,
            onConfirm: (orderNo, message) => latest.current.onConfirm(orderNo, message),
            onPayment: message => latest.current.onPayment(message),
            onCart: message => latest.current.onCart(message)
        }).catch((reason) => setError(reason instanceof Error ? reason.message : 'Pay.com is not available right now.'));
    }, [token, latest]);
    return { error };
}
