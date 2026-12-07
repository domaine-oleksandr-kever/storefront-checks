const test = require("node:test");
const assert = require("node:assert/strict");
const { stepDependsOn, describeBlocks } = require("../dist/blocks");

test("requests a step depends on", () => {
  assert.equal(stepDependsOn("https://shop.example/cart/add.js", false), true);
  assert.equal(stepDependsOn("https://shop.example/fr/cart/change.js", false), true);
  assert.equal(stepDependsOn("https://shop.example/cart.js", false), true);
  assert.equal(stepDependsOn("https://shop.example/cart", false), true);
  const pdp = "https://shop.example/products/a-handle";
  assert.equal(stepDependsOn("https://shop.example/products/a-handle?variant=1&section_id=main", false, pdp), true);
  assert.equal(stepDependsOn("https://shop.example/fr/products/a-handle.js", false, pdp), true);
  assert.equal(stepDependsOn("https://shop.example/?sections=cart-drawer", false, pdp), true);
  assert.equal(stepDependsOn("https://shop.example/collections/all?filter.v.availability=1&section_id=main", false, "https://shop.example/collections/all"), true);
  assert.equal(stepDependsOn("https://shop.example/search?q=x", false, "https://shop.example/search?q=y"), true);
  assert.equal(stepDependsOn("https://shop.example/products/b.js", false, "https://shop.example/collections/all"), true);
  assert.equal(stepDependsOn("https://shop.example/anything", true), true);
});

test("requests no step depends on", () => {
  assert.equal(stepDependsOn("https://shop.example/cdn/shop/files/logo.png", false), false);
  assert.equal(stepDependsOn("https://shop.example/api/collect", false), false);
  assert.equal(stepDependsOn("https://shop.example/cartography", false), false);
  const pdp = "https://shop.example/products/a-handle";
  // Analytics sandboxes carry the page path inside their own path.
  assert.equal(stepDependsOn("https://shop.example/web-pixels@0.1/custom/web-pixel-1@2/sandbox/modern/products/a-handle", false, pdp), false);
  assert.equal(stepDependsOn("https://shop.example/wpm@0.1/sandbox/products/a-handle?x=1", false, pdp), false);
  // Recommendation widgets fetching other products.
  assert.equal(stepDependsOn("https://shop.example/recommendations/products?product_id=1&section_id=related", false, pdp), false);
  assert.equal(stepDependsOn("https://shop.example/products/other-handle?section_id=card", false, pdp), false);
  assert.equal(stepDependsOn("https://shop.example/products/other-handle.js", false, pdp), false);
  assert.equal(stepDependsOn("https://shop.example/collections/all", false, pdp), false);
});

test("message names status, path without query, and count", () => {
  const msg = describeBlocks([
    { status: 429, path: "/cart/add.js" },
    { status: 429, path: "/cart/add.js" },
    { status: 429, path: "/cart.js" },
    { status: "challenge", path: "/products/x" },
  ]);
  assert.match(msg, /^COULD NOT CHECK: /);
  assert.match(msg, /HTTP 429 on \/cart\/add\.js \(2 times\)/);
  assert.match(msg, /HTTP 429 on \/cart\.js \(1 time\)/);
  assert.match(msg, /a challenge page at \/products\/x \(1 time\)/);
});

test("message lists the top 5 paths whole, then how many more, then the other requests", () => {
  const blocks = [];
  for (let i = 1; i <= 8; i++) for (let n = 0; n < 9 - i; n++) blocks.push({ status: 429, path: `/cart/path-${i}-${"x".repeat(60)}` });
  const msg = describeBlocks(blocks, 12);
  assert.match(msg, /HTTP 429 on \/cart\/path-1-x+ \(8 times\)/);
  assert.match(msg, /path-5-x+ \(4 times\), and 3 more; and 12 other requests no step depends on$/);
  assert.doesNotMatch(msg, /path-6/);
});
