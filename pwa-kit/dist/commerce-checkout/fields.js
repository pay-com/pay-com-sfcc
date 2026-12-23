import { createCheckout, failedOutcome, isPending, renderDropIn, savedSourceForm } from './sdk';
import { logoUrl } from './logos';
import { DEFAULT_FIELD_MESSAGES, methodFields, renderMethodFields } from './method-fields';
import { pageOf } from './page';
/** select(): the method picked in the list of the methods without an option of their own. */
export const OTHER_METHODS = 'other';
/** What a card input's container copies from the shop's input, so its box looks the same. */
const BOX_PROPERTIES = ['top', 'right', 'bottom', 'left']
    .flatMap(side => [`border-${side}-width`, `border-${side}-style`, `border-${side}-color`])
    .concat(['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius', 'background-color']);
const DEFAULT_MESSAGES = {
    ...DEFAULT_FIELD_MESSAGES,
    card: 'Card',
    redirectNotice: 'You will pay on the {name} site and then come back here.',
    number: 'Card number',
    expiry: 'Expiration date',
    cvv: 'Security code',
    name: 'Name on card',
    walletButton: 'Use the {name} button to pay.'
};
/** How long a page that should be leaving for a provider waits before giving up on it. */
export const LEAVE_GRACE_MS = 15000;
const DETECT_TIMEOUT_MS = 10000;
/** Wallets need the shopper's tap to open their sheet: they get buttons of their own (`wallets`). */
const WALLETS = ['applepay', 'googlepay'];
/** Brand names, when the SDK gives none. */
const WALLET_NAMES = { applepay: 'Apple Pay', googlepay: 'Google Pay' };
const isWallet = (type) => WALLETS.includes(type);
const FIELD_NAMES = ['number', 'expiry', 'cvv', 'name'];
/**
 * Whether the SDK has secure fields and payment by method. Its
 * getPaymentMethods() is the one that says where each method takes the shopper (`redirectMode`);
 * the released SDK's does not, and its fields() would render the card inputs on the shop's page.
 */
export function supportsSecureFields(checkout, methods) {
    return (typeof checkout.fields === 'function' &&
        typeof checkout.pay === 'function' &&
        Array.isArray(methods) &&
        methods.some(method => typeof (method === null || method === void 0 ? void 0 : method.redirectMode) === 'string'));
}
/**
 * The methods the shop's own list can pay: the card, and the others, with the inputs they need (a
 * bank, a code) drawn by mountPaymentFields(). A method with an input this page can't draw is left
 * out: the drop-in shows it. Wallets only with `wallets` (their sheet opens inside the tap on their
 * own button, so they pay with that button, never with the shop's Place order).
 */
export function listableMethods(methods, { wallets = false } = {}) {
    const seen = new Set();
    return methods.filter(method => {
        const type = method === null || method === void 0 ? void 0 : method.paymentMethodType;
        if (typeof type !== 'string' || type === '' || seen.has(type) || (isWallet(type) && !wallets)) {
            return false;
        }
        if (type !== 'card' && methodFields(method.fields) === null) {
            return false;
        }
        seen.add(type);
        return true;
    });
}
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
export async function mountPaymentFields(pay, options) {
    var _a, _b;
    const parts = createCheckout(pay, options);
    const found = await discover(parts.checkout, (_a = options.timeoutMs) !== null && _a !== void 0 ? _a : DETECT_TIMEOUT_MS);
    const listed = found ? listableMethods(found, { wallets: Boolean((_b = options.wallets) === null || _b === void 0 ? void 0 : _b.inList) }) : [];
    // The wallets alone can't be the whole list: a browser without them would have nothing.
    if (!listed.some(method => !isWallet(method.paymentMethodType))) {
        return dropIn(parts, options);
    }
    return secureFields(parts, options, listed);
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
export async function availablePaymentMethods(pay, options) {
    var _a;
    const page = pageOf(pay);
    let checkout = page.formCheckoutFor(options.sessionId);
    if (!checkout) {
        checkout = pay.com({ identifier: options.sessionId, internalSource: 'commerce_plugin' }).checkout({
            clientSecret: options.clientSecret,
            ...page.callbacks(),
            ...(options.locale !== undefined && { locale: options.locale })
        });
        page.setFormCheckout(options.sessionId, checkout);
    }
    const timeoutMs = (_a = options.timeoutMs) !== null && _a !== void 0 ? _a : DETECT_TIMEOUT_MS;
    const found = await discover(checkout, timeoutMs);
    if (!found) {
        return null;
    }
    const listed = listableMethods(found, { wallets: Boolean(options.wallets) });
    const types = listed.filter(method => isWallet(method.paymentMethodType)).map(method => method.paymentMethodType);
    const shown = options.wallets && types.length > 0 ? await probeWallets(checkout, types, options.wallets, timeoutMs) : [];
    return listed
        .filter(method => !isWallet(method.paymentMethodType) || shown.includes(method.paymentMethodType))
        .map(method => ({
        type: method.paymentMethodType,
        name: nameOf(method, DEFAULT_MESSAGES),
        wallet: isWallet(method.paymentMethodType),
        leaves: method.redirectMode === 'new_tab' || method.redirectMode === 'top',
        ...(typeof method.icon === 'string' && method.icon !== '' && { icon: method.icon }),
        ...withLogo(options.logos, method),
        ...withFields(method)
    }));
}
function withFields(method) {
    var _a;
    const fields = method.paymentMethodType === 'card' ? [] : ((_a = methodFields(method.fields)) !== null && _a !== void 0 ? _a : []);
    return fields.length > 0 ? { fields } : {};
}
function withLogo(logos, method) {
    const logo = logoUrl(logos, method.paymentMethodType, typeof method.icon === 'string' ? method.icon : undefined);
    return logo ? { logo } : {};
}
let probes = 0;
/** The wallets whose button renders in this browser, in a container no one sees. */
async function probeWallets(checkout, types, wallets, timeoutMs) {
    if (typeof checkout.express !== 'function' || typeof document === 'undefined') {
        return [];
    }
    const holder = document.createElement('div');
    holder.id = `pay-com-wallet-probe-${++probes}`;
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:absolute;left:-10000px;top:0;width:300px;height:60px;overflow:hidden;';
    document.body.append(holder);
    let timer;
    let buttons;
    try {
        buttons = checkout.express({
            container: `#${holder.id}`,
            wallets: types,
            request: { shipping: false, email: false, phone: false },
            total: { amount: wallets.total, ...(wallets.label && { label: wallets.label }) }
        });
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve([]), timeoutMs);
        });
        const shown = await Promise.race([buttons.ready.then(list => list), timeout]);
        return types.filter(type => shown.includes(type));
    }
    catch {
        return [];
    }
    finally {
        clearTimeout(timer);
        buttons === null || buttons === void 0 ? void 0 : buttons.destroy();
        holder.remove();
    }
}
async function discover(checkout, timeoutMs) {
    if (typeof checkout.getPaymentMethods !== 'function' || typeof checkout.fields !== 'function') {
        return null;
    }
    let timer;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
        const methods = await Promise.race([checkout.getPaymentMethods(), timeout]);
        return supportsSecureFields(checkout, methods) ? methods : null;
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
function dropIn(parts, options) {
    setHidden(options.methods, true);
    setHidden(options.card, true);
    setHidden(options.dropIn, false);
    if (options.wallets) {
        setHidden(options.wallets.container, true);
    }
    const form = renderDropIn(parts, options.dropIn);
    return {
        ...form,
        kind: 'dropin',
        method: () => 'card',
        updateTotal: () => undefined,
        select: type => type === 'card',
        validate: () => ({ valid: true })
    };
}
/**
 * The wallets, on the checkout that holds the card fields: one page can't hold two Pay.com
 * checkouts. The sheet asks for nothing: the checkout form has the address, and the order is
 * placed from it before the wallet pays.
 */
function mountWallets(checkout, page, wallets) {
    if (typeof checkout.express !== 'function') {
        setHidden(wallets.container, true);
        return () => undefined;
    }
    const total = (amount) => ({ amount, ...(wallets.label && { label: wallets.label }) });
    const buttons = checkout.express({
        container: wallets.container,
        request: { shipping: false, email: false, phone: false },
        total: total(wallets.total),
        // The form's payment, even next to express checkout buttons on the same page.
        onClick: () => {
            page.tapped('form');
            return undefined;
        }
    });
    buttons.ready.then(shown => setHidden(wallets.container, shown.length === 0), () => setHidden(wallets.container, true));
    return amount => buttons.update({ total: total(amount) });
}
/**
 * One button per listed wallet, each in a holder of its own inside `container`, shown while its
 * method is picked. `onShown` runs for each wallet that rendered: the browser can pay with it.
 */
function mountWalletRows(checkout, page, wallets, types, onShown) {
    const own = wallets.containerFor;
    const root = document.querySelector(wallets.container);
    if ((!own && !root) || typeof checkout.express !== 'function' || types.length === 0) {
        return () => undefined;
    }
    if (root && !own) {
        root.textContent = '';
    }
    const total = (amount) => ({ amount, ...(wallets.label && { label: wallets.label }) });
    const containerOf = (type) => {
        if (own) {
            // The wallet's own option: the shop shows and hides it.
            const selector = own(type);
            const element = document.querySelector(selector);
            if (!element) {
                return null;
            }
            element.textContent = '';
            return selector;
        }
        const holder = document.createElement('div');
        holder.className = 'pay-com-wallets__button';
        holder.setAttribute('data-pay-com-wallet', type);
        holder.hidden = true;
        root.append(holder);
        return `${wallets.container} [data-pay-com-wallet="${type}"]`;
    };
    const mounted = types.flatMap(type => {
        const container = containerOf(type);
        if (!container) {
            return [];
        }
        const buttons = checkout.express({
            container,
            wallets: [type],
            request: { shipping: false, email: false, phone: false },
            total: total(wallets.total),
            onClick: () => {
                page.tapped('form');
                return undefined;
            }
        });
        buttons.ready.then(shown => {
            if (shown.includes(type)) {
                onShown(type);
            }
        }, () => undefined);
        return [buttons];
    });
    return amount => mounted.forEach(buttons => buttons.update({ total: total(amount) }));
}
function secureFields(parts, options, listed) {
    var _a, _b, _c, _d, _e;
    const { checkout, attempts, saveCard } = parts;
    const messages = { ...DEFAULT_MESSAGES, ...options.messages };
    setHidden(options.dropIn, true);
    if (listed.some(method => method.paymentMethodType === 'card') && document.querySelector(options.inputs.number)) {
        const placeholders = (_a = options.placeholders) !== null && _a !== void 0 ? _a : {};
        const input = (field, container, label) => ({
            container,
            ariaLabel: label,
            ...(typeof placeholders[field] === 'string' && { placeholder: placeholders[field] })
        });
        checkout.fields({
            mode: 'secure',
            inputs: {
                number: input('number', options.inputs.number, messages.number),
                expiry: input('expiry', options.inputs.expiry, messages.expiry),
                ...(options.inputs.cvv && { cvv: input('cvv', options.inputs.cvv, messages.cvv) }),
                ...(options.inputs.name && { name: input('name', options.inputs.name, messages.name) })
            },
            ...(options.inheritStyleFrom && { inheritStyleFrom: options.inheritStyleFrom }),
            ...(options.fieldStyle && { style: options.fieldStyle })
        });
        if (options.inheritStyleFrom) {
            matchBoxes(Object.values(options.inputs).filter((selector) => Boolean(selector)), options.inheritStyleFrom);
        }
        showFieldErrors(checkout, options.card);
        trackFieldStates(checkout, options);
    }
    const walletRows = Boolean((_b = options.wallets) === null || _b === void 0 ? void 0 : _b.inList);
    const own = options.separate ? new Set(options.separate) : null;
    // A method of the shop's own options whose inputs have nowhere to go can't be paid.
    const unreachable = new Set(listed
        .filter(method => (own === null || own === void 0 ? void 0 : own.has(method.paymentMethodType)) && !isWallet(method.paymentMethodType) && method.paymentMethodType !== 'card')
        .filter(method => { var _a; return ((_a = methodFields(method.fields)) !== null && _a !== void 0 ? _a : []).length > 0; })
        .filter(method => {
        var _a;
        const selector = (_a = options.methodFieldsFor) === null || _a === void 0 ? void 0 : _a.call(options, method.paymentMethodType);
        return !selector || !document.querySelector(selector);
    })
        .map(method => method.paymentMethodType));
    // With options of their own, the list holds the rest; wallets get buttons only as options of
    // their own or as rows of the full list.
    const rest = own ? listed.filter(method => !own.has(method.paymentMethodType) && !isWallet(method.paymentMethodType)) : listed;
    let restPicked = (_c = rest.find(method => method.paymentMethodType === options.initialMethod)) !== null && _c !== void 0 ? _c : rest.find(method => !isWallet(method.paymentMethodType));
    const find = (type) => {
        if (type === undefined) {
            return undefined;
        }
        if (own && type === OTHER_METHODS) {
            return restPicked;
        }
        // The shop's option for a wallet shows once its button rendered; a row of the list, too.
        return listed.find(method => method.paymentMethodType === type && !unreachable.has(type) && (own ? own.has(type) : !isWallet(type)));
    };
    let picked = (_e = (_d = find(options.initialMethod)) !== null && _d !== void 0 ? _d : listed.find(method => !isWallet(method.paymentMethodType) && !unreachable.has(method.paymentMethodType))) !== null && _e !== void 0 ? _e : listed.find(method => !isWallet(method.paymentMethodType));
    const fieldForms = new Map();
    // Under the list, the inputs of the method its radio has picked.
    const showListForm = () => {
        const checked = own ? restPicked === null || restPicked === void 0 ? void 0 : restPicked.paymentMethodType : picked.paymentMethodType;
        fieldForms.forEach((form, type) => {
            if (!(own === null || own === void 0 ? void 0 : own.has(type))) {
                form.element.hidden = type !== checked;
            }
        });
    };
    let shopperPicked = false;
    // Picked in the list: the shop's option for the rest is the one picked, or a row of the full list.
    let listPicked = !own || options.initialMethod === OTHER_METHODS;
    const pick = (method) => {
        var _a, _b;
        picked = method;
        const type = method.paymentMethodType;
        setHidden(options.card, type !== 'card');
        if (walletRows && options.wallets && !options.wallets.containerFor) {
            setHidden(options.wallets.container, !isWallet(type));
            (_a = document
                .querySelector(options.wallets.container)) === null || _a === void 0 ? void 0 : _a.querySelectorAll('[data-pay-com-wallet]').forEach(holder => {
                holder.hidden = holder.getAttribute('data-pay-com-wallet') !== type;
            });
        }
        showListForm();
        (_b = options.onMethodChange) === null || _b === void 0 ? void 0 : _b.call(options, { type, name: nameOf(method, messages), wallet: isWallet(type) });
    };
    const list = rest.length > 0
        ? renderList(options.methods, rest, messages, own ? restPicked : picked, method => {
            shopperPicked = true;
            restPicked = method;
            if (listPicked) {
                pick(method);
            }
            else {
                showListForm();
            }
        }, 
        // The shop's option for the rest says nothing by itself: name even a single method.
        Boolean(own), options.logos)
        : renderList(options.methods, [], messages, picked, () => undefined);
    drawMethodFields(options, messages, listed, own, unreachable, list.area, fieldForms);
    let updateTotal = () => undefined;
    if (options.wallets && walletRows) {
        const types = listed
            .filter(method => isWallet(method.paymentMethodType) && (!own || own.has(method.paymentMethodType)))
            .map(method => method.paymentMethodType);
        updateTotal = mountWalletRows(checkout, parts.page, options.wallets, types, type => {
            list.reveal(type);
            // The shopper had this wallet picked before the form rendered again.
            if (!own && !shopperPicked && options.initialMethod === type) {
                const method = listed.find(entry => entry.paymentMethodType === type);
                list.check(type);
                pick(method);
            }
        });
    }
    else if (options.wallets) {
        updateTotal = mountWallets(checkout, parts.page, options.wallets);
    }
    pick(picked);
    return {
        kind: 'fields',
        method: () => picked.paymentMethodType,
        updateTotal,
        select(type) {
            const method = find(type);
            if (!method) {
                return false;
            }
            listPicked = !own || type === OTHER_METHODS;
            if (!own) {
                list.check(type);
            }
            pick(method);
            return true;
        },
        validate() {
            const method = picked;
            if (isWallet(method.paymentMethodType)) {
                return { valid: false, message: messages.walletButton.replace('{name}', nameOf(method, messages)) };
            }
            const form = fieldForms.get(method.paymentMethodType);
            if (form && !form.validate(true)) {
                return { valid: false, message: messages.checkFields.replace('{name}', nameOf(method, messages)) };
            }
            return { valid: true };
        },
        submit() {
            const method = picked;
            if (isWallet(method.paymentMethodType)) {
                // Place order should not have shown: the wallet's own button pays.
                return Promise.resolve({
                    status: 'failed',
                    message: messages.walletButton.replace('{name}', nameOf(method, messages)),
                    final: false
                });
            }
            if (method.paymentMethodType === 'card') {
                return attempts.start(settle => {
                    var _a, _b;
                    const name = options.inputs.name ? undefined : (_b = (_a = options.cardholderName) === null || _a === void 0 ? void 0 : _a.call(options)) === null || _b === void 0 ? void 0 : _b.trim();
                    checkout
                        .submit({
                        ...(name && { cardholderName: name }),
                        // No Pay.com checkbox shows here: a subscription's card is saved without asking.
                        ...(saveCard === 'required' && { saveSourceForFutureUse: true })
                    })
                        .then(payment => {
                        if (payment) {
                            settle(isPending(payment) ? { status: 'pending' } : { status: 'succeeded' });
                        }
                        else {
                            settle({ status: 'failed', message: 'Please check your card details.', final: false });
                        }
                    }, (error) => settle(failedOutcome(error)));
                });
            }
            const form = fieldForms.get(method.paymentMethodType);
            if (form && !form.validate(true)) {
                return Promise.resolve({
                    status: 'failed',
                    message: messages.checkFields.replace('{name}', nameOf(method, messages)),
                    final: false
                });
            }
            // The method's own inputs, for the SDK only: the shop's server never sees them.
            const data = form === null || form === void 0 ? void 0 : form.values();
            const leaves = method.redirectMode === 'new_tab' || method.redirectMode === 'top';
            return attempts.start(settle => {
                checkout.pay({
                    method: method.paymentMethodType,
                    ...(data && { data }),
                    ...(leaves && { redirect: 'top' })
                }).then(
                // No payment object: the page is on its way to the provider, or the payment confirms
                // later. The server checks either way.
                payment => settle(isPending(payment) ? { status: 'pending' } : { status: 'succeeded' }), (error) => settle(failedOutcome(error)));
            }, leaves ? waitForLeaving : undefined);
        },
        withSource: source => savedSourceForm(checkout, attempts, source)
    };
}
/** What the shopper typed in a method's inputs, per session and method, while the shop renders its checkout again. Memory only. */
const typedValues = new Map();
/**
 * Each listed method's own inputs, drawn once: the list's methods under the list (`area`), the
 * shop's own options in their container (`methodFieldsFor`). They start from what the shopper
 * typed before the form rendered again, else what the shop knows (`prefill`).
 */
function drawMethodFields(options, messages, listed, own, unreachable, area, forms) {
    let known = null;
    const prefill = () => {
        var _a, _b;
        if (!known) {
            known = {};
            try {
                Object.entries((_b = (_a = options.prefill) === null || _a === void 0 ? void 0 : _a.call(options)) !== null && _b !== void 0 ? _b : {}).forEach(([id, value]) => {
                    if (typeof value === 'string' && value.trim() !== '') {
                        known[id] = value.trim();
                    }
                });
            }
            catch {
                // The shop's details are a convenience: without them the shopper types.
            }
        }
        return known;
    };
    listed.forEach(method => {
        var _a, _b;
        const type = method.paymentMethodType;
        const fields = type === 'card' || isWallet(type) ? [] : ((_a = methodFields(method.fields)) !== null && _a !== void 0 ? _a : []);
        if (fields.length === 0 || unreachable.has(type)) {
            return;
        }
        const ownOption = Boolean(own === null || own === void 0 ? void 0 : own.has(type));
        const selector = ownOption ? (_b = options.methodFieldsFor) === null || _b === void 0 ? void 0 : _b.call(options, type) : undefined;
        const host = ownOption ? (selector ? document.querySelector(selector) : null) : area;
        if (!host) {
            return;
        }
        if (ownOption) {
            host.textContent = '';
        }
        const key = `${options.sessionId}|${type}`;
        const form = renderMethodFields(fields, {
            type,
            messages,
            ...(options.methodFieldClasses && { classes: options.methodFieldClasses }),
            initial: { ...prefill(), ...typedValues.get(key) },
            onChange: values => typedValues.set(key, values)
        });
        form.element.hidden = !ownOption;
        host.append(form.element);
        forms.set(type, form);
    });
}
/**
 * A method that leaves for the provider: "pending" means the page is about to go. Going to the
 * return URL now would cancel that navigation, so wait. If the page is still here after
 * LEAVE_GRACE_MS, or comes back from the browser's back-forward cache, go to the return URL after
 * all: the server shows the order paid, or sends the shopper back to pay it.
 */
function waitForLeaving(outcome, resolve) {
    if (outcome.status !== 'pending' || typeof window === 'undefined') {
        resolve(outcome);
        return;
    }
    let done = false;
    const finish = () => {
        if (!done) {
            done = true;
            clearTimeout(timer);
            window.removeEventListener('pagehide', onHide);
            window.removeEventListener('pageshow', onShow);
            resolve(outcome);
        }
    };
    const onHide = () => clearTimeout(timer);
    const onShow = (event) => {
        if (event.persisted) {
            finish();
        }
    };
    const timer = setTimeout(finish, LEAVE_GRACE_MS);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
}
/**
 * Radios for the methods, `first` checked. Wallet rows stay hidden until reveal(): the browser
 * may not have the wallet. A list with one row left shows no radios at all, unless `always`.
 */
function renderList(selector, methods, messages, first, onPick, always = false, logos) {
    const root = document.querySelector(selector);
    if (!root || methods.length === 0) {
        if (root) {
            root.textContent = '';
            root.hidden = true;
        }
        return { area: null, reveal: () => undefined, check: () => undefined };
    }
    root.textContent = '';
    root.hidden = false;
    const notice = document.createElement('p');
    notice.className = 'pay-com-methods__notice';
    const describe = (method) => {
        const leaves = method.redirectMode === 'new_tab' || method.redirectMode === 'top';
        notice.textContent = leaves ? messages.redirectNotice.replace('{name}', nameOf(method, messages)) : '';
        notice.hidden = !leaves;
    };
    const list = document.createElement('ul');
    list.className = 'pay-com-methods__list';
    const rows = new Map();
    methods.forEach(method => {
        const item = document.createElement('li');
        item.className = 'pay-com-methods__item';
        item.hidden = isWallet(method.paymentMethodType);
        const label = document.createElement('label');
        label.className = 'pay-com-methods__label';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'pay_com_method';
        radio.value = method.paymentMethodType;
        radio.className = 'pay-com-methods__radio';
        radio.checked = method === first;
        radio.addEventListener('change', () => {
            if (radio.checked) {
                onPick(method);
                describe(method);
            }
        });
        const text = document.createElement('span');
        // The SDK's name for the method, as text: never as markup.
        text.textContent = nameOf(method, messages);
        label.append(radio, ' ', text);
        const logo = logoUrl(logos, method.paymentMethodType, typeof method.icon === 'string' ? method.icon : undefined);
        if (logo) {
            const image = document.createElement('img');
            image.className = 'pay-com-methods__logo';
            image.src = logo;
            image.alt = '';
            label.append(image);
        }
        item.append(label);
        list.append(item);
        rows.set(method.paymentMethodType, { item, radio });
    });
    const fit = () => {
        list.hidden = !always && Array.from(rows.values()).filter(row => !row.item.hidden).length < 2;
    };
    fit();
    // One method: no radios at all.
    if (methods.length > 1 || always) {
        root.append(list);
    }
    const area = document.createElement('div');
    area.className = 'pay-com-methods__fields';
    root.append(area, notice);
    describe(first);
    return {
        area,
        reveal(type) {
            const row = rows.get(type);
            if (row) {
                row.item.hidden = false;
                fit();
            }
        },
        check(type) {
            const row = rows.get(type);
            const method = methods.find(entry => entry.paymentMethodType === type);
            if (row && method) {
                row.radio.checked = true;
                describe(method);
            }
        }
    };
}
function nameOf(method, messages) {
    if (method.paymentMethodType === 'card') {
        return messages.card;
    }
    const type = method.paymentMethodType;
    return method.name || WALLET_NAMES[type] || type.charAt(0).toUpperCase() + type.slice(1);
}
/** The SDK's field_change events carry no card data: only the field, whether it is valid, and the error text. */
function showFieldErrors(checkout, cardSelector) {
    if (typeof checkout.on !== 'function') {
        return;
    }
    checkout.on('field_change', data => {
        var _a;
        const field = typeof data['field'] === 'string' ? data['field'] : '';
        if (!FIELD_NAMES.includes(field)) {
            return;
        }
        const target = (_a = document.querySelector(cardSelector)) === null || _a === void 0 ? void 0 : _a.querySelector(`[data-pay-com-field-error="${field}"]`);
        if (target) {
            target.textContent = typeof data['error'] === 'string' && !data['empty'] ? data['error'] : '';
        }
    });
}
/**
 * Each card input's container takes the box of the shop's input: border, corners, background.
 * The frame inside draws only the text. --pay-com-field-border-color is the border's colour, for
 * a focus ring in the shop's CSS.
 */
function matchBoxes(containers, from) {
    let sample;
    try {
        sample = document.querySelector(from);
    }
    catch {
        return;
    }
    if (!(sample instanceof HTMLElement)) {
        return;
    }
    const computed = window.getComputedStyle(sample);
    // Its outer height: the container is border-box, and the frame inside may be a little taller.
    const height = sample.offsetHeight;
    containers.forEach(selector => {
        const container = document.querySelector(selector);
        if (!container) {
            return;
        }
        BOX_PROPERTIES.forEach(property => {
            const value = computed.getPropertyValue(property);
            if (value) {
                container.style.setProperty(property, value);
            }
        });
        if (height > 0) {
            container.style.setProperty('box-sizing', 'border-box');
            container.style.setProperty('height', `${height}px`);
        }
        container.style.setProperty('--pay-com-field-border-color', computed.getPropertyValue('border-top-color'));
    });
}
/** Follows each card input's focus, text and error, for the shop's labels and focus ring. */
function trackFieldStates(checkout, options) {
    if (typeof checkout.on !== 'function') {
        return;
    }
    const states = new Map();
    const update = (data, change) => {
        var _a, _b;
        const field = data['field'];
        const selector = FIELD_NAMES.includes(field) ? options.inputs[field] : undefined;
        if (!selector) {
            return;
        }
        const before = (_a = states.get(field)) !== null && _a !== void 0 ? _a : { focused: false, filled: false, error: '' };
        const state = { ...before, ...change(before) };
        states.set(field, state);
        const container = document.querySelector(selector);
        container === null || container === void 0 ? void 0 : container.classList.toggle('pay-com-field--focused', state.focused);
        container === null || container === void 0 ? void 0 : container.classList.toggle('pay-com-field--filled', state.filled);
        container === null || container === void 0 ? void 0 : container.classList.toggle('pay-com-field--invalid', state.error !== '');
        (_b = options.onFieldState) === null || _b === void 0 ? void 0 : _b.call(options, field, state);
    };
    checkout.on('field_focus', data => update(data, () => ({ focused: true })));
    checkout.on('field_blur', data => update(data, () => ({ focused: false })));
    checkout.on('field_change', data => update(data, () => ({
        filled: data['empty'] === false,
        error: typeof data['error'] === 'string' && data['empty'] === false ? data['error'] : ''
    })));
}
function setHidden(selector, hidden) {
    const element = document.querySelector(selector);
    if (element) {
        element.hidden = hidden;
    }
}
