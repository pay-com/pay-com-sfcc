import type { MethodFieldMessages } from './commerce-checkout/index.js';
/** A react-intl message descriptor (PWA Kit's i18n), without the dependency. */
export interface PayComMessageDescriptor {
    id: string;
    defaultMessage: string;
    description: string;
}
/**
 * The messages of a payment method's own inputs (a BLIK code, a bank), for the storefront's own
 * translations: add the ids to its translation files. Their labels come from Pay.com.
 */
export declare const METHOD_FIELD_MESSAGES: Record<keyof MethodFieldMessages, PayComMessageDescriptor>;
/**
 * The messages in the storefront's language, for usePayComCheckout's `fields.messages`:
 * methodFieldMessages(intl) with react-intl's useIntl(). The placeholders stay as they are, for the
 * checkout to fill in.
 */
export declare function methodFieldMessages(intl: {
    formatMessage(descriptor: PayComMessageDescriptor, values: Record<string, string>): string;
}): MethodFieldMessages;
