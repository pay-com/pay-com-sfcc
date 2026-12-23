import { type AvailableMethod } from './fields';
/** Which of the shop's own payment options a session offers (see offeredOptions()). */
export interface OfferedOptions {
    /** The option types to show: "card", each of `own` the session offers, and OTHER_METHODS when it offers a method without an option of its own. */
    types: Set<string>;
    /** The session's method behind each shown option but OTHER_METHODS: its name, whether it leaves for the provider, its logo. */
    methods: Map<string, AvailableMethod>;
}
/**
 * The shop's payment options to show for a session, from what availablePaymentMethods() said:
 * the card's option always (it holds the drop-in when the SDK has no card fields), each of the
 * shop's options for a method (`own`: "paypal", "applepay", …) whose method the session offers (a
 * wallet's only when this browser can pay with it), and the shop's option for the rest
 * (OTHER_METHODS) when the session offers a method none of `own` is for. With `methods` null
 * (only the drop-in can pay), the card's option alone.
 */
export declare function offeredOptions(methods: AvailableMethod[] | null, own: readonly string[]): OfferedOptions;
