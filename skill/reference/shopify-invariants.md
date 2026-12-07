# Shopify invariants

What you may rely on for any Shopify Online Store theme, and what is only common. Treat
everything in the second list as a hypothesis to verify on the store in front of you.

## True on any theme

- **Password page.** A protected storefront redirects to `/password`. The package unlocks it
  with the password from the environment; the field is often `type="text"`, so it is found by
  role, not by type.
- **Theme pin.** `?preview_theme_id=<id>` serves an unpublished theme. The redirect to
  `/password` drops it, so the package reopens the pinned URL after unlocking.
  `window.Shopify.theme.id` is the theme actually served; `snapshot` prints it. If it differs
  from the theme the run prints at its start (the theme under test), nothing you see belongs to the theme under test: stop and report.
- **Cart data.** `GET /cart.js` returns the cart as JSON: `item_count` and `items` with
  `variant_id`, `quantity` and `final_line_price`. Reading it changes nothing.
- **Add to cart request.** Adding a product posts to `/cart/add` (or `/cart/add.js`) with the
  variant `id` and a `quantity`, as a form, multipart or JSON body. The package watches this
  request and remembers what was really sent.
- **URLs.** Products live at `/products/<handle>`, collections at `/collections/<handle>`,
  search at `/search?q=<term>`.

## Common, not guaranteed

- The product form is `form[action*="/cart/add"]` and keeps the selected variant id in an
  `input[name="id"]`, inside the form or tied to it with `form="<form id>"`. The package reads
  the id from the form that owns the visible "add to bag" button. If the theme keeps it somewhere
  else, the bag steps cannot be used as they are: report "needs a new step".
- The variant id does **not** usually sit on the Add to bag button, and the URL does not always
  get `?variant=` after a choice.
- After a variant choice, the product form re-renders a moment later and may reset the quantity.
  The package's option step waits for the id to settle; never add your own wait.
- The bag opens as a panel (drawer) with the dialog role; some themes go to `/cart` instead.
- Bag lines carry the variant id in an attribute (often a remove button or quantity control).
- `/collections/all` lists every product.
- `window.ShopifyAnalytics.meta.product` describes the product on a product page, including its
  number of variants. That number is not the number of choices the shopper sees: see combined
  listings below.
- Option choices (colour, size) are radio buttons inside a group named after the option. The
  group's accessible name may include the selected value, such as `Color: "Ruby"`.
- **Combined listings (sibling products).** Some stores make each shade or colour a separate
  product and join them in one picker on the product page. Each product then reports 1 variant,
  yet choosing another value still changes the variant id the form sends (and may change the
  URL's handle). Judge an option by "choosing another value changes the id that will be sent",
  never by the variant count.

## Store behaviour to expect

- Free samples or gifts are added to the bag automatically, sometimes seconds later. Never
  assert totals or counts of the whole bag.
- Region, newsletter and cookie popups appear on some page loads and not others. They belong in
  the element map's `overlays`.
- Apps inject parts of the page (filters, reviews, loyalty, chat). They differ per store; an
  app's markup can change without a theme release.
- Menu links on test stores are often placeholders; open pages by path.
- Bot protection answers 403 or 429 or shows a challenge page. That is "could not check".
- `networkidle` never settles on most storefronts; the package does not wait on it.
