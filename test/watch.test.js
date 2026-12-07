const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { chromium } = require("@playwright/test");
const { takeWatch, DEFAULT_SLOW_MS } = require("../dist/run-args");
const { drawOutline, clearOutline, OVERLAY_ID } = require("../dist/spotlight");
const { walkthroughHtml, staleOutputs, WALKTHROUGH_DIR } = require("../dist/walkthrough");
const { touchSession, opensSince, markActivity, budgetLines, SESSION_GAP_MS } = require("../dist/budget");
const { headedProblem } = require("../dist/show");
const { checkLabel } = require("../dist/ci");
const { documentOf, isThemePinRedirect } = require("../dist/blocks");

const cli = join(__dirname, "../dist/cli.js");

test("--show, --slow and --walkthrough are parsed and taken out of the Playwright arguments", () => {
  assert.equal(DEFAULT_SLOW_MS, 1000);
  assert.deepEqual(takeWatch(["--show", "--grep", "x"], "local"), { watch: { show: true, slowMs: DEFAULT_SLOW_MS, walkthrough: true }, rest: ["--grep", "x"] });
  assert.deepEqual(takeWatch(["--show", "--slow", "0"], "local").watch.slowMs, 0);
  assert.deepEqual(takeWatch(["--show", "--slow=3000"], "local").watch.slowMs, 3000);
  assert.match(takeWatch(["--show", "--slow", "3001"], "local").error, /0 to 3000/);
  assert.match(takeWatch(["--show", "--slow", "fast"], "local").error, /0 to 3000/);
  assert.match(takeWatch(["--slow", "100"], "local").error, /only together with --show/);
  assert.equal(takeWatch([], "local").watch.walkthrough, false, "a headless local run writes no walkthrough");
  assert.equal(takeWatch(["--walkthrough"], "local").watch.walkthrough, true);
  assert.equal(takeWatch([], "ci").watch.walkthrough, false, "CI only when asked");
  assert.deepEqual(takeWatch(["--walkthrough"], "ci"), { watch: { show: false, slowMs: DEFAULT_SLOW_MS, walkthrough: true }, rest: [] });
  assert.match(takeWatch(["--show"], "ci").error, /local run only/);
});

test("a run without --show keeps the walkthrough of the last shown run; a shown run replaces it", () => {
  const existing = ["report.json", WALKTHROUGH_DIR, "axe-home.json", "results.json"];
  const headless = takeWatch(["--repeat-each", "2"], "local").watch;
  assert.ok(!staleOutputs(existing, headless.walkthrough).includes(WALKTHROUGH_DIR));
  assert.ok(staleOutputs(existing, takeWatch(["--show"], "local").watch.walkthrough).includes(WALKTHROUGH_DIR));
  assert.deepEqual(staleOutputs(existing, false), ["report.json", "gen", "blocks", "axe-home.json"]);
});

const runCli = (args, cwd, env = {}) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });

test("run --show in CI is refused with exit 2 before anything is opened", async () => {
  const root = mkdtempSync(join(tmpdir(), "sc-watch-"));
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ store: "127.0.0.1:9", themeId: "1" }));
  const r = await runCli(["run", "--show"], root, { CI: "true" });
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /run --show opens a visible browser and is for a local run only/);
  assert.ok(!existsSync(join(root, ".storefront-checks/page-loads.jsonl")));
});

test("headed probe: no display on Linux, or a failing launch, is a one-line reason; a working launch is null", async () => {
  assert.match(await headedProblem(async () => assert.fail("not launched"), {}, "linux"), /no DISPLAY/);
  assert.equal(await headedProblem(async () => ({ close: async () => undefined }), {}, "darwin"), null);
  assert.equal(await headedProblem(async () => { throw new Error("Missing X server\nmore"); }, { DISPLAY: ":0" }, "linux"), "Missing X server");
});

test("the outline is an overlay that is removed afterwards and never changes the element", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<button id="b" style="margin:40px">Add to bag</button><p id="gone" hidden>x</p>');
    const before = await page.locator("#b").evaluate((b) => b.outerHTML);
    assert.equal(await drawOutline(page.locator("#b")), true);
    assert.equal(await page.locator(`#${OVERLAY_ID}`).count(), 1);
    assert.equal(await page.locator(`#${OVERLAY_ID}`).evaluate((d) => [getComputedStyle(d).pointerEvents, d.getAttribute("aria-hidden")].join()), "none,true");
    await page.locator("#b").click({ timeout: 2000 });
    assert.equal(await page.locator("#b").evaluate((b) => b.outerHTML), before);
    await clearOutline(page);
    assert.equal(await page.locator(`#${OVERLAY_ID}`).count(), 0);
    assert.equal(await drawOutline(page.locator("#gone")), false, "nothing on screen, nothing drawn");
    assert.equal(await page.locator(`#${OVERLAY_ID}`).count(), 0);
  } finally {
    await browser.close();
  }
});

test("walkthrough.html: escaped, relative images, no external assets, results and observed values", () => {
  const html = walkthroughHtml(
    [
      {
        scenario: "bag > add <b>",
        attempt: 1,
        startedAt: "2026-01-01T00:00:00Z",
        outcome: "failed",
        steps: [
          { text: 'Given I open page "a product"', status: "pass", shot: "add-b-1234-r0/01.jpg" },
          { text: 'Then I see "bag panel"', status: "fail", shot: "add-b-1234-r0/02.jpg", observed: "received hidden secret-x" },
          { text: "And the bag shows the added product", status: "not run" },
        ],
      },
    ],
    "Storefront checks walkthrough",
    (s) => s.replace("secret-x", "***"),
  );
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /bag &gt; add &lt;b&gt;/);
  assert.match(html, /<img src="add-b-1234-r0\/01\.jpg"/);
  assert.match(html, /✓ passed[\s\S]*✗ failed[\s\S]*Observed: received hidden \*\*\*[\s\S]*– not run/);
  assert.match(html, /prefers-color-scheme: dark/);
  assert.doesNotMatch(html, /(src|href)="(https?:)?\/\//);
  assert.doesNotMatch(html, /secret-x/);
});

test("budget: a session starts after 30 minutes without a command, sets the old log aside, and counts both log formats", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-budget-"));
  const t0 = Date.parse("2026-03-01T09:00:00Z");
  touchSession(dir, t0);
  const at = (ms) => new Date(ms).toISOString();
  writeFileSync(join(dir, "page-loads.jsonl"), [JSON.stringify({ at: at(t0 + 60_000), test: "old format", loads: 9 }), JSON.stringify({ at: at(t0 + 25 * 60_000), test: "a", path: "/" }), JSON.stringify({ at: at(t0 + 26 * 60_000), test: "a", path: "/cart" })].join("\n") + "\n");
  const same = touchSession(dir, t0 + 29 * 60_000);
  assert.equal(same.started, false);
  assert.equal(opensSince(dir, same.start), 11);
  assert.equal(opensSince(dir, t0 + 29 * 60_000 - 10 * 60_000), 2);
  const lines = budgetLines(dir, t0 + 29 * 60_000, same);
  assert.equal(lines[0], "storefront-checks: page opens in the last 10 minutes: 2");
  assert.match(lines[1], /^storefront-checks: page opens this session: 11 \(started 09:00 UTC, 29 min ago\)$/);
  // A long command keeps the session alive at its end.
  markActivity(dir, t0 + 58 * 60_000);
  assert.equal(touchSession(dir, t0 + 80 * 60_000).started, false);
  const next = touchSession(dir, t0 + 80 * 60_000 + SESSION_GAP_MS + 1);
  assert.equal(next.started, true);
  assert.ok(!existsSync(join(dir, "page-loads.jsonl")));
  assert.ok(existsSync(join(dir, "page-loads.previous.jsonl")));
  assert.equal(opensSince(dir, next.start), 0);
  writeFileSync(join(dir, "page-loads.jsonl"), JSON.stringify({ at: at(next.start + 1000), test: "b", path: "/" }) + "\n");
  assert.equal(touchSession(dir, next.start + 2000, true).started, true, "--reset starts a session now");
  assert.equal(opensSince(dir, next.start + 2000), 0);
});

test("cosmetics: no doubled check name, documents keep the path only and the pin as a flag", () => {
  assert.equal(checkLabel("accessibility", "accessibility: home"), "accessibility: home");
  assert.equal(checkLabel("functional", "bag > add"), "functional: bag > add");
  const pinned = documentOf("https://example-store.myshopify.com/?preview_theme_id=12&_fd=0", 302, false);
  assert.deepEqual(pinned, { path: "/", status: 302, signed: false, themePin: true });
  assert.equal(isThemePinRedirect(pinned), true);
  assert.deepEqual(documentOf("https://example-store.myshopify.com/search?q=shoe", 200, true), { path: "/search", status: 200, signed: true });
  assert.equal(isThemePinRedirect({ path: "/?preview_theme_id=", status: 302, signed: false }), true, "results of 0.0.13 still read");
});

/** A password-protected storefront on 127.0.0.1 that records when the right password was accepted. */
function lockedStore(password) {
  const unlocks = [];
  const s = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    const unlocked = (req.headers.cookie ?? "").includes("unlocked=1");
    if (u === "/password" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const ok = new URLSearchParams(body).get("password") === password;
        if (ok) unlocks.push(Date.now());
        res.writeHead(302, { location: ok ? "/" : "/password", ...(ok ? { "set-cookie": "unlocked=1; Path=/" } : {}) }).end();
      });
      return;
    }
    if (u === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    if (u === "/password") return res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html lang="en"><head><title>Locked</title></head><body><main><form method="post" action="/password"><label for="p">Password</label><input type="text" id="p" name="password"></form></main></body></html>');
    if (!unlocked) return res.writeHead(302, { location: "/password" }).end();
    res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html lang="en"><head><title>Fake</title></head><body><main><h1>Home</h1><p>Welcome</p><label>Search <input type="search" name="q"></label></main><script>window.Shopify = { theme: { id: 1 } }</script></body></html>');
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, unlocks, origin: `http://127.0.0.1:${s.address().port}` })));
}

test("fake-store local run: a walkthrough per step, nothing before the unlock, never the password page or the password", { timeout: 300_000 }, async () => {
  const secret = "walk-s3cret";
  const shop = await lockedStore(secret);
  try {
    const root = mkdtempSync(join(tmpdir(), "sc-walk-"));
    mkdirSync(join(root, "checks/features"), { recursive: true });
    writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ store: shop.origin, themeId: "1", timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1, visibleTimeoutSeconds: 3 } }));
    writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/", "password page": "/password" }, elements: { "search field": { role: "searchbox" } } }));
    writeFileSync(
      join(root, "checks/features/walk.feature"),
      [
        "Feature: walk",
        "",
        "  Scenario: search box",
        '    Given I open page "home"',
        '    When I type "shoe" into "search field"',
        '    Then "search field" shows value "shoe"',
        '    And I see the text "Welcome"',
        "    And the bag is empty",
        "",
        "  Scenario: password page",
        '    Given I open page "password page"',
        '    Then I see the text "Password"',
        '    And I see the text "Not there"',
      ].join("\n"),
    );
    const r = await runCli(["run", "--walkthrough", "--retries=0"], root, { STORE_PASSWORD: secret });
    assert.equal(r.status, 1, r.out.slice(-3000));
    const out = join(root, ".storefront-checks");
    const file = r.out.match(/walkthrough file: (\S+)/);
    assert.ok(file && file[1].startsWith("/") && existsSync(file[1]), "the walkthrough's absolute path is printed");
    const link = r.out.match(/walkthrough \(each step with its screenshot\): (file:\/\/\S+)/);
    assert.ok(link, r.out.slice(-1500));
    assert.ok(link[1].endsWith("/walkthrough/walkthrough.html"));
    const dir = join(out, "walkthrough");
    const records = readdirSync(dir).filter((f) => existsSync(join(dir, f, "steps.json"))).map((f) => JSON.parse(readFileSync(join(dir, f, "steps.json"), "utf8")));
    const search = records.find((x) => x.scenario.endsWith("search box"));
    const locked = records.find((x) => x.scenario.endsWith("password page"));
    assert.deepEqual(search.steps.map((s) => [s.text, s.status]), [
      ['Given I open page "home"', "pass"],
      ['When I type "shoe" into "search field"', "pass"],
      ['Then "search field" shows value "shoe"', "pass"],
      ['And I see the text "Welcome"', "pass"],
      ["And the bag is empty", "pass"],
    ]);
    assert.ok(search.steps.every((s) => s.shot && existsSync(join(dir, s.shot))));
    assert.equal(search.steps[2].observed, 'shows: value "shoe"');
    assert.ok(locked.steps.every((s) => !s.shot), "the password page is never captured");
    assert.equal(locked.steps[0].note, "the password page is never captured");
    assert.equal(locked.steps[2].status, "fail");
    // Every screenshot was taken after the unlock had been accepted.
    assert.equal(shop.unlocks.length, 1);
    const shots = readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".jpg"));
    assert.equal(shots.length, 5);
    for (const f of shots) assert.ok(statSync(join(dir, f)).mtimeMs >= shop.unlocks[0], `${f} predates the unlock`);
    const html = readFileSync(join(dir, "walkthrough.html"), "utf8");
    assert.match(html, /search box[\s\S]*✓ passed/);
    for (const f of readdirSync(out, { recursive: true }).map((f) => join(out, f)).filter((f) => statSync(f).isFile())) assert.ok(!readFileSync(f).toString("latin1").includes(secret), `${f} holds the password`);
    // One page-loads.jsonl line per page load, so its line count is the summary's count.
    const results = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
    const lines = readFileSync(join(out, "page-loads.jsonl"), "utf8").trim().split("\n");
    assert.equal(lines.length, results.pageLoads);
    assert.ok(lines.every((l) => !JSON.parse(l).path.includes("?")));
    const budget = await runCli(["budget"], root);
    assert.equal(budget.status, 0, budget.out);
    assert.match(budget.out, new RegExp(`page opens this session: ${results.pageLoads} `));
    // A later headless run, like the negative proof, leaves the walkthrough as it was.
    const again = await runCli(["run", "--retries=0", "--grep", "search box"], root, { STORE_PASSWORD: secret });
    assert.equal(again.status, 0, again.out.slice(-3000));
    assert.doesNotMatch(again.out, /walkthrough file:/);
    assert.equal(readFileSync(join(dir, "walkthrough.html"), "utf8"), html);
    assert.equal(readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".jpg")).length, 5);
  } finally {
    shop.s.close();
  }
});
