/**
 * The inputs a payment method needs before it can pay (a BLIK code, a bank, a date of birth), drawn
 * on the shop's page from the definitions getPaymentMethods() gives (`fields`, the SDK's
 * CustomField). The values go to the SDK only, with pay({ method, data }): the inputs have no
 * `name` and no form of their own, so the shop's checkout form never posts them to its server.
 */
export const DEFAULT_FIELD_MESSAGES = {
    fieldRequired: '{label} is required.',
    fieldInvalid: 'Enter a valid {label}.',
    fieldTooShort: '{label} needs at least {n} characters.',
    fieldTooLong: '{label} can have at most {n} characters.',
    fieldTooSmall: '{label} must be {n} or more.',
    fieldTooLarge: '{label} must be {n} or less.',
    fieldChoose: 'Choose…',
    checkFields: 'Check the {name} details.'
};
const ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const INPUT_TYPES = ['text', 'number', 'tel', 'email'];
/**
 * The definitions as fields this page can draw, or null when one of them can't be drawn (an
 * unknown type, a choice field without choices): such a method can't be paid from the shop's own
 * list. [] when the method needs nothing.
 */
export function methodFields(raw) {
    if (raw === undefined || raw === null) {
        return [];
    }
    if (!Array.isArray(raw)) {
        return null;
    }
    const fields = [];
    const seen = new Set();
    for (const entry of raw) {
        const field = toField(entry);
        if (!field || seen.has(field.id)) {
            return null;
        }
        seen.add(field.id);
        fields.push(field);
    }
    return fields;
}
function toField(entry) {
    var _a;
    if (typeof entry !== 'object' || entry === null) {
        return null;
    }
    const raw = entry;
    const id = raw['id'];
    if (typeof id !== 'string' || !ID.test(id)) {
        return null;
    }
    const declared = raw['type'] === undefined ? 'input' : raw['type'];
    // The drop-in draws "dropdown" as a select too.
    const type = declared === 'dropdown' ? 'select' : declared;
    if (type !== 'input' && type !== 'select' && type !== 'radio' && type !== 'checkbox' && type !== 'date') {
        return null;
    }
    const validation = typeof raw['validation'] === 'object' && raw['validation'] !== null ? raw['validation'] : {};
    const field = {
        id,
        type,
        label: (_a = text(raw['label'])) !== null && _a !== void 0 ? _a : words(id),
        required: validation['required'] === true
    };
    const placeholder = text(raw['placeholder']);
    if (placeholder !== undefined) {
        field.placeholder = placeholder;
    }
    const description = text(raw['description']);
    if (description !== undefined) {
        field.description = description;
    }
    if (type === 'input') {
        const inputType = raw['inputType'];
        field.inputType = typeof inputType === 'string' && INPUT_TYPES.includes(inputType) ? inputType : 'text';
    }
    if (type === 'select' || type === 'radio') {
        const options = Array.isArray(raw['options'])
            ? raw['options'].flatMap(option => {
                const choice = option;
                const value = choice === null || choice === void 0 ? void 0 : choice['value'];
                const label = text(choice === null || choice === void 0 ? void 0 : choice['label']);
                return typeof value === 'string' && value !== '' ? [{ value, label: label !== null && label !== void 0 ? label : value }] : [];
            })
            : [];
        if (options.length === 0) {
            return null;
        }
        field.options = options;
    }
    if (typeof validation['pattern'] === 'string' && validation['pattern'] !== '') {
        field.pattern = validation['pattern'];
    }
    ;
    ['min', 'max', 'minLength', 'maxLength'].forEach(key => {
        const value = validation[key];
        if (typeof value === 'number' && Number.isFinite(value)) {
            field[key] = value;
        }
    });
    return field;
}
function text(value) {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}
/** "bank_code" → "Bank code", as the drop-in names a field without a label. */
function words(id) {
    const spaced = id
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_.-]+/g, ' ')
        .trim()
        .toLowerCase();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
/** What a method's inputs hold, or why one isn't right. */
export function fieldError(field, value, messages) {
    const say = (message, n) => message.replace('{label}', field.label).replace('{n}', n === undefined ? '' : String(n));
    if (field.type === 'checkbox') {
        return field.required && value !== true ? say(messages.fieldRequired) : '';
    }
    const typed = typeof value === 'string' ? value : '';
    if (typed === '') {
        return field.required ? say(messages.fieldRequired) : '';
    }
    if (field.options && !field.options.some(option => option.value === typed)) {
        return say(messages.fieldInvalid);
    }
    if (field.minLength !== undefined && typed.length < field.minLength) {
        return say(messages.fieldTooShort, field.minLength);
    }
    if (field.maxLength !== undefined && typed.length > field.maxLength) {
        return say(messages.fieldTooLong, field.maxLength);
    }
    if (field.pattern !== undefined && !matches(field.pattern, typed)) {
        return say(messages.fieldInvalid);
    }
    if (field.min !== undefined || field.max !== undefined) {
        const number = Number(typed);
        if (!Number.isFinite(number)) {
            return say(messages.fieldInvalid);
        }
        if (field.min !== undefined && number < field.min) {
            return say(messages.fieldTooSmall, field.min);
        }
        if (field.max !== undefined && number > field.max) {
            return say(messages.fieldTooLarge, field.max);
        }
    }
    return '';
}
/** As the drop-in tests a pattern. One the browser can't read is left to Pay.com's own check. */
function matches(pattern, value) {
    try {
        return new RegExp(pattern).test(value);
    }
    catch {
        return true;
    }
}
/**
 * Not a form on the page: the inputs' `form` attribute names it, so they have no form owner and
 * the shop's checkout form neither posts nor serializes them.
 */
export const DETACHED_FORM = 'pay-com-method-fields-detached';
let forms = 0;
/** The method's inputs: a label, the input, its description and its error, for each field. */
export function renderMethodFields(fields, options) {
    var _a;
    const uid = `pay-com-${options.type.replace(/[^A-Za-z0-9_-]/g, '')}-${++forms}`;
    const classes = (_a = options.classes) !== null && _a !== void 0 ? _a : {};
    const root = document.createElement('div');
    root.className = 'pay-com-method-fields';
    root.setAttribute('data-pay-com-method-fields', options.type);
    const drawn = fields.map(field => draw(field, `${uid}-${field.id.replace(/[^A-Za-z0-9_-]/g, '')}`, classes, options));
    drawn.forEach(entry => root.append(entry.wrapper));
    const values = () => {
        const result = {};
        drawn.forEach(entry => {
            const value = entry.value();
            if (typeof value === 'boolean' || value !== '') {
                result[entry.field.id] = value;
            }
        });
        return result;
    };
    const changed = () => { var _a; return (_a = options.onChange) === null || _a === void 0 ? void 0 : _a.call(options, values()); };
    drawn.forEach(entry => entry.listen(changed));
    return {
        element: root,
        values,
        validate(focus = false) {
            let first;
            drawn.forEach(entry => {
                if (!entry.check()) {
                    first !== null && first !== void 0 ? first : (first = entry);
                }
            });
            if (first && focus) {
                first.focus();
            }
            return first === undefined;
        }
    };
}
function draw(field, id, classes, options) {
    var _a, _b, _c;
    const wrapper = document.createElement('div');
    wrapper.className = join(`pay-com-method-field pay-com-method-field--${field.type}`, classes.field);
    wrapper.setAttribute('data-pay-com-method-field', field.id);
    const error = document.createElement('p');
    error.className = join('pay-com-method-field__error', classes.error);
    error.id = `${id}-error`;
    error.setAttribute('aria-live', 'polite');
    const describedBy = [error.id];
    let description = null;
    if (field.description) {
        description = document.createElement('p');
        description.className = join('pay-com-method-field__description', classes.description);
        description.id = `${id}-description`;
        // Pay.com's text, as text: never as markup.
        description.textContent = field.description;
        describedBy.unshift(description.id);
    }
    const initial = (_a = options.initial) === null || _a === void 0 ? void 0 : _a[field.id];
    let controls;
    let read;
    if (field.type === 'radio') {
        const group = document.createElement('fieldset');
        group.className = 'pay-com-method-field__group';
        group.setAttribute('aria-describedby', describedBy.join(' '));
        const legend = document.createElement('legend');
        legend.className = join('pay-com-method-field__label', classes.label);
        legend.textContent = field.label + (field.required ? ' *' : '');
        group.append(legend);
        const radios = field.options.map((option, index) => {
            const label = document.createElement('label');
            label.className = 'pay-com-method-field__choice';
            const radio = document.createElement('input');
            radio.type = 'radio';
            // Grouped by name, without a form owner: never posted.
            radio.name = id;
            radio.value = option.value;
            radio.id = `${id}-${index}`;
            radio.setAttribute('form', DETACHED_FORM);
            radio.checked = initial === option.value;
            label.append(radio, ' ', option.label);
            group.append(label);
            return radio;
        });
        wrapper.append(group);
        controls = radios;
        read = () => { var _a, _b; return (_b = (_a = radios.find(radio => radio.checked)) === null || _a === void 0 ? void 0 : _a.value) !== null && _b !== void 0 ? _b : ''; };
    }
    else if (field.type === 'checkbox') {
        const label = document.createElement('label');
        label.className = join('pay-com-method-field__label pay-com-method-field__choice', classes.label);
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = id;
        box.className = join('pay-com-method-field__checkbox', classes.checkbox);
        box.setAttribute('form', DETACHED_FORM);
        box.setAttribute('aria-describedby', describedBy.join(' '));
        box.checked = initial === true;
        label.append(box, ' ', field.label + (field.required ? ' *' : ''));
        wrapper.append(label);
        controls = [box];
        read = () => box.checked;
    }
    else {
        const label = document.createElement('label');
        label.className = join('pay-com-method-field__label', classes.label);
        label.htmlFor = id;
        label.textContent = field.label + (field.required ? ' *' : '');
        let control;
        if (field.type === 'select') {
            const select = document.createElement('select');
            select.className = join('pay-com-method-field__select', classes.select);
            const empty = document.createElement('option');
            empty.value = '';
            empty.textContent = (_b = field.placeholder) !== null && _b !== void 0 ? _b : options.messages.fieldChoose;
            select.append(empty);
            field.options.forEach(option => {
                const choice = document.createElement('option');
                choice.value = option.value;
                choice.textContent = option.label;
                select.append(choice);
            });
            select.value = typeof initial === 'string' && field.options.some(option => option.value === initial) ? initial : '';
            control = select;
            read = () => select.value;
        }
        else {
            const input = document.createElement('input');
            input.className = join('pay-com-method-field__input', classes.input);
            if (field.type === 'date') {
                input.type = 'date';
                read = () => toIsoDate(input.value);
                input.value = typeof initial === 'string' ? fromIsoDate(initial) : '';
            }
            else {
                const kind = (_c = field.inputType) !== null && _c !== void 0 ? _c : 'text';
                // Digits as text: a number input would drop leading zeros and change with the scroll wheel.
                input.type = kind === 'number' ? 'text' : kind;
                if (kind === 'number') {
                    input.inputMode = 'numeric';
                }
                input.autocomplete = kind === 'email' ? 'email' : kind === 'tel' ? 'tel' : 'off';
                if (field.maxLength !== undefined) {
                    input.maxLength = field.maxLength;
                }
                read = () => (kind === 'number' ? input.value.replace(/\s+/g, '') : input.value.trim());
                input.value = typeof initial === 'string' ? initial : '';
            }
            if (field.placeholder) {
                input.placeholder = field.placeholder;
            }
            control = input;
        }
        control.id = id;
        control.setAttribute('form', DETACHED_FORM);
        control.setAttribute('aria-describedby', describedBy.join(' '));
        if (field.required) {
            control.setAttribute('aria-required', 'true');
        }
        wrapper.append(label, control);
        controls = [control];
    }
    if (description) {
        wrapper.append(description);
    }
    wrapper.append(error);
    let shown = false;
    const check = () => {
        shown = true;
        const message = fieldError(field, read(), options.messages);
        error.textContent = message;
        wrapper.classList.toggle('pay-com-method-field--invalid', message !== '');
        controls.forEach(control => control.setAttribute('aria-invalid', message === '' ? 'false' : 'true'));
        return message === '';
    };
    return {
        field,
        wrapper,
        value: read,
        check,
        focus: () => { var _a; return (_a = controls[0]) === null || _a === void 0 ? void 0 : _a.focus(); },
        listen(onChange) {
            const edited = () => {
                // Once an error showed, it follows the typing; before that, it waits for the blur.
                if (shown) {
                    check();
                }
                onChange();
            };
            controls.forEach(control => {
                control.addEventListener('input', edited);
                control.addEventListener('change', edited);
                control.addEventListener('blur', () => {
                    if (shown || read() !== '') {
                        check();
                    }
                });
            });
        }
    };
}
/** "2001-02-03" → "2001-02-03T00:00:00.000Z", as the drop-in's date picker gives it. */
function toIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return '';
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
function fromIsoDate(value) {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
    return match ? match[1] : '';
}
function join(base, extra) {
    return extra ? `${base} ${extra}` : base;
}
