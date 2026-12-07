const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { chromium } = require("@playwright/test");
const { daysLeft, expiryWarning, signatureStatus, signatureLabel, signatureInputExpiry, resolveSignature, redact, withSignedHint, installSignature, signedGet, SIGNED_REFUSAL_HINT } = require("../dist/crawler");

// Fake values only; the quotes match the shape of a real Signature-Input.
const INPUT = 'sig1=("@authority" "signature-agent");created=1;keyid="FAKEKEYID9";tag="web-bot-auth"';
const SIGNATURE = "sig1=:RkFLRVNJR05BVFVSRVZBTFVF:";
const FRAGMENTS = ["FAKEKEYID9", "RkFLRVNJR05BVFVSRVZBTFVF"];
const cfg = { inputEnv: "TEST_SIG_INPUT", signatureEnv: "TEST_SIG" };
const env = { TEST_SIG_INPUT: INPUT, TEST_SIG: SIGNATURE };
const day = (s) => Date.parse(`${s}T12:00:00Z`);
const core = ({ state, expires, source, missing, daysLeft }) => ({ state, expires, source, missing, ...(daysLeft === undefined ? {} : { daysLeft }) });

test("missing or empty variable is a setup error naming it, never a silent unsigned run", () => {
  assert.throws(() => resolveSignature(cfg, { TEST_SIG_INPUT: INPUT }), /TEST_SIG is not set or empty/);
  assert.throws(() => resolveSignature(cfg, { TEST_SIG_INPUT: " ", TEST_SIG: "" }), /TEST_SIG_INPUT and TEST_SIG are not set/);
  const h = resolveSignature(cfg, env);
  assert.deepEqual(h, { "Signature-Input": INPUT, Signature: SIGNATURE, "Signature-Agent": '"https://shopify.com"' });
});

test("expiry: warning under 14 days, setup error once past", () => {
  const now = day("2026-12-06");
  assert.equal(daysLeft("2026-12-06", now), 0);
  assert.equal(daysLeft("2026-12-20", now), 14);
  const status = (expires) => signatureStatus({ ...cfg, expires }, env, now);
  assert.equal(status("2026-12-20").state, "in use");
  assert.equal(expiryWarning(status("2026-12-20")), undefined);
  assert.match(expiryWarning(status("2026-12-19")), /in 13 days/);
  assert.match(expiryWarning(status("2026-12-06")), /today/);
  assert.equal(status("2026-12-05").state, "expired");
  assert.doesNotThrow(() => resolveSignature({ ...cfg, expires: "2026-12-06" }, env, now));
  assert.throws(() => resolveSignature({ ...cfg, expires: "2026-12-05" }, env, now), /expired on 2026-12-05/);
});

// A fake Signature-Input with created= and expires= as unix seconds, as Web Bot Auth writes them.
const inputExpiring = (unix) => `sig1=("@authority" "signature-agent");created=1764000000;expires=${unix};keyid="FAKEKEYID9";tag="web-bot-auth"`;

test("expiry is read from the Signature-Input value first, then the config, else unknown; only the date leaves", () => {
  const now = day("2026-12-06");
  const at = (iso) => Date.parse(iso) / 1000;
  assert.equal(signatureInputExpiry(inputExpiring(at("2027-02-01T08:30:00Z"))), Date.parse("2027-02-01T08:30:00Z"));
  for (const bad of [INPUT, undefined, "", 'sig1=();expires=abc;keyid="x"', 'sig1=();expires=12', 'sig1=();expires=99999999999;keyid="x"', 'sig1=();keyid="expires=1800000000"']) {
    assert.equal(signatureInputExpiry(bad), null, String(bad));
  }
  const withInput = (input, extra = {}) => signatureStatus({ ...cfg, ...extra }, { ...env, TEST_SIG_INPUT: input }, now);
  // The value wins over the config date.
  const fromValue = withInput(inputExpiring(at("2027-02-01T08:30:00Z")), { expires: "2026-12-10" });
  assert.deepEqual(core(fromValue), { state: "in use", expires: "2027-02-01", source: "signature", missing: [] });
  assert.equal(signatureLabel(fromValue), "in use, expires on 2027-02-01 (UTC)");
  assert.deepEqual(core(withInput(INPUT, { expires: "2026-12-10" })), { state: "expires soon", expires: "2026-12-10", source: "config", missing: [], daysLeft: 4 });
  assert.equal(signatureLabel(withInput(INPUT, { expires: "2026-12-10" })), "in use, expires in 4 days (on 2026-12-10, UTC)");
  assert.deepEqual(core(withInput(INPUT)), { state: "expiry unknown", expires: null, source: null, missing: [] });
  assert.equal(signatureLabel(withInput(INPUT)), "configured, expiry unknown (the Signature-Input secret has no expires parameter — check that the whole value was pasted)");
  // Exact seconds: expired an hour ago today is expired, not "expires today".
  const expired = withInput(inputExpiring(at("2026-12-06T11:00:00Z")));
  assert.equal(expired.state, "expired");
  assert.equal(signatureLabel(expired), "expired on 2026-12-06 (UTC)");
  assert.throws(() => resolveSignature(cfg, { ...env, TEST_SIG_INPUT: inputExpiring(at("2026-12-06T11:00:00Z")) }, now), /expired on 2026-12-06/);
  const missing = signatureStatus(cfg, { TEST_SIG_INPUT: INPUT }, now);
  assert.equal(missing.state, "secret missing");
  assert.equal(signatureLabel(missing), "configured but the secret is missing (TEST_SIG)");
  assert.equal(signatureStatus(null, env, now).state, "not configured");
  const everything = JSON.stringify([fromValue, expired, missing].map((s) => [s, signatureLabel(s)]));
  assert.ok(!everything.includes("FAKEKEYID9") && !everything.includes("1764000000") && !everything.includes(String(at("2027-02-01T08:30:00Z"))));
});

test("redaction covers the raw and the JSON-escaped form; refusal hint only on refusals", () => {
  const text = `${INPUT} ${JSON.stringify({ v: INPUT })} ${SIGNATURE}`;
  const out = redact(text, [INPUT, SIGNATURE]);
  for (const f of FRAGMENTS) assert.ok(!out.includes(f));
  assert.match(withSignedHint("COULD NOT CHECK: storefront answered 429 for /", true), new RegExp(SIGNED_REFUSAL_HINT));
  assert.equal(withSignedHint("COULD NOT CHECK: storefront answered 429 for /", false), "COULD NOT CHECK: storefront answered 429 for /");
  assert.equal(withSignedHint("COULD NOT CHECK: storefront served theme 2, expected 1", true), "COULD NOT CHECK: storefront served theme 2, expected 1");
});

/** A server on 127.0.0.1 or localhost that records the signature headers of every request, by path. */
function server(host, handler) {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push({ method: req.method, path: req.url.split("?")[0], input: req.headers["signature-input"], sig: req.headers["signature"], agent: req.headers["signature-agent"] });
    handler(req, res);
  });
  return new Promise((ok) => s.listen(0, host, () => ok({ s, seen, origin: `http://${host}:${s.address().port}` })));
}
const html = (res, body, status = 200) => {
  res.writeHead(status, { "content-type": "text/html", "access-control-allow-origin": "*" });
  res.end(`<!doctype html><html><head><title>Fake</title></head><body>${body}</body></html>`);
};
const signedOn = (seen, path) => seen.filter((r) => r.path === path).every((r) => r.input === INPUT && r.sig === SIGNATURE && r.agent === '"https://shopify.com"') && seen.some((r) => r.path === path);
const unsigned = (seen) => seen.every((r) => !r.input && !r.sig && !r.agent);

test("host scoping: store host and its primary domain signed, other hosts never, redirects included", async () => {
  const other = await server("localhost", (req, res) => (req.url === "/x.js" ? res.end("window.x = 1") : html(res, "other")));
  const primary = await server("127.0.0.1", (req, res) => html(res, `<h1>primary</h1><script>fetch("/own-b")</script>`));
  const store = await server("127.0.0.1", (req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/canon") return res.writeHead(302, { location: `${primary.origin}/canon` }).end();
    if (u === "/away") return res.writeHead(302, { location: `${other.origin}/landing` }).end();
    if (u === "/cart.js") return res.writeHead(302, { location: `${other.origin}/cart-away` }).end();
    if (u === "/page")
      return html(res, `<script src="${other.origin}/x.js"></script><form id="f" method="post" action="/submit"><input name="q" value="1"></form>
        <script>Promise.all([fetch("/own"), fetch("${other.origin}/xhr").catch(() => 0)]).then(() => document.getElementById("f").submit())</script>`);
    html(res, "<h1>done</h1>");
  });
  // A fulfilled document counts as non-local to Chromium, which then blocks its loopback subresources; real store hosts are public.
  const browser = await chromium.launch({ args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"] });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await installSignature(context, store.origin, resolveSignature(cfg, env));
    const page = await context.newPage();
    await page.goto(`${store.origin}/page`);
    await page.waitForURL(/\/submit$/);
    await page.goto(`${store.origin}/away`);
    await page.goto(`${store.origin}/canon`);
    await page.waitForLoadState("networkidle");
    await signedGet(context, page.request, `${store.origin}/cart.js`);
    for (const path of ["/page", "/own", "/submit", "/away", "/canon", "/cart.js"]) assert.ok(signedOn(store.seen, path), `store ${path} signed`);
    // Redirect hops are followed by the browser unrouted, so the hop onto the primary domain is unsigned (docs/ci.md, "Crawler signature").
    assert.ok(signedOn(primary.seen, "/own-b"), `primary domain signed: ${JSON.stringify(primary.seen)}`);
    assert.deepEqual([...new Set(other.seen.map((r) => r.path))].sort(), ["/cart-away", "/landing", "/x.js", "/xhr"]);
    assert.ok(unsigned(other.seen), "nothing signed for the other host");
  } finally {
    await browser.close();
    for (const x of [other, primary, store]) x.s.close();
  }
});

function project(storeOrigin) {
  const root = mkdtempSync(join(tmpdir(), "sc-crawler-"));
  mkdirSync(join(root, "checks/features"), { recursive: true });
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({
    store: storeOrigin,
    themeId: "1",
    crawlerSignature: { inputEnv: "TEST_SIG_INPUT", signatureEnv: "TEST_SIG" },
    timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1, visibleTimeoutSeconds: 1 },
  }));
  writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/" }, elements: { "search link": { role: "link", name: "Search" }, "broken link": { role: "link", name: "Broken" } } }));
  writeFileSync(join(root, "checks/features/fake.feature"), `Feature: fake store
  Scenario: delayed results page
    Given I open page "home"
    When I click "search link"
    Then I see the text "Results"
    And the bag is empty

  Scenario: store error page
    Given I open page "home"
    When I click "broken link"
    Then I see the text "Results"

  Scenario: fails on purpose
    Given I open page "home"
    Then I see the text "Nowhere to be found"
`);
  return root;
}

function storeServer() {
  return server("127.0.0.1", (req, res) => {
    const u = req.url.split("?")[0];
    const theme = `<script>window.Shopify = { theme: { id: 1, name: "fake", role: "unpublished" } }</script>`;
    if (u === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    if (u === "/broken") return html(res, "<h1>There was a problem loading this website</h1><p>Try refreshing the page.</p>", 500);
    // The results page arrives late, like a slow search: navigation starts 1.2 s after the click, the document about 3.5 s later.
    if (u === "/results") return setTimeout(() => html(res, `${theme}<h1>Results</h1>`), 3500);
    // Echo the signature into the page, so redaction of page snapshots is exercised too.
    html(res, `${theme}<p>sig ${req.headers["signature-input"] ?? ""} ${req.headers["signature"] ?? ""}</p>
      <a href="#" onclick="setTimeout(() => { location.href = '/results' }, 1200); return false">Search</a>
      <a href="/broken?q=lip&options[prefix]=last">Broken</a>`);
  });
}

const cli = join(__dirname, "../dist/cli.js");
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile());

test("fake-server run: store requests signed, nothing written or printed holds the signature, delayed navigation passes", { timeout: 240_000 }, async () => {
  const store = await storeServer();
  try {
    const root = project(store.origin);
    const r = await new Promise((ok) => {
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, [cli, "run"], { cwd: root, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...env, STORE_PASSWORD: "unused-fake" } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (status) => ok({ status, out }));
    });
    const outDir = join(root, ".storefront-checks");
    const results = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8"));
    const row = (name) => results.rows.find((x) => x.scenario.includes(name));
    assert.equal(row("delayed results page").outcome, "pass", r.out.slice(-3000));
    assert.equal(row("fails on purpose").outcome, "fail");
    const broken = row("store error page");
    assert.equal(broken.outcome, "fail");
    assert.equal(broken.message, "The store answered the page `/broken` with a server error (HTTP 500). It showed the platform's generic error page.");
    assert.match(broken.error, /^the store answered with its error page \(HTTP 500\) \/ store errors: HTTP 500 on \/broken \(1 time\) \/ /);
    const md = readFileSync(join(outDir, "summary.md"), "utf8");
    assert.match(md, /<details><summary>Failure details \(1\)<\/summary>[\s\S]*documents loaded: .*\/broken HTTP 500 signed[\s\S]*artifact `failure-details`/);
    assert.ok(!/preview_theme_id=\S* HTTP 30\d/.test(md), "the theme-pin redirect is not listed");
    assert.ok(!md.includes("results.json"), "the comment does not point at results.json");
    const retryContext = files(outDir).find((f) => /fails-on-purpose.*retry1.*error-context\.md$/.test(f));
    if (retryContext) assert.match(readFileSync(retryContext, "utf8"), /not retried: same error/);
    assert.match(r.out, /\(not retried: same error\)/);
    assert.match(r.out, /signature shape: TEST_SIG_INPUT: length 50-150, 1 line, expires no/);
    assert.deepEqual(broken.documents.at(-1), { path: "/broken", status: 500, signed: true });
    assert.deepEqual(results.storeErrors, { count: 1, requests: [{ status: 500, path: "/broken", count: 1, in: ['fake store > store error page (step: Then I see the text "Results")'] }] });
    assert.match(md, /The store answered 1 request with a server error \(HTTP 500 or above\): HTTP 500 on `\/broken` in fake store > store error page \(step: Then I see the text "Results"\)\./);
    assert.match(md, /Page loads: \d+/);
    assert.ok(!JSON.stringify(results).includes("lip"), "query values are not recorded");
    assert.equal(r.status, 1);
    assert.match(readFileSync(join(outDir, "summary.md"), "utf8"), /Crawler signature: configured, expiry unknown \(the Signature-Input secret has no expires parameter/);
    assert.equal(results.signature.state, "expiry unknown");
    assert.equal(results.signature.transport, "refetch");
    assert.equal(results.signature.shape.input.looksLikeSignatureInput, true);
    assert.equal(results.signature.shape.possiblySwapped, false);
    assert.ok(signedOn(store.seen, "/") && signedOn(store.seen, "/cart.js") && signedOn(store.seen, "/results"), "store requests were signed");
    const written = files(outDir);
    assert.ok(written.some((f) => f.endsWith("error-context.md")), "a failed test left its error-context.md");
    assert.ok(!written.some((f) => f.endsWith(".zip")), "no trace archive was written");
    for (const f of written) for (const frag of FRAGMENTS) assert.ok(!readFileSync(f, "utf8").includes(frag), `${f} holds a signature fragment`);
    for (const frag of FRAGMENTS) assert.ok(!r.out.includes(frag), "console output holds a signature fragment");
  } finally {
    store.s.close();
  }
});

/** A GitHub API on 127.0.0.1 that has no comments yet and records what is posted. */
function fakeGitHub() {
  const posted = [];
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "GET") return res.end("[]");
      posted.push({ method: req.method, path: req.url, body: JSON.parse(body).body });
      res.end('{"id":1}');
    });
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, posted, url: `http://127.0.0.1:${s.address().port}` })));
}

async function stoppedRun(sigEnv, expectState) {
  const store = await storeServer();
  const gh = await fakeGitHub();
  try {
    const root = project(store.origin);
    const outDir = join(root, ".storefront-checks");
    // A report from an earlier run must not survive into this one's artifacts.
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "report.json"), "{}");
    const r = spawnSync(process.execPath, [cli, "run"], { cwd: root, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...sigEnv, STORE_PASSWORD: "unused-fake" }, encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.equal(store.seen.length, 0, "no page was opened");
    assert.ok(!existsSync(join(outDir, "report.json")));
    const summary = readFileSync(join(outDir, "summary.md"), "utf8");
    const results = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8"));
    assert.equal(results.exitCode, 2);
    assert.equal(results.signature.state, expectState);
    assert.equal(results.rows[0].outcome, "could not check");
    for (const frag of FRAGMENTS) assert.ok(!summary.includes(frag) && !r.stdout.includes(frag) && !r.stderr.includes(frag));
    // The workflow's comment step runs with only GH_TOKEN and GITHUB_REPOSITORY besides the job's env.
    // Async: the fake GitHub API lives in this process, so a blocking spawn would never get an answer.
    const c = await new Promise((ok) => {
      const child = require("node:child_process").spawn(process.execPath, [cli, "comment", "--pr", "7"], { cwd: root, env: { PATH: process.env.PATH, GH_TOKEN: "fake", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: gh.url } });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => ok({ status, stderr }));
    });
    assert.equal(c.status, 0, c.stderr);
    assert.equal(gh.posted.length, 1);
    assert.equal(gh.posted[0].body, summary);
    return { r, summary, results };
  } finally {
    store.s.close();
    gh.s.close();
  }
}

test("a configured signature with a missing variable opens no page, exits 2, and still writes and posts the summary", async () => {
  const { r, summary } = await stoppedRun({ TEST_SIG_INPUT: INPUT, TEST_SIG: "" }, "secret missing");
  assert.match(r.stderr, /could not check: .*TEST_SIG is not set or empty/);
  assert.match(summary, /Crawler signature: configured but the secret is missing \(TEST_SIG\)/);
  assert.match(summary, /> \*\*Could not check: a crawler signature secret is missing\.\*\* .*`TEST_SIG` is not set or empty\. In GitHub Actions/);
});

test("an expired signature (expires= in the value) opens no page, exits 2, and still writes and posts the summary", async () => {
  const { summary, results } = await stoppedRun({ TEST_SIG_INPUT: inputExpiring(Date.parse("2026-01-01T06:00:00Z") / 1000), TEST_SIG: SIGNATURE }, "expired");
  assert.deepEqual([results.signature.state, results.signature.expires, results.signature.source, results.signature.created], ["expired", "2026-01-01", "signature", "2025-11-24"]);
  assert.match(summary, /Crawler signature: expired on 2026-01-01 \(UTC\)/);
  assert.match(summary, /The crawler signature expired on 2026-01-01\. A store admin must create a new one \(Online Store > Preferences > Crawler access\) and the two secrets must be replaced\. No pages were opened\./);
});

test("a signed request is the browser's own request plus the three signature headers", { timeout: 120_000 }, async () => {
  const zlib = require("node:zlib");
  const store = await server("127.0.0.1", (req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/form") {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": ["a=1; Path=/", "b=2; Path=/"] });
      return res.end(`<title>form</title><form action="/search"><input type="hidden" name="options[prefix]" value="last"><input name="q" value="lip gloss+x"><button>Go</button></form>`);
    }
    if (u === "/gz") return res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(zlib.gzipSync("<title>gzip ok</title>"));
    if (u === "/br") return res.writeHead(200, { "content-type": "text/html", "content-encoding": "br" }).end(zlib.brotliCompressSync("<title>br ok</title>"));
    if (u === "/moved") return res.writeHead(302, { location: "/search?q=moved&options%5Bprefix%5D=last" }).end();
    html(res, "results");
  });
  store.seen.length = 0;
  const raw = [];
  store.s.on("request", (req) => raw.push({ path: req.url, version: req.httpVersion, headers: Object.fromEntries(Object.entries(req.headers)) }));
  const browser = await chromium.launch({ args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"] });
  const visit = async (signed) => {
    raw.length = 0;
    const context = await browser.newContext({ serviceWorkers: "block" });
    if (signed) await installSignature(context, store.origin, resolveSignature(cfg, env));
    const page = await context.newPage();
    const seen = {};
    await page.goto(`${store.origin}/form`);
    await Promise.all([page.waitForURL(/search/), page.click("button")]);
    seen.formUrl = page.url();
    await page.goto(`${store.origin}/search?options[prefix]=last&q=a b+c&x=%5B1%5D`);
    for (const p of ["gz", "br"]) {
      await page.goto(`${store.origin}/${p}`);
      seen[p] = await page.title();
    }
    await page.goto(`${store.origin}/moved`);
    seen.movedUrl = page.url();
    seen.cookies = (await context.cookies()).map((c) => c.name).sort();
    seen.requests = raw.map((r) => ({ ...r }));
    await context.close();
    return seen;
  };
  try {
    const plain = await visit(false);
    const signed = await visit(true);
    for (const key of ["formUrl", "gz", "br", "movedUrl", "cookies"]) assert.deepEqual(signed[key], plain[key], key);
    assert.equal(signed.gz, "gzip ok");
    assert.deepEqual(signed.cookies, ["a", "b"]);
    assert.deepEqual(signed.requests.map((r) => r.path), plain.requests.map((r) => r.path), "same paths and query strings, brackets and spaces as the browser sent them");
    const sig = ["signature-input", "signature", "signature-agent"];
    signed.requests.forEach((s, i) => {
      const p = plain.requests[i];
      assert.equal(s.version, p.version);
      // The redirect hop is followed by the browser itself, unsigned (docs/ci.md, "Crawler signature").
      const hop = s.path.startsWith("/search?q=moved");
      assert.deepEqual(Object.keys(s.headers).filter((k) => !sig.includes(k) && !["pragma", "cache-control"].includes(k)).sort(), Object.keys(p.headers).filter((k) => !["pragma", "cache-control"].includes(k)).sort(), `header names for ${s.path}`);
      for (const [k, v] of Object.entries(p.headers)) {
        if (k === "accept-encoding" || k === "pragma" || k === "cache-control") continue;
        assert.equal(s.headers[k], v, `${k} for ${s.path}`);
      }
      if (!hop) {
        assert.equal(s.headers["accept-encoding"], "gzip, deflate, br");
        for (const k of sig) assert.ok(s.headers[k], `${k} on ${s.path}`);
      }
    });
  } finally {
    await browser.close();
    store.s.close();
  }
});

test("swapped secrets open no page, exit 2, and say so", async () => {
  const { summary, results } = await stoppedRun({ TEST_SIG_INPUT: SIGNATURE, TEST_SIG: INPUT }, "values swapped");
  assert.equal(results.signature.shape.possiblySwapped, true);
  assert.match(summary, /Crawler signature: configured, but the two secrets look swapped/);
  assert.match(summary, /> \*\*Could not check: the two crawler signature secrets look swapped\.\*\*/);
});

test("status stopped by the signature check still writes status.md and status.json, with shape facts and no page opened", async () => {
  const store = await storeServer();
  try {
    const root = project(store.origin);
    const r = spawnSync(process.execPath, [cli, "status", "/"], { cwd: root, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", TEST_SIG_INPUT: SIGNATURE, TEST_SIG: INPUT, STORE_PASSWORD: "unused-fake" }, encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.equal(store.seen.length, 0, "no page was opened");
    const outDir = join(root, ".storefront-checks");
    const md = readFileSync(join(outDir, "status.md"), "utf8");
    const json = JSON.parse(readFileSync(join(outDir, "status.json"), "utf8"));
    assert.match(md, /### Storefront status: 0 paths checked/);
    assert.match(md, /\*\*Stopped:\*\* could not check: the crawler signature's two secrets look swapped/);
    assert.match(md, /- possibly swapped: yes/);
    assert.match(r.stdout, /signature shape: TEST_SIG_INPUT: length/);
    assert.equal(json.exitCode, 2);
    assert.equal(json.signature.state, "values swapped");
    assert.equal(json.signature.shape.possiblySwapped, true);
    for (const frag of FRAGMENTS) assert.ok(!md.includes(frag) && !JSON.stringify(json).includes(frag) && !r.stdout.includes(frag) && !r.stderr.includes(frag));
  } finally {
    store.s.close();
  }
});
