/**
 * The inputs a payment method needs before it can pay (a BLIK code, a bank, a date of birth), drawn
 * on the shop's page from the definitions getPaymentMethods() gives (`fields`, the SDK's
 * CustomField). The values go to the SDK only, with pay({ method, data }): the inputs have no
 * `name` and no form of their own, so the shop's checkout form never posts them to its server.
 */
export type MethodFieldType = 'input' | 'select' | 'radio' | 'checkbox' | 'date';
export interface MethodFieldOption {
    label: string;
    value: string;
}
export interface MethodField {
    /** The key of its value in pay({ data }). */
    id: string;
    type: MethodFieldType;
    label: string;
    placeholder?: string;
    /** An input's keyboard: "number" is digits typed as text, "tel", "email" or "text". */
    inputType?: 'text' | 'number' | 'tel' | 'email';
    /** A select's or radio group's choices. */
    options?: MethodFieldOption[];
    description?: string;
    required: boolean;
    pattern?: string;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
}
export interface MethodFieldMessages {
    /** "{label}" is the field's label. */
    fieldRequired: string;
    fieldInvalid: string;
    /** "{n}" is the number of characters. */
    fieldTooShort: string;
    fieldTooLong: string;
    /** "{n}" is the smallest or largest number allowed. */
    fieldTooSmall: string;
    fieldTooLarge: string;
    /** A select's first, empty choice. */
    fieldChoose: string;
    /** Paying while a method's inputs aren't right. "{name}" is the method's name. */
    checkFields: string;
}
export declare const DEFAULT_FIELD_MESSAGES: MethodFieldMessages;
/** Classes the inputs take as well as their pay-com-method-field__* classes, so they look like the shop's. */
export interface MethodFieldClasses {
    field?: string;
    label?: string;
    input?: string;
    select?: string;
    checkbox?: string;
    description?: string;
    error?: string;
}
export type MethodFieldValues = Record<string, string | boolean>;
/**
 * The definitions as fields this page can draw, or null when one of them can't be drawn (an
 * unknown type, a choice field without choices): such a method can't be paid from the shop's own
 * list. [] when the method needs nothing.
 */
export declare function methodFields(raw: unknown): MethodField[] | null;
/** What a method's inputs hold, or why one isn't right. */
export declare function fieldError(field: MethodField, value: string | boolean | undefined, messages: MethodFieldMessages): string;
export interface MethodFieldsForm {
    readonly element: HTMLElement;
    /** The values for pay({ data }), by field id: only what was typed or picked, checkboxes always. */
    values(): MethodFieldValues;
    /** Shows each field's error. True when all are right; else, with `focus`, focuses the first wrong one. */
    validate(focus?: boolean): boolean;
}
export interface MethodFieldsFormOptions {
    /** The method's type, for the inputs' ids and data attributes. */
    type: string;
    messages: MethodFieldMessages;
    classes?: MethodFieldClasses;
    /** Values to start with, by field id: what the shopper typed before the form rendered again, or what the shop already has (the email). */
    initial?: Record<string, string | boolean | undefined>;
    /** A value changed, for example to keep it while the shop renders its checkout again. */
    onChange?: (values: MethodFieldValues) => void;
}
/**
 * Not a form on the page: the inputs' `form` attribute names it, so they have no form owner and
 * the shop's checkout form neither posts nor serializes them.
 */
export declare const DETACHED_FORM = "pay-com-method-fields-detached";
/** The method's inputs: a label, the input, its description and its error, for each field. */
export declare function renderMethodFields(fields: MethodField[], options: MethodFieldsFormOptions): MethodFieldsForm;
