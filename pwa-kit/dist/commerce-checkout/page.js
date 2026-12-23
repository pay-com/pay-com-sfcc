/** One router per SDK: the page's window.Pay. */
const pages = new WeakMap();
export function pageOf(pay) {
    let page = pages.get(pay);
    if (!page) {
        page = createPage();
        pages.set(pay, page);
    }
    return page;
}
function createPage() {
    const routes = { form: null, express: null };
    let formCheckout = null;
    // Whose wallet button was tapped last: both sides' wallet sheets reach beforePay as `express`.
    let lastTap = null;
    // Whose payment the SDK's next outcome is: the side whose beforePay let it go ahead.
    let paying = null;
    const sideFor = (data) => {
        // A wallet sheet: the express buttons' when they were tapped, or when there is no form.
        if ((data === null || data === void 0 ? void 0 : data.express) && routes.express && (lastTap === 'express' || !routes.form)) {
            return 'express';
        }
        if (routes.form) {
            return 'form';
        }
        return routes.express ? 'express' : null;
    };
    // An outcome with no beforePay before it (an error before paying) goes to the form, as it did
    // before there were two sides.
    const settled = () => {
        const side = paying !== null && paying !== void 0 ? paying : (routes.form ? 'form' : routes.express ? 'express' : null);
        paying = null;
        return side ? routes[side] : null;
    };
    return {
        setRoute(side, route) {
            routes[side] = route;
        },
        clearRoute(side, route) {
            if (routes[side] === route) {
                routes[side] = null;
            }
        },
        setFormCheckout(sessionId, checkout) {
            formCheckout = { sessionId, checkout };
        },
        formCheckoutFor(sessionId) {
            return (formCheckout === null || formCheckout === void 0 ? void 0 : formCheckout.sessionId) === sessionId ? formCheckout.checkout : null;
        },
        tapped(side) {
            lastTap = side;
        },
        callbacks() {
            return {
                beforePay: data => {
                    const side = sideFor(data);
                    paying = side;
                    const route = side ? routes[side] : null;
                    return route ? route.beforePay(data) : Promise.resolve({ proceed: false });
                },
                onSuccess: payment => { var _a; return (_a = settled()) === null || _a === void 0 ? void 0 : _a.onSuccess(payment); },
                onPending: payment => { var _a; return (_a = settled()) === null || _a === void 0 ? void 0 : _a.onPending(payment); },
                onFailure: error => { var _a; return (_a = settled()) === null || _a === void 0 ? void 0 : _a.onFailure(error); }
            };
        }
    };
}
