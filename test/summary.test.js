const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { summarize } = require("../dist/summary");
const { BLOCK_ANNOTATION } = require("../dist/blocks");

const dir = mkdtempSync(join(tmpdir(), "sc-summary-"));
const config = { target: null, origin: "https://shop.example", themeId: "1", profile: join(dir, "none.md"), outputDir: dir, accessibility: null, visual: false };
const block = { type: BLOCK_ANNOTATION, description: "COULD NOT CHECK: the store refused requests this scenario depends on: HTTP 429 on /cart/add.js (1 time)" };

function spec(title, status, { tags = [], annotations = [], message = "cart add was refused (HTTP 429)" } = {}) {
  const passed = status === "passed";
  return {
    title,
    tags,
    tests: [{ projectName: "functional", status: passed ? "expected" : tags.includes("pending") ? "expected" : "unexpected", results: [{ status, errors: passed ? [] : [{ message }], annotations }] }],
  };
}

function run(specs) {
  const file = join(dir, `report-${Math.random()}.json`);
  writeFileSync(file, JSON.stringify({ suites: [{ title: "bag.feature", specs }] }));
  return summarize(config, file, []);
}

test("failed with a relevant store refusal is could not check, exit 2", () => {
  const { rows, exitCode } = run([spec("adds", "failed", { annotations: [block] })]);
  assert.equal(rows[0].outcome, "could not check");
  assert.match(rows[0].message, /HTTP 429 on \/cart\/add\.js \(1 time\)/);
  assert.equal(exitCode, 2);
});

test("failed without a refusal stays a failure, exit 1", () => {
  const { rows, exitCode } = run([spec("adds", "failed")]);
  assert.equal(rows[0].outcome, "fail");
  assert.equal(exitCode, 1);
});

test("passed stays pass even with a refusal recorded", () => {
  const { rows, exitCode } = run([spec("adds", "passed", { annotations: [block] })]);
  assert.equal(rows[0].outcome, "pass");
  assert.equal(exitCode, 0);
});

test("a pending scenario failing with a refusal is could not check", () => {
  const { rows } = run([spec("adds", "failed", { tags: ["pending"], annotations: [block] })]);
  assert.equal(rows[0].outcome, "could not check");
});

const { REFUSALS_ANNOTATION, BACKOFF_ANNOTATION, STOPPED_ANNOTATION, NOT_RETRIED_ANNOTATION } = require("../dist/blocks");

test("refused, backed off, refused again: could not check, the rest not run, summary says so", () => {
  const blocked = {
    title: "adds",
    tags: [],
    tests: [{
      projectName: "functional",
      status: "unexpected",
      results: [
        { status: "failed", errors: [{ message: "x" }], annotations: [{ type: REFUSALS_ANNOTATION, description: "2" }, block] },
        { status: "failed", errors: [{ message: "x" }], annotations: [{ type: BACKOFF_ANNOTATION, description: "60" }, { type: REFUSALS_ANNOTATION, description: "1" }, block] },
      ],
    }],
  };
  const skipped = {
    title: "removes",
    tags: [],
    tests: [{ projectName: "functional", status: "skipped", results: [{ status: "skipped", errors: [], annotations: [{ type: STOPPED_ANNOTATION }, { type: "skip", description: "not run: the store kept refusing after one backoff, so the run stopped" }] }] }],
  };
  const { rows, exitCode, markdown, refusals } = run([blocked, skipped]);
  assert.deepEqual(refusals, { refused: 3, other: 0, requests: [], backoffs: 1, backoffSeconds: 60, stopped: true });
  assert.equal(rows.find((r) => r.scenario === "adds").outcome, "could not check");
  assert.equal(rows.find((r) => r.scenario === "removes").outcome, "not run");
  assert.match(rows.find((r) => r.scenario === "removes").message, /kept refusing/);
  assert.equal(exitCode, 2);
  assert.match(markdown, /refused 3 requests/);
  assert.match(markdown, /backed off 1 time \(60 s in total\)/);
  assert.match(markdown, /remaining scenarios were not run/);
});

test("refused then passed after the backoff is a pass", () => {
  const spec = { title: "adds", tags: [], tests: [{ projectName: "functional", status: "flaky", results: [
    { status: "failed", errors: [{ message: "x" }], annotations: [block] },
    { status: "passed", errors: [], annotations: [{ type: BACKOFF_ANNOTATION, description: "60" }] },
  ] }] };
  const { rows, exitCode } = run([spec]);
  assert.equal(rows[0].outcome, "pass");
  assert.equal(exitCode, 0);
});

test("a repeated failure keeps the first attempt's step and message", () => {
  const spec = { title: "adds", tags: [], tests: [{ projectName: "functional", status: "unexpected", results: [
    { status: "failed", errors: [{ message: "variant unchanged" }], steps: [{ title: "Then the selected variant is different", error: {} }], annotations: [] },
    { status: "failed", errors: [{ message: "repeat" }], annotations: [{ type: NOT_RETRIED_ANNOTATION }] },
  ] }] };
  const { rows } = run([spec]);
  assert.equal(rows[0].outcome, "fail");
  assert.match(rows[0].message, /variant unchanged/);
  assert.equal(rows[0].step, "Then the selected variant is different");
});

const { OBSERVED_ANNOTATION } = require("../dist/blocks");
const { SIGNED_REFUSAL_HINT } = require("../dist/crawler");

test("observed values go into the row for passing scenarios, not into the markdown table", () => {
  const observed = { type: OBSERVED_ANNOTATION, description: JSON.stringify({ count: 24, filterCount: 7, addedVariantId: "123" }) };
  const { rows, markdown } = run([spec("filters", "passed", { annotations: [observed] })]);
  assert.deepEqual(rows[0].observed, { count: 24, filterCount: 7, addedVariantId: "123" });
  assert.doesNotMatch(markdown, /filterCount|123/);
});

const { signatureStatus } = require("../dist/crawler");
const { REFUSED_LIST_ANNOTATION, describeBlocks } = require("../dist/blocks");

const NOW = Date.parse("2026-12-06T12:00:00Z");
const sigCfg = (expires) => ({ inputEnv: "A", signatureEnv: "B", ...(expires ? { expires } : {}) });
const sigEnv = { A: 'sig1=("@authority");keyid="FAKE"', B: "sig1=:RkFLRQ==:" };
const status = (cfg, env = sigEnv) => signatureStatus(cfg, env, NOW);
const refusedAnnotations = (n, other = 0, status = 429, path = "/cart/add.js") => [
  { type: REFUSALS_ANNOTATION, description: String(n) },
  { type: REFUSED_LIST_ANNOTATION, description: JSON.stringify({ requests: [{ status, path, count: n }], other }) },
  { type: BLOCK_ANNOTATION, description: describeBlocks(Array.from({ length: n }, () => ({ status, path })), other) },
];
function render(specs, sig, cfg = config) {
  const file = join(dir, `report-${Math.random()}.json`);
  writeFileSync(file, JSON.stringify({ suites: [{ title: "bag.feature", specs }] }));
  return summarize({ ...cfg, crawlerSignature: sig.state === "not configured" ? null : sigCfg() }, file, [], NOW, sig);
}
const statusLine = (md) => md.split("\n")[3];
const tableStart = (md) => md.indexOf("| Result |");

test("green run with a valid signature: status line only, no callout, no warning", () => {
  const { markdown, exitCode, signature } = render([spec("adds", "passed")], status(sigCfg("2027-03-01")));
  assert.equal(exitCode, 0);
  assert.equal(statusLine(markdown), "Store: `shop.example` · Theme: `1` · Crawler signature: in use, expires on 2027-03-01 (UTC)");
  assert.doesNotMatch(markdown, /^> /m);
  assert.doesNotMatch(markdown, /Warning/);
  assert.deepEqual([signature.state, signature.expires, signature.source, signature.transport], ["in use", "2027-03-01", "config", "refetch"]);
});

test("green run with the signature expiring within 14 days: one warning line, no callout", () => {
  const { markdown } = render([spec("adds", "passed")], status(sigCfg("2026-12-16")));
  assert.match(statusLine(markdown), /Crawler signature: in use, expires in 10 days \(on 2026-12-16, UTC\)$/);
  assert.equal(markdown.match(/^\*\*Warning:\*\* The crawler signature expires in 10 days/gm).length, 1);
  assert.doesNotMatch(markdown, /^> /m);
});

test("callout: refused, no signature configured", () => {
  const { markdown, exitCode } = render([spec("adds", "failed", { annotations: refusedAnnotations(3) })], status(null));
  assert.equal(exitCode, 2);
  assert.match(statusLine(markdown), /Crawler signature: not configured$/);
  const callout = markdown.match(/^> (.*)$/m)[1];
  assert.match(callout, /^\*\*Most likely cause: .*\*\* The store refused 3 requests \(HTTP 429\)\. Unsigned automation gets the strictest limits\. Ask the store owner for a crawler signature\.$/);
  assert.ok(markdown.indexOf("> **Most likely") < tableStart(markdown));
});

test("callout: refused while a valid signature was in use", () => {
  const { markdown } = render([spec("adds", "failed", { annotations: refusedAnnotations(2, 0, 403), message: "cart add was refused" })], status(sigCfg("2027-03-01")));
  assert.match(markdown, /^> \*\*Most likely cause: .*\*\* The store refused 2 signed requests \(HTTP 403\)\. Check the signature is for this store's domain; if it is, the store's limit was reached — run less often or contact Shopify Support with the request list from the run's artifact `failure-details`\.$/m);
});

test("callout: a verification page, advice by signature state", () => {
  const challenged = () => [spec("adds", "failed", { message: "COULD NOT CHECK: storefront showed a challenge page for /products/x" })];
  const unsigned = render(challenged(), status(null)).markdown;
  assert.match(unsigned, /^> \*\*Most likely cause: the store showed a verification page\.\*\* .*Ask the store owner for a crawler signature\.$/m);
  const signed = render(challenged(), status(sigCfg())).markdown;
  assert.match(statusLine(signed), /Crawler signature: configured, expiry unknown \(the Signature-Input secret has no expires parameter — check that the whole value was pasted\)$/);
  assert.match(signed, /^> \*\*Most likely cause: the store showed a verification page\.\*\* .*The requests were signed\. Check the signature is for this store's domain/m);
});

test("callout: expired and missing secret come from the signature, with no page opened", () => {
  const expired = summarize({ ...config, crawlerSignature: sigCfg("2026-01-01") }, null, [], NOW, status(sigCfg("2026-01-01")));
  assert.equal(expired.exitCode, 2);
  assert.equal(statusLine(expired.markdown), "Store: `shop.example` · Theme: `1` · Crawler signature: expired on 2026-01-01 (UTC)");
  assert.match(expired.markdown, /^> \*\*Could not check: the crawler signature has expired\.\*\* The crawler signature expired on 2026-01-01\. A store admin must create a new one \(Online Store > Preferences > Crawler access\) and the two secrets must be replaced\. No pages were opened\.$/m);
  assert.match(expired.markdown, /0 failed, 1 could not check, 0 passed/);
  const missing = summarize({ ...config, crawlerSignature: sigCfg() }, null, [], NOW, status(sigCfg(), { A: "x" }));
  assert.match(missing.markdown, /^> \*\*Could not check: a crawler signature secret is missing\.\*\* .*`B` is not set or empty\. In GitHub Actions, add it as a repository secret/m);
  assert.deepEqual([missing.signature.state, missing.signature.expires, missing.signature.source], ["secret missing", null, null]);
});

test("no callout for a failure, a theme mismatch, or a refusal the retry got past", () => {
  assert.doesNotMatch(render([spec("adds", "failed")], status(null)).markdown, /^> /m);
  assert.doesNotMatch(render([spec("adds", "failed", { message: "COULD NOT CHECK: storefront served theme 2, expected 1" })], status(null)).markdown, /^> /m);
  const passedAfter = { title: "adds", tags: [], tests: [{ projectName: "functional", status: "flaky", results: [
    { status: "failed", errors: [{ message: "x" }], annotations: refusedAnnotations(1) },
    { status: "passed", errors: [], annotations: [{ type: BACKOFF_ANNOTATION, description: "60" }] },
  ] }] };
  assert.doesNotMatch(render([passedAfter], status(null)).markdown, /^> /m);
});

test("every counted outcome has a row: accessibility pages not run in report mode", () => {
  const a11y = (name) => ({ title: `accessibility: ${name}`, tags: [], tests: [{ projectName: "accessibility", status: "skipped", results: [{ status: "skipped", errors: [], annotations: [] }] }] });
  const skipped = (name) => ({ title: name, tags: [], tests: [{ projectName: "functional", status: "skipped", results: [{ status: "skipped", errors: [], annotations: [] }] }] });
  const cfg = { ...config, accessibility: { pages: ["home", "product", "collection"], failOn: [], mode: "report" } };
  const { markdown } = render([skipped("a"), skipped("b"), skipped("c"), skipped("d"), a11y("home"), a11y("product"), a11y("collection")], status(null), cfg);
  assert.match(markdown, /, 7 not run$/m);
  assert.equal(markdown.split("\n").filter((l) => l.startsWith("| not run |")).length, 7);
  for (const page of ["home", "product", "collection"]) assert.match(markdown, new RegExp(`\\| not run \\| accessibility \\| accessibility: ${page} \\|`));
});

test("refusal list: message never cut mid-item, other requests a plain total, full list in results", () => {
  const blocks = [];
  for (let i = 1; i <= 7; i++) for (let n = 0; n < 8 - i; n++) blocks.push({ status: 429, path: `/cart/${i}/${"p".repeat(40)}` });
  const { groupBlocks } = require("../dist/blocks");
  const annotations = [
    { type: REFUSALS_ANNOTATION, description: String(blocks.length) },
    { type: REFUSED_LIST_ANNOTATION, description: JSON.stringify({ requests: groupBlocks(blocks), other: 9 }) },
    { type: BLOCK_ANNOTATION, description: describeBlocks(blocks, 9) },
  ];
  const { rows, refusals, markdown } = render([spec("adds", "failed", { annotations, message: "e".repeat(700) })], status(null));
  assert.match(rows[0].message, /\(3 times\), and 2 more; and 9 other requests no step depends on \/ e+…$/);
  assert.equal(rows[0].refused.length, 7);
  assert.equal(refusals.requests.length, 7);
  assert.equal(refusals.other, 9);
  assert.equal(refusals.refused, 28);
  assert.match(markdown, /refused 28 requests the checks depend on during this run\*\* \(and 9 other requests\)/);
});
