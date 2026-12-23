import { OTHER_METHODS } from './fields';
/**
 * The shop's payment options to show for a session, from what availablePaymentMethods() said:
 * the card's option always (it holds the drop-in when the SDK has no card fields), each of the
 * shop's options for a method (`own`: "paypal", "applepay", …) whose method the session offers (a
 * wallet's only when this browser can pay with it), and the shop's option for the rest
 * (OTHER_METHODS) when the session offers a method none of `own` is for. With `methods` null
 * (only the drop-in can pay), the card's option alone.
 */
export function offeredOptions(methods, own) {
    const types = new Set(['card']);
    const found = new Map();
    for (const method of methods !== null && methods !== void 0 ? methods : []) {
        if (method.type === 'card' || own.includes(method.type)) {
            types.add(method.type);
            found.set(method.type, method);
        }
        else if (!method.wallet) {
            types.add(OTHER_METHODS);
        }
    }
    return { types, methods: found };
}
