/** An error answer: `message` is for the shopper, `type` says what happened. */
export class PayComApiError extends Error {
    constructor(status, type, message) {
        super(message);
        this.name = 'PayComApiError';
        this.status = status;
        this.type = type;
    }
}
const UNAVAILABLE = 'Pay.com is not available right now.';
export function createPayComApi(options) {
    var _a;
    const base = (_a = options.baseUrl) !== null && _a !== void 0 ? _a : `https://${options.shortCode}.api.commercecloud.salesforce.com/custom/pay-com/v1/organizations/${options.organizationId}`;
    async function call(method, path, body) {
        var _a;
        const doFetch = (_a = options.fetch) !== null && _a !== void 0 ? _a : fetch;
        const query = new URLSearchParams({ siteId: options.siteId });
        if (options.locale) {
            query.set('locale', options.locale);
        }
        const token = await options.getAccessToken();
        let response;
        try {
            response = await doFetch(`${base}${path}?${query.toString()}`, {
                method,
                headers: {
                    Authorization: `Bearer ${token}`,
                    ...(body !== undefined && { 'Content-Type': 'application/json' })
                },
                ...(body !== undefined && { body: JSON.stringify(body) })
            });
        }
        catch {
            throw new PayComApiError(0, 'network', UNAVAILABLE);
        }
        const data = (await response.json().catch(() => ({})));
        if (!response.ok) {
            // The Custom API puts the shopper's message in the problem's title.
            const message = typeof data['title'] === 'string' && data['title'] ? data['title'] : UNAVAILABLE;
            throw new PayComApiError(response.status, typeof data['type'] === 'string' ? data['type'] : 'error', message);
        }
        return data;
    }
    const id = (value) => encodeURIComponent(value);
    // The payment form and express buttons at the top of the checkout ask for the basket's session at
    // once: one request, so two first requests never create two sessions.
    const sessions = new Map();
    const basketSession = (basketId, body) => {
        if (body === null || body === void 0 ? void 0 : body.orderNo) {
            return call('POST', `/baskets/${id(basketId)}/payment-session`, body);
        }
        let request = sessions.get(basketId);
        if (!request) {
            request = call('POST', `/baskets/${id(basketId)}/payment-session`).finally(() => sessions.delete(basketId));
            sessions.set(basketId, request);
        }
        return request;
    };
    return {
        basketSession,
        attachOrder: (orderNo, body) => call('POST', `/orders/${id(orderNo)}/payment-session`, body),
        finishReturn: (token, round = 0) => call('POST', '/returns', { token, round }),
        expressQuote: (basketId, body) => call('POST', `/baskets/${id(basketId)}/express-quote`, body),
        expressPayer: (basketId, payer) => call('POST', `/baskets/${id(basketId)}/express-payer`, { payer }),
        savedCards: () => call('GET', '/saved-cards').then(answer => answer.cards),
        syncSavedCards: () => call('POST', '/saved-cards/sync').then(answer => answer.cards),
        deleteSavedCard: cardId => call('DELETE', `/saved-cards/${id(cardId)}`).then(() => undefined),
        startCardSetup: () => call('POST', '/saved-cards/setup'),
        finishCardSetup: token => call('POST', '/saved-cards/setup-result', { token })
    };
}
