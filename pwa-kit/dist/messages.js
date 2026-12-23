/**
 * The messages of a payment method's own inputs (a BLIK code, a bank), for the storefront's own
 * translations: add the ids to its translation files. Their labels come from Pay.com.
 */
export const METHOD_FIELD_MESSAGES = {
    fieldRequired: { id: 'pay_com.method_field.required', defaultMessage: '{label} is required.', description: '{label}: the name of an input, for example BLIK code' },
    fieldInvalid: { id: 'pay_com.method_field.invalid', defaultMessage: 'Enter a valid {label}.', description: '{label}: the name of an input' },
    fieldTooShort: { id: 'pay_com.method_field.too_short', defaultMessage: '{label} needs at least {n} characters.', description: '{label}: the name of an input; {n}: a number of characters' },
    fieldTooLong: { id: 'pay_com.method_field.too_long', defaultMessage: '{label} can have at most {n} characters.', description: '{label}: the name of an input; {n}: a number of characters' },
    fieldTooSmall: { id: 'pay_com.method_field.too_small', defaultMessage: '{label} must be {n} or more.', description: '{label}: the name of an input; {n}: the smallest number allowed' },
    fieldTooLarge: { id: 'pay_com.method_field.too_large', defaultMessage: '{label} must be {n} or less.', description: '{label}: the name of an input; {n}: the largest number allowed' },
    fieldChoose: { id: 'pay_com.method_field.choose', defaultMessage: 'Choose…', description: 'The first, empty choice of a list' },
    checkFields: { id: 'pay_com.method_field.check', defaultMessage: 'Check the {name} details.', description: '{name}: a payment method, for example BLIK' }
};
/**
 * The messages in the storefront's language, for usePayComCheckout's `fields.messages`:
 * methodFieldMessages(intl) with react-intl's useIntl(). The placeholders stay as they are, for the
 * checkout to fill in.
 */
export function methodFieldMessages(intl) {
    const values = { label: '{label}', n: '{n}', name: '{name}' };
    const messages = {};
    Object.keys(METHOD_FIELD_MESSAGES).forEach(key => {
        messages[key] = intl.formatMessage(METHOD_FIELD_MESSAGES[key], values);
    });
    return messages;
}
