# Pay.com cartridges for Salesforce B2C Commerce

Take cards, Apple Pay, Google Pay, PayPal, bank payments and the other payment methods of your Pay.com account on
storefronts built with SFRA or PWA Kit. Card details are entered in frames hosted by Pay.com and never reach your
storefront or B2C Commerce.

B2C Commerce creates and validates the order before the customer pays. The cartridges then confirm the payment with
Pay.com, server to server, before they place the order.

## What's in this repository

| Folder | What it is |
|---|---|
| `cartridges/int_pay_com` | The payment logic and the jobs. Every storefront needs it. |
| `cartridges/int_pay_com_sfra` | The SFRA checkout, cart, product and account pages |
| `cartridges/int_pay_com_scapi` | The Custom API and hooks for PWA Kit |
| `cartridges/bm_pay_com` | The Business Manager pages |
| `metadata/site_import` | Site preferences, attributes, custom objects, the payment method, the service and the jobs |
| `pwa-kit` | React components and hooks for PWA Kit |

## Requirements

- Salesforce B2C Commerce with SFRA 6 or later, or PWA Kit
- A [Pay.com](https://pay.com) account

## Install

### 1. Upload the cartridges

Download `pay-com-sfcc-1.0.0.zip` from the
[latest release](https://github.com/pay-com/pay-com-sfcc/releases/latest), or clone this repository. Upload the folders
in `cartridges/` to a code version and activate it. You need `int_pay_com_sfra` only for SFRA and `int_pay_com_scapi`
only for PWA Kit.

### 2. Set the cartridge paths

In **Administration** → **Sites** → **Manage Sites**, add the cartridges in front of your own:

| Site | Add to the cartridge path |
|---|---|
| SFRA storefront | `int_pay_com_sfra:int_pay_com` |
| PWA Kit storefront | `int_pay_com_scapi:int_pay_com` |
| Business Manager | `bm_pay_com:int_pay_com` |

A site with both SFRA and PWA Kit takes `int_pay_com_sfra:int_pay_com_scapi:int_pay_com`.

### 3. Import the metadata

1. In `metadata/site_import`, rename the folder `sites/RefArch` to your site's ID, and replace `RefArch` with it in
   `jobs.xml`.
2. Zip the `site_import` folder.
3. Import the zip in **Administration** → **Site Development** → **Site Import & Export**.

### 4. Give access to Business Manager users

In **Administration** → **Organization** → **Roles & Permissions**, give roles these permissions:

| Permission | Opens |
|---|---|
| `PAY_COM_SETTINGS` | **Pay.com** → **Settings and Connect** |
| `PAY_COM_ORDERS` | **Pay.com** → **Orders** |

### 5. Merge the templates (SFRA)

`int_pay_com_sfra` has its own versions of these SFRA templates. If your storefront has them too, merge the Pay.com
parts into yours:

- `checkout/billing/paymentOptions/paymentOptionsTabs.isml`, `paymentOptionsContent.isml` and
  `paymentOptionsSummary.isml`
- `cart/checkoutButtons.isml`
- `product/components/addToCartButtonExtension.isml`

It also extends SFRA's `models/payment.js`, and the controllers `Cart`, `Checkout`, `CheckoutServices` and
`PaymentInstruments`. Pay.com brings its own Apple Pay button, which replaces SFRA's `isapplepay` tag on the cart and
product pages.

### Update

Import the new version's metadata before you activate its code version. Orders and settings are kept.

## Set up

### 1. Create API keys

In the [Pay.com dashboard](https://dashboard.pay.com), go to **Developers** → **API keys** and create one key per
environment. A sandbox key starts with `sk-pay-com-sandbox-`, a live key with `sk-pay-com-live-`.

- Create the key for one workspace. A live key for several workspaces doesn't work with the plugin.
- A live key also needs network access: allow the outbound IP addresses of your B2C Commerce instances. Salesforce
  Support can tell you which ones they are.
- Give the key these permissions:

| Resource | Level |
|---|---|
| Payment sessions, Setup sessions | Write |
| Charges | Read |
| Holds, Refunds | Write |
| Payment methods, Payment method domains | Write |
| Customers, Merchants, Configuration sets | Read |

Pay.com shows the full key once, when you create it.

### 2. Enter the keys

Go to **Merchant Tools** → **Pay.com** → **Settings and Connect**. Paste the sandbox key into **API key** in the
**Sandbox** section and the live key in the **Live** section, and click **Save** in each. The cartridge checks a key
with Pay.com before it saves it.

### 3. Add the webhook

In the Pay.com dashboard, add a webhook endpoint for each environment, with the URL shown at the top of **Settings and
Connect**. It ends in `PayDotCom-Webhook`. Subscribe it to these events:

```text
payment_session.completed
payment_session.failed
charge.succeeded
charge.failed
charge.pending
charge.refunded
hold.requires_capture
hold.succeeded
hold.captured
hold.failed
hold.canceled
refund.succeeded
refund.failed
```

Paste the endpoint's signing secret into **Webhook secret** in the environment's section and click **Save**.

### 4. Turn it on

1. In **Merchant Tools** → **Site Preferences** → **Custom Preferences** → **Pay.com**, set **Enabled** to **Yes**.
2. In **Merchant Tools** → **Ordering** → **Payment Methods**, check that `PAY_COM` is enabled.
3. In **Administration** → **Operations** → **Jobs**, check that the [jobs](#jobs) are scheduled for your site.

### 5. Test, then go live

**Sandbox mode** is on after the import. Place an order with a [test card](https://docs.pay.com/get-started/test-your-integration/test-cards) and check that the order is placed and paid.
To take real payments, turn **Sandbox mode** off. That needs a live key.

## Settings

### Settings and Connect

**Merchant Tools** → **Pay.com** → **Settings and Connect** has a section for each environment:

| Setting | What it does |
|---|---|
| API key, Webhook secret | Stored in password site preferences. The page shows the last four characters. When you replace a webhook secret, the old one works for 24 more hours. |
| Your payment methods | The methods your Pay.com account offers. They are read when you save a key and once a day. **Refresh** reads them now. |
| Disconnect | Removes the environment's key from the site. Delete the key in the Pay.com dashboard too. |
| Apple Pay | Registers your domain. See [Apple Pay domain](#apple-pay-domain). |

### Site preferences

These are in **Merchant Tools** → **Site Preferences** → **Custom Preferences** → **Pay.com**:

| Preference | Default | What it does |
|---|---|---|
| Enabled | No | Takes payments with Pay.com. |
| Sandbox mode | Yes | Takes test payments with the sandbox key. Off takes real payments with the live key. |
| Capture | Automatically when the shopper pays | **Authorize only; capture later** reserves the amount at checkout. See [Authorize and capture](#authorize-and-capture). |
| Capture when the order ships | Yes | With **Authorize only; capture later**. A job captures orders whose shipping status is `SHIPPED`. |
| Payment form | Card fields | Card fields match your checkout's own inputs. **Pay.com drop-in** shows Pay.com's form with every method in it. |
| Payment methods at checkout | Each payment method is its own option | With card fields. The other choice lists all methods inside one option. |
| List Apple Pay and Google Pay with the other payment methods | Yes | With card fields. |
| Order reference prefix | Empty | Put before the order number in the Pay.com dashboard. Use a different prefix for each site or instance on the same Pay.com account. |
| Saved cards | Yes | Registered customers save cards and pay with them later. |
| Express checkout on product pages, on the cart, in the mini-cart, and at the top of the checkout page | Yes | [Express checkout](#express-checkout) buttons, one preference for each place. |
| Late payments | Refund a payment the order can no longer take | What happens to a payment that completes after its order failed, when the order can't be reopened. The other choice keeps it and holds the order for review. |
| Payment sessions per visitor per 15 minutes | 20 | How many payments one visitor can start. |
| Fail unpaid orders after (minutes) | 60 | When an unpaid order is failed and its items go back in stock. |
| Headless: return page URL | Empty | PWA Kit: the page customers come back to after paying. |
| Headless: card saved page URL | Empty | PWA Kit: the page customers come back to after adding a card. |

### Jobs

The import adds these jobs:

| Job | Runs | What it does |
|---|---|---|
| `PayCom-ProcessWebhooks` | Every minute | Processes Pay.com's webhook events. |
| `PayCom-Reconcile` | Every 15 minutes | Checks open payments with Pay.com and fails unpaid orders. |
| `PayCom-CaptureShipped` | Every 15 minutes | Captures authorized orders that have shipped. |
| `PayCom-RefreshPaymentMethods` | Once a day | Reads your account's payment methods. |

## Checkout

With the default settings, the payment step shows the card, Apple Pay, Google Pay and one option for each other method
of your Pay.com account. An option appears only when Pay.com offers it for the order's amount, currency and country,
and a wallet only when the customer's browser supports it. Methods without an option of their own are under **Other
payment methods**. All of them are the one B2C Commerce payment method `PAY_COM`.

- Methods that need more details, such as a bank or a BLIK code, show those inputs at checkout.
- Methods that finish on the provider's site take the customer there and back.
- For Apple Pay and Google Pay, the wallet's button replaces **Place order** and pays with the details entered at
  checkout.
- The order summary, the confirmation and the order history show which method paid.
- A customer who leaves an unpaid order, back to the cart or the checkout, gets the basket back.

If card fields can't be used for an order, the checkout shows Pay.com's drop-in instead.

### Express checkout

Apple Pay and Google Pay buttons let customers pay without filling in the checkout. The wallet provides the email, phone
and addresses. B2C Commerce calculates shipping and tax for the address and validates the order as usual.

- On a product page, the button buys only that product. The customer's basket stays as it was.
- On the cart, in the mini-cart and at the top of the checkout, it buys the whole basket.

At the top of the checkout, the buttons appear above the first card of the page. To put them somewhere else, add an
element with the attribute `data-pay-com-checkout-express` to your template.

### Apple Pay domain

Apple Pay works only on domains registered with Apple. The storefront must be on HTTPS at the root of its domain.

1. In **Merchant Tools** → **SEO** → **Static Mapping**, map
   `/.well-known/apple-developer-merchantid-domain-association` to the `PayDotCom-AppleDomain` controller.
2. In **Settings and Connect**, check the domain under **Apple Pay** and click **Register for Apple Pay**.

This registers the domain in the environment that **Sandbox mode** selects. Register it again when you go live.

## Saved cards

Registered customers can save a card in **My Account**, or while paying with Pay.com's drop-in, and pay with it later.
Card fields don't save cards at checkout.

Pay.com stores the card. B2C Commerce stores its brand, last four digits, expiry date and an ID that works only with
your Pay.com account. Deleting a card in **My Account** also deletes it at Pay.com.

## Orders

### Order status

| Payment | Order |
|---|---|
| Order created, not paid yet | `CREATED`, not placed |
| Paid | Placed as `NEW`, confirmed, payment status `PAID`, ready to export |
| Authorized, not captured | Placed as `NEW`, confirmed, not paid, ready to export |
| Waiting for funds, such as a bank debit | Placed as `NEW`, not confirmed and not exported until the funds arrive. Cancelled if they don't. |
| Failed | `FAILED`. The customer gets the basket back. |
| Needs your review | Placed, not confirmed and not exported, with the reason on the order |

SFRA sends the confirmation email once the payment is made or authorized.

The cartridges learn the result when the customer returns, from the webhook, and from a check every 15 minutes. An order
is settled even when the customer closes the browser after paying.

A payment that completes after its order failed reopens the order if its items are still in stock. Otherwise the **Late
payments** preference decides.

### Pay.com orders

**Merchant Tools** → **Pay.com** → **Orders** lists the site's Pay.com orders. Open one to use these actions:

| Action | What it does |
|---|---|
| Capture | Captures all or part of an authorized payment. |
| Void | Gives the reserved amount back to the customer. |
| Refund | Refunds all or part of a payment. |
| Accept | Keeps a payment that needs review and confirms the order. |
| Deny and refund | Returns a payment that needs review and cancels the order. |
| Mark the failed refund as handled | Closes a refund that the bank rejected, after you settled it with the customer. |

### Authorize and capture

With **Capture** set to **Authorize only; capture later**, the payment is reserved.

- Capture it under **Pay.com** → **Orders**, or by setting the order's shipping status to `SHIPPED` when **Capture when
  the order ships** is on.
- Cancelling the order releases the authorization.
- Capture within seven days. After that the authorization expires and the order is cancelled.

### Refunds

A refund made in the Pay.com dashboard is added to the order. If a bank rejects a refund, the order stays listed under
**Pay.com** → **Orders** until you mark it as handled.

### Orders to review

An order is held for review when the amount or currency paid doesn't match the order, or when the payment is disputed.
Check the payment in the Pay.com dashboard, then use **Accept** or **Deny and refund**. Cancelling the order also
returns the money.

## PWA Kit

### 1. Set up B2C Commerce

1. In **Administration** → **Global Preferences** → **Feature Switches**, turn on hook execution for the Commerce API.
2. Activate the code version again after you change the cartridge path. This registers the `pay-com` Custom API.
3. Add the scope `c_pay_com_checkout` to your storefront's SLAS client, and to `commerceAPI.parameters.scope` in the
   app's `config/default.js`.
4. Set **Headless: return page URL** and **Headless: card saved page URL** to pages of your storefront, on HTTPS.

### 2. Install the package

Copy the `pwa-kit` folder into your project and install it:

```bash
npm install ./pwa-kit
```

Copy its `logos` folder to your app's static files if you want to show the payment methods' logos.

### 3. Create the API client

```js
import {useMemo} from 'react'
import {useAccessToken, useCommerceApi} from '@salesforce/commerce-sdk-react'
import {getAppOrigin} from '@salesforce/pwa-kit-react-sdk/utils/url'
import {createPayComApi} from '@pay-com/sfcc-pwa-kit'

export function usePayComApi() {
    const {getTokenWhenReady} = useAccessToken()
    const {clientConfig} = useCommerceApi().shopperOrders
    const {shortCode, organizationId, siteId, locale} = clientConfig.parameters
    return useMemo(() => createPayComApi({
        shortCode,
        organizationId,
        siteId,
        locale,
        getAccessToken: getTokenWhenReady,
        baseUrl: `${getAppOrigin()}/mobify/proxy/api/custom/pay-com/v1/organizations/${organizationId}`
    }), [clientConfig, getTokenWhenReady])
}
```

### 4. Show the payment form

On the payment step, add a payment instrument with the payment method `PAY_COM` to the basket (Shopper Baskets,
`addPaymentInstrumentToBasket`). Then show the form, and use its `pay` for **Place order**:

```jsx
import {PayComPaymentForm, methodFieldMessages, usePayComCheckout} from '@pay-com/sfcc-pwa-kit'

const api = usePayComApi()
const intl = useIntl()
const {data: basket} = useCurrentBasket()
const {shopperOrders} = useCommerceApi()
const {getTokenWhenReady} = useAccessToken()
const queryClient = useQueryClient()
const navigate = useNavigation()

const payment = usePayComCheckout({
    api,
    basketId: basket?.basketId,
    createOrder: async (basketId) => shopperOrders.createOrder({
        body: {basketId},
        headers: {authorization: `Bearer ${await getTokenWhenReady()}`}
    }),
    onBasketBack: () => queryClient.invalidateQueries(),
    onPaid: (orderNo) => navigate(`/checkout/confirmation/${orderNo}`),
    fields: {
        inheritStyleFrom: 'input.chakra-input',
        logos: '/static/pay-com-logos/',
        messages: methodFieldMessages(intl),
        prefill: () => ({
            email: basket?.customerInfo?.email,
            phone: basket?.billingAddress?.phone,
            first_name: basket?.billingAddress?.firstName,
            last_name: basket?.billingAddress?.lastName,
            country: basket?.billingAddress?.countryCode
        })
    }
})

return (
    <>
        {payment.options.map((option) => (
            <Radio
                key={option.type}
                isChecked={payment.selected === option.type}
                onChange={() => payment.select(option.type)}
            >
                {option.logo && <img src={option.logo} alt="" height="24" />} {option.name}
            </Radio>
        ))}
        <PayComPaymentForm checkout={payment} />
        {!payment.walletPicked && (
            <Button isDisabled={!payment.ready || payment.busy} onClick={() => payment.pay()}>
                Place order
            </Button>
        )}
        {payment.error && <Alert status="error">{payment.error}</Alert>}
    </>
)
```

Two things to watch:

- Create the order with the Shopper Orders client, as above, and not with `useShopperOrdersMutation('createOrder')`. The
  mutation reloads the basket, which is gone once there is an order, before the customer has paid.
- Keep the checkout on the page while `payment.busy` is true, even when there is no basket. The Retail React App shows
  `<CheckoutSkeleton />` at that point, which removes the form.

`usePayComCheckout` returns:

| Value | What it is |
|---|---|
| `ready`, `busy`, `error` | The form's state. `error` is a message for the customer. |
| `pay({ savedCardId })` | Creates the order and pays it, with the form or with a saved card. |
| `options` | The payment methods to show as options. Empty when they are listed in one option. |
| `selected`, `select(type)` | The picked option. `select` returns `false` when it isn't available. |
| `walletPicked` | A wallet is picked: hide **Place order**. |
| `form`, `method` | Which form is shown (`fields` or `dropin`), and the method it pays with. |

`PayComPaymentForm` takes `labels` for the card inputs (`number`, `expiry`, `cvv`), `labelClassName` and `className`.

### 5. Add the return page

At the URL in **Headless: return page URL**:

```jsx
import {usePayComReturn} from '@pay-com/sfcc-pwa-kit'

usePayComReturn({
    api,
    token: new URLSearchParams(location.search).get('t'),
    onConfirm: (orderNo, message) =>
        navigate(`/checkout/confirmation/${orderNo}`, 'push', {state: {paymentMessage: message}}),
    onPayment: (message) => navigate('/checkout', 'replace', {state: {paymentMessage: message}}),
    onCart: (message) => navigate('/cart', 'replace', {state: {paymentMessage: message}})
})
```

Show the message on those pages. `onConfirm` has one when a bank payment is still being processed, so the customer
doesn't pay again. Reload the basket and order queries on this page: a failed payment gives the basket back.

### 6. Express checkout

```jsx
import {PayComExpressButtons} from '@pay-com/sfcc-pwa-kit'

<PayComExpressButtons
    api={api}
    basketId={basket?.basketId}
    scope="cart"
    createOrder={createOrder}
    onPaid={(orderNo) => navigate(`/checkout/confirmation/${orderNo}`)}
    onError={showError}
    onBasketBack={() => queryClient.invalidateQueries()}
/>
```

- `scope` is `cart`, `minicart`, `checkout` (above the customer's details) or `product`.
- On a product page, create a temporary basket for the product (`createBasket` with `temporaryBasket: true`) and pass
  its ID. Create a new one in `onBasketBack`.
- `createOrder` is the function from step 4. Keep the buttons on the page until the payment is done.

### 7. Saved cards

```js
const cards = await api.savedCards()       // pass a card's uuid as savedCardId to payment.pay()
await api.syncSavedCards()                 // reads them from Pay.com again
await api.deleteSavedCard(cards[0].uuid)   // also deletes the card at Pay.com
```

`api.startCardSetup()` and `api.finishCardSetup()` add a card on an account page.

### The Custom API

The package calls these endpoints under
`https://{shortCode}.api.commercecloud.salesforce.com/custom/pay-com/v1/organizations/{organizationId}`, with the
customer's SLAS token and the `siteId` and `locale` query parameters. Other headless storefronts can call them too.

| Endpoint | What it does |
|---|---|
| `POST /baskets/{basketId}/payment-session` | The basket's payment session and the checkout settings |
| `POST /orders/{orderNo}/payment-session` | After `createOrder`: sets the session to the order's exact total |
| `POST /returns` | Confirms the payment on the return page and says where to go next |
| `POST /baskets/{basketId}/express-quote`, `/express-payer` | Prices the basket at the wallet's address, then fills in the customer's details |
| `GET /saved-cards`, `POST /saved-cards/sync`, `DELETE /saved-cards/{cardId}` | The customer's saved cards |
| `POST /saved-cards/setup`, `POST /saved-cards/setup-result` | Adds a card |

Errors follow RFC 9457. Their `title` is a message for the customer.

## Not supported

- Subscriptions. B2C Commerce has none of its own.
- SiteGenesis storefronts.

## Data and external services

| Host | Used for |
|---|---|
| `js.pay.com`, and `js.staging.pay.com` in sandbox mode | The checkout loads Pay.com's JavaScript and payment frames. B2C Commerce downloads Apple's domain file from here at most once a day. |
| `api.pay.com`, and `api.sandbox.pay.com` in sandbox mode | B2C Commerce creates, confirms, captures and refunds payments, manages saved cards and registers your Apple Pay domain. |

B2C Commerce sends Pay.com the order's amount, currency and number, the billing and shipping details, and a random ID
for the customer.

If your storefront has a Content Security Policy, allow these hosts. The wallets and Click to Pay load their own
scripts.

| Directive | Hosts |
|---|---|
| `script-src` | `*.pay.com`, `pay.google.com`, `applepay.cdn-apple.com`, `www.paypal.com`, `www.sandbox.paypal.com`, `www.paypalobjects.com`, `secure.checkout.visa.com`, `sandbox.secure.checkout.visa.com` |
| `frame-src` | `*.pay.com`, `pay.google.com`, `www.paypal.com`, `www.sandbox.paypal.com`, `secure.checkout.visa.com`, `sandbox.secure.checkout.visa.com`, `src.mastercard.com`, `sandbox.src.mastercard.com`, `vts.auth.visa.com`, `sbx.vts.auth.visa.com`, `embed.lottiefiles.com` |
| `connect-src` | `*.pay.com`, `pay.google.com`, `google.com`, `www.paypal.com`, `www.sandbox.paypal.com`, `secure.checkout.visa.com`, `sandbox.secure.checkout.visa.com`, `src.mastercard.com`, `sandbox.src.mastercard.com` |
| `img-src` | `*.pay.com`, `www.gstatic.com`, `www.paypalobjects.com`, `t.paypal.com`, `assets.mastercard.com`, `*.assets.mastercard.com` |
| `form-action` | `*.pay.com` |

See Pay.com's [privacy policy](https://pay.com/legal/privacy-policy).

## Troubleshooting

| Problem | What to check |
|---|---|
| Pay.com doesn't show at checkout | **Enabled** is on, `PAY_COM` is an enabled payment method, and the environment that **Sandbox mode** selects has a key. **Settings and Connect** says which key is missing. |
| A key isn't accepted | The key matches the environment and is for one workspace. For a live key, the instance's IP addresses are allowed. |
| A payment method is missing | It is turned on in the Pay.com dashboard, and available for the order's currency, country and amount. Click **Refresh** under **Your payment methods**. |
| A payment method's option doesn't show on SFRA | Your storefront has its own `paymentOptionsContent.isml`. Merge the Pay.com version into it. |
| Apple Pay doesn't show | The static mapping, the domain's registration in the current environment, HTTPS, and whether the browser supports Apple Pay. |
| Orders are paid only after some minutes | The webhook's URL, events and secret, and that `PayCom-ProcessWebhooks` runs. |
| Orders stay `CREATED` after a payment | `PayCom-Reconcile` runs without errors. |
| "Too many payment attempts" | A customer started more payment sessions than the preference allows. |

The logs of the service `pay_com.http` have each call's method, path and status. Keys, secrets and card data are never
logged.

## Uninstall

Set **Enabled** to **No** and wait until open orders are settled. Then remove the cartridges from the cartridge paths and
delete the four jobs. Keep the order attributes: older orders use them. Delete the API key and the webhook endpoint in
the Pay.com dashboard as well.

## Support

- [Documentation](https://docs.pay.com/payments/plugins/salesforce-commerce-cloud)
- Contact Pay.com support from your [dashboard](https://dashboard.pay.com). Don't post API keys or customer data in
  GitHub issues.

## License

[MIT](LICENSE)
