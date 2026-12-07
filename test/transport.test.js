const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { chromium } = require("@playwright/test");
const { installSignature, resolveSignature, carriedHops } = require("../dist/crawler");

// Fake values only.
const INPUT = 'sig1=("@authority" "signature-agent");created=1;keyid="FAKEKEYID7";tag="web-bot-auth"';
const SIGNATURE = "sig1=:RkFLRVNJR05BVFVSRVNFVkVO:";
const cfg = { inputEnv: "TEST_SIG_INPUT", signatureEnv: "TEST_SIG" };
const env = { TEST_SIG_INPUT: INPUT, TEST_SIG: SIGNATURE };
const SIG_HEADERS = ["signature-input", "signature", "signature-agent"];
const ARGS = ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"];
const cli = join(__dirname, "../dist/cli.js");

function server(host, handler) {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, version: req.httpVersion, headers: { ...req.headers } });
    handler(req, res);
  });
  return new Promise((ok) => s.listen(0, host, () => ok({ s, seen, origin: `http://${host}:${s.address().port}` })));
}
const html = (res, body, status = 200, title = "Fake") => res.writeHead(status, { "content-type": "text/html" }).end(`<!doctype html><title>${title}</title><body>${body}</body>`);

test("browser transport: the store gets the browser's own request plus three headers; a cross-host redirect hop carries them too", { timeout: 120_000 }, async () => {
  const other = await server("localhost", (req, res) => html(res, "other"));
  const store = await server("127.0.0.1", (req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/form") return res.writeHead(200, { "content-type": "text/html", "set-cookie": "a=1; Path=/" }).end(`<title>form</title><form action="/search"><input name="q" value="lip gloss+x"><button>Go</button></form>`);
    if (u === "/away") return res.writeHead(302, { location: `${other.origin}/landing` }).end();
    html(res, "results");
  });
  const browser = await chromium.launch({ args: ARGS });
  const visit = async (signed) => {
    store.seen.length = 0;
    other.seen.length = 0;
    const context = await browser.newContext({ serviceWorkers: "block" });
    // The unsigned run is routed too (fallback only), so both have the browser cache switched off alike.
    if (signed) await installSignature(context, store.origin, resolveSignature(cfg, env), "browser");
    else await context.route("**/*", (r) => r.fallback());
    const page = await context.newPage();
    await page.goto(`${store.origin}/form`);
    await Promise.all([page.waitForURL(/search/), page.click("button")]);
    await page.goto(`${store.origin}/away`);
    const result = { store: store.seen.map((r) => ({ ...r })), other: other.seen.map((r) => ({ ...r })), hops: [...carriedHops(context)] };
    await context.close();
    return result;
  };
  try {
    const plain = await visit(false);
    const signed = await visit(true);
    assert.deepEqual(signed.store.map((r) => [r.method, r.url, r.version]), plain.store.map((r) => [r.method, r.url, r.version]), "same method, target and HTTP version");
    signed.store.forEach((s, i) => {
      const p = plain.store[i];
      for (const k of SIG_HEADERS) assert.ok(s.headers[k], `${k} on ${s.url}`);
      assert.equal(s.headers["signature-input"], INPUT);
      const rest = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => !SIG_HEADERS.includes(k)));
      assert.deepEqual(rest(s.headers), rest(p.headers), `all other headers for ${s.url}, accept-encoding included`);
    });
    // Measured, not wished: Chromium keeps headers added by route.continue on a redirect hop to another host.
    assert.equal(plain.other[0].headers["signature"], undefined);
    assert.equal(signed.other[0].url, "/landing");
    assert.equal(signed.other[0].headers["signature"], SIGNATURE, "the cross-host hop carried the signature");
    assert.deepEqual(signed.hops, [`${new URL(other.origin).host}/landing`], "and the runner recorded it");
  } finally {
    await browser.close();
    store.s.close();
    other.s.close();
  }
});

function project(storeOrigin, elements = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-status-"));
  mkdirSync(join(root, "checks/features"), { recursive: true });
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({
    store: storeOrigin,
    themeId: "1",
    crawlerSignature: cfg,
    timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1, visibleTimeoutSeconds: 1 },
  }));
  writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/", ...elements }, elements: {} }));
  return root;
}
const runCli = (args, cwd, extraEnv) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...extraEnv } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });

function storeServer() {
  return server("127.0.0.1", (req, res) => {
    const u = req.url.split("?")[0];
    const theme = `<script>window.Shopify = { theme: { id: 1 } }</script>`;
    // Like a real store, a pinned URL may redirect to the plain one.
    if (u === "/ok" && req.url.includes("preview_theme_id")) return res.writeHead(302, { location: "/ok" }).end();
    if (u === "/err") return html(res, "<h1>There was a problem loading this website</h1><p>Try refreshing the page.</p>", 500);
    if (u === "/limited") return html(res, "slow down", 429);
    if (u === "/missing.js") return res.writeHead(404).end();
    html(res, `${theme}<h1>ok</h1><script src="/missing.js"></script>`, 200, `Page ${u}`);
  });
}

test("status: one row per page, a 500 error page exits 1, a 429 stops and exits 2; out dirs and one combined comment", { timeout: 240_000 }, async () => {
  const store = await storeServer();
  const posted = [];
  const gh = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "GET") return res.end("[]");
      posted.push(JSON.parse(body).body);
      res.end('{"id":1}');
    });
  });
  await new Promise((ok) => gh.listen(0, "127.0.0.1", ok));
  try {
    const root = project(store.origin, { results: "/ok" });
    const base = { ...env, STORE_PASSWORD: "unused-fake" };
    const a = await runCli(["status", "results", "/err?q=zzzz", "--out", "out/signed-refetch"], root, base);
    assert.equal(a.status, 1, a.out.slice(-2000));
    const sa = JSON.parse(readFileSync(join(root, "out/signed-refetch/status.json"), "utf8"));
    assert.deepEqual(sa.rows.map((r) => [r.page, r.finalPath, r.status, r.signed, r.transport, r.errorPage]), [
      ["results", "/ok", 200, true, "refetch", false],
      ["/err?q=zzzz", "/err?q=zzzz", 500, true, "refetch", true],
    ]);
    assert.equal(sa.rows[0].title, "Page /ok");
    assert.deepEqual([sa.rows[0].reachedByRedirect, sa.rows[0].reopened], [true, true], "the unsigned hop was replaced by a direct signed open");
    assert.deepEqual(sa.rows[0].errors, { count: 1, top: [{ status: 404, path: "/missing.js", count: 1 }] });
    const b = await runCli(["status", "/ok", "/limited", "/never", "--out", "out/unsigned"], root, { ...base, STOREFRONT_SIGNATURE: "off" });
    assert.equal(b.status, 2, b.out.slice(-2000));
    const sb = JSON.parse(readFileSync(join(root, "out/unsigned/status.json"), "utf8"));
    assert.deepEqual(sb.rows.map((r) => [r.page, r.status, r.signed, r.transport]), [["/ok", 200, false, "unsigned"], ["/limited", 429, false, "unsigned"]]);
    assert.ok(!store.seen.some((r) => r.url.startsWith("/never")), "no page opened after the refusal");
    assert.ok(store.seen.filter((r) => r.url.startsWith("/limited")).every((r) => !r.headers["signature"]), "switched off means unsigned");
    assert.match(readFileSync(join(root, "out/unsigned/status.md"), "utf8"), /Crawler signature: configured, switched off for this run/);
    assert.ok(existsSync(join(root, "out/unsigned/page-loads.jsonl")));
    const c = await runCli(["comment", "--pr", "3", "--file", "out/signed-refetch/status.md", "--file", "out/unsigned/status.md"], root, { GH_TOKEN: "fake", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: `http://127.0.0.1:${gh.address().port}` });
    assert.equal(c.status, 0, c.out);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].match(/<!-- storefront-checks:summary/g).length, 1, "one hidden marker");
    assert.match(posted[0], /### signed-refetch\n\n#### Storefront status[\s\S]*### unsigned\n\n#### Storefront status[\s\S]*switched off for this run/);
    for (const out of [a.out, b.out, posted[0]]) assert.ok(!out.includes("FAKEKEYID7") && !out.includes("RkFLRVNJR05BVFVSRVNFVkVO"));
  } finally {
    store.s.close();
    gh.close();
  }
});
