const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { takeShard } = require("../dist/run-args");
const { listedTests, shardTests, testListLines, shardFolder } = require("../dist/shard");
const { combineShards, findShardResults, sectionBlocks, labelBlock } = require("../dist/combine-shards");
const { loadConfig } = require("../dist/config");

const cli = join(__dirname, "../dist/cli.js");

function dir(config, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-parallel-"));
  mkdirSync(join(root, "checks/features"), { recursive: true });
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify(config));
  writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/" }, elements: {} }));
  for (const [f, body] of Object.entries(extra)) writeFileSync(join(root, f), body);
  return root;
}

test("--shard is taken out of the arguments and checked", () => {
  assert.deepEqual(takeShard(["--headed", "--shard", "2/3"], 12), { shard: { index: 2, total: 3 }, rest: ["--headed"] });
  assert.deepEqual(takeShard(["--shard=1/1"], 12), { shard: { index: 1, total: 1 }, rest: [] });
  assert.deepEqual(takeShard(["--grep", "x"], 12), { shard: null, rest: ["--grep", "x"] });
  assert.match(takeShard(["--shard", "4/3"], 12).error, /index must be from 1 to 3/);
  assert.match(takeShard(["--shard", "0/3"], 12).error, /index must be from 1 to 3/);
  assert.match(takeShard(["--shard", "1/13"], 12).error, /total must be from 1 to 12/);
  assert.match(takeShard(["--shard", "two"], 12).error, /needs <index>\/<total>/);
  assert.match(takeShard(["--shard"], 12).error, /needs <index>\/<total>/);
});

const listing = (prefix) => ({
  suites: [
    { title: "specs/probe.setup.js", file: "specs/probe.setup.js", specs: [{ title: "reachable", file: "specs/probe.setup.js", tests: [{ projectName: "probe" }] }] },
    ...["a", "b", "c"].map((f) => ({
      title: `${prefix}/gen/${f}.feature.spec.js`,
      file: `${prefix}/gen/${f}.feature.spec.js`,
      suites: [
        {
          title: `Feature ${f}`,
          file: `${prefix}/gen/${f}.feature.spec.js`,
          specs: [1, 2, 3].map((n) => ({ title: `scenario ${f}${n}`, file: `${prefix}/gen/${f}.feature.spec.js`, tests: [{ projectName: "functional" }] })),
        },
      ],
    })),
    { title: "specs/a11y.spec.js", file: "specs/a11y.spec.js", specs: ["home", "cart"].map((p) => ({ title: `accessibility: ${p}`, file: "specs/a11y.spec.js", tests: [{ projectName: "accessibility" }] })) },
  ],
});

test("shards are disjoint, cover every scenario, differ in size by at most one, and only shard 1 scans", () => {
  const tests = listedTests(listing("../out/shard-1-of-4"));
  assert.equal(tests.filter((t) => t.project === "functional").length, 9);
  assert.deepEqual(tests.find((t) => t.project === "functional").titles, ["Feature a", "scenario a1"]);
  const shards = [1, 2, 3, 4].map((index) => shardTests(tests, { index, total: 4 }));
  const names = shards.map((s) => s.filter((t) => t.project === "functional").map((t) => t.titles.join(" > ")));
  assert.equal(new Set(names.flat()).size, 9);
  assert.equal(names.flat().length, 9);
  const sizes = names.map((n) => n.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `sizes ${sizes}`);
  assert.equal(shards[0].filter((t) => t.project === "accessibility").length, 2);
  for (const s of shards.slice(1)) assert.ok(!s.some((t) => t.project !== "functional"));
  assert.ok(!shards.flat().some((t) => t.project === "probe"), "setup is never in a list; Playwright runs it as a dependency");
});

test("each accessibility page counts as a unit of work, so shard 1 gets fewer scenarios", () => {
  const tests = listedTests(listing("../o"));
  const split = (units) => [1, 2, 3].map((index) => shardTests(tests, { index, total: 3 }, units).filter((t) => t.project === "functional").map((t) => t.titles[1]));
  assert.deepEqual(split(0), [["scenario a1", "scenario b1", "scenario c1"], ["scenario a2", "scenario b2", "scenario c2"], ["scenario a3", "scenario b3", "scenario c3"]]);
  const two = split(2);
  assert.deepEqual(two, [["scenario b2", "scenario c2"], ["scenario a1", "scenario a3", "scenario b3", "scenario c3"], ["scenario a2", "scenario b1", "scenario c1"]]);
  assert.equal(new Set(two.flat()).size, 9);
  assert.deepEqual(split(20).map((s) => s.length), [0, 5, 4]);
  assert.deepEqual(split(2), two, "deterministic");
});

test("repeats from --repeat-each are one scenario, not a duplicate name", () => {
  const repeated = listing("../o");
  for (const f of repeated.suites.slice(1, 4)) for (const spec of f.suites[0].specs) spec.tests = [{ projectName: "functional" }, { projectName: "functional" }];
  const tests = listedTests(repeated);
  assert.equal(tests.filter((t) => t.project === "functional").length, 9);
  assert.equal(shardTests(tests, { index: 1, total: 3 }).filter((t) => t.project === "functional").length, 3);
});

test("the split does not depend on the folder the tests were generated in", () => {
  const a = shardTests(listedTests(listing("../x/shard-2-of-3")), { index: 2, total: 3 }).map((t) => t.titles.join(">"));
  const b = shardTests(listedTests(listing("../../y/other")), { index: 2, total: 3 }).map((t) => t.titles.join(">"));
  assert.deepEqual(a, b);
});

test("test list lines use the project, file and title path; names a list cannot hold are refused", () => {
  const [first] = shardTests(listedTests(listing("../o")), { index: 1, total: 9 });
  assert.equal(testListLines([first]), "[functional] › ../o/gen/a.feature.spec.js › Feature a › scenario a1\n");
  const dup = listedTests(listing("../o"));
  dup.push({ ...dup.find((t) => t.project === "functional") });
  assert.throws(() => shardTests(dup, { index: 1, total: 2 }), /two scenarios are named/);
  const odd = listedTests(listing("../o"));
  odd.find((t) => t.project === "functional").titles = ["Feature a", "x › y"];
  assert.throws(() => shardTests(odd, { index: 1, total: 2 }), /has "›" in its name/);
  assert.equal(shardFolder({ index: 2, total: 3 }), "shard-2-of-3");
});

const result = (index, total, rows, extra = {}) => ({
  file: `/x/shard-${index}/results.json`,
  results: {
    exitCode: rows.some((r) => r.outcome === "fail") ? 1 : rows.some((r) => r.outcome === "could not check") ? 2 : 0,
    refusals: { refused: 0, other: 0, requests: [], backoffs: 0, backoffSeconds: 0, stopped: false },
    rows,
    target: null,
    store: "example-store.myshopify.com",
    themeId: "100",
    signatureLabel: "not configured",
    setupProblem: null,
    notices: [],
    sections: [],
    pageLoads: 5,
    shard: { index, total },
    attempt: 1,
    finishedAt: "2026-12-07T10:00:00.000Z",
    ...extra,
  },
});
const pass = (scenario) => ({ check: "functional", scenario, outcome: "pass" });

test("combine: green shards make one green comment with one table and summed page loads", () => {
  const { markdown, exitCode } = combineShards([result(1, 2, [pass("a")]), result(2, 2, [pass("b"), pass("c")])], 2, null);
  assert.equal(exitCode, 0);
  assert.match(markdown, /^<!-- storefront-checks:summary -->\n### Storefront checks: 0 failed, 0 could not check, 3 passed · 2 shards/);
  assert.match(markdown, /Page loads: 10/);
  assert.equal(markdown.match(/\| Result \| Shard \|/g).length, 1);
  assert.match(markdown, /\| pass \| 2\/2 \| functional \| c \|/);
});

test("combine: a refused shard is named at the top even when it finished first and the others are green", () => {
  const refusal = "> **Most likely cause: the store limits unsigned automated visits.** The store refused 3 requests (HTTP 429).";
  const refused = result(2, 3, [{ check: "functional", scenario: "b", outcome: "could not check", message: "COULD NOT CHECK: refused" }], {
    notices: [refusal],
    refusals: { refused: 3, other: 0, requests: [], backoffs: 1, backoffSeconds: 60, stopped: true },
    finishedAt: "2026-12-07T09:00:00.000Z",
  });
  const { markdown, exitCode } = combineShards([result(1, 3, [pass("a")]), refused, result(3, 3, [pass("c")])], 3, null);
  assert.equal(exitCode, 2);
  const body = markdown.split("\n");
  const tableAt = body.findIndex((l) => l.startsWith("| Result"));
  const calloutAt = body.findIndex((l) => l.startsWith("> **Shard 2 of 3:** **Most likely cause"));
  assert.ok(calloutAt > 0 && calloutAt < tableAt, markdown);
  assert.match(markdown, /1 could not check, 2 passed/);
});

test("combine: a missing shard is 'no result' at the top and never green", () => {
  const { markdown, exitCode, results } = combineShards([result(1, 3, [pass("a")]), result(3, 3, [pass("c")])], 3, null);
  assert.equal(exitCode, 2);
  assert.match(markdown, /> \*\*Shard 2 of 3: no result\.\*\*/);
  assert.match(markdown, /\| could not check \| 2\/3 \| setup \| Shard 2 of 3 \|\s+\| no result/);
  assert.deepEqual(results.shards.map((s) => s.exitCode), [0, null, 0]);
  const none = combineShards([], 2, null);
  assert.equal(none.exitCode, 2);
  assert.equal(none.markdown.match(/: no result\.\*\*/g).length, 2);
});

test("combine: a failed shard and a missing one give exit 1 and both are visible", () => {
  const { markdown, exitCode } = combineShards([result(1, 2, [{ check: "functional", scenario: "a", outcome: "fail", message: "x" }])], 2, null);
  assert.equal(exitCode, 1);
  assert.match(markdown, /Shard 2 of 2: no result/);
  assert.match(markdown, /\*\*fail\*\* \| 1\/2/);
});

test("combine: identical blocks below the table name every shard, none is dropped, no heading stands empty", () => {
  const traces = ["Traces were off for this run, because they record request headers and a crawler signature was in use.", ""];
  const a11y = ["#### Accessibility (report only)", "", "Does not change the result.", ""];
  const details = (s) => ["<details><summary>Failure details (1)</summary>", "", `- **${s}**: boom`, "", "</details>", ""];
  const { markdown } = combineShards(
    [result(1, 3, [pass("a")], { sections: [...traces, ...a11y] }), result(2, 3, [pass("b")], { sections: [...traces, ...details("b")] }), result(3, 3, [pass("c")], { sections: traces })],
    3,
    null,
  );
  assert.equal(markdown.match(/Traces were off/g).length, 1);
  assert.match(markdown, /^\*\*Shards 1, 2, 3 of 3:\*\* Traces were off/m);
  assert.match(markdown, /^#### Accessibility \(report only\) · Shard 1 of 3$/m);
  assert.match(markdown, /^<details><summary>Shard 2 of 3: Failure details \(1\)<\/summary>$/m);
  assert.doesNotMatch(markdown, /^#### Shard/m);
  assert.doesNotMatch(markdown, /^#### .*\n+#### /m);
});

test("combine: sections written by v0.0.11 (traces last) still name their shards", () => {
  assert.deepEqual(sectionBlocks(["#### Accessibility (report only)", "", "x", "", "Traces were off.", ""]), ["#### Accessibility (report only)\n\nx\n\nTraces were off."]);
  assert.equal(labelBlock("plain text\nmore", "Shard 2 of 3"), "**Shard 2 of 3:** plain text\nmore");
});

test("combine: the status line says so when the signature state differs between shards", () => {
  const same = combineShards([result(1, 2, [pass("a")], { signatureLabel: "in use" }), result(2, 2, [pass("b")], { signatureLabel: "in use" })], 2, null);
  assert.match(same.markdown, /Crawler signature: in use ·/);
  const differ = combineShards(
    [result(1, 3, [pass("a")], { signatureLabel: "in use" }), result(2, 3, [pass("b")], { signatureLabel: "configured, switched off for this run" }), result(3, 3, [pass("c")], { signatureLabel: "in use" })],
    3,
    null,
  );
  assert.match(differ.markdown, /Crawler signature: differs between shards \(Shards 1, 3 of 3: in use; Shard 2 of 3: configured, switched off for this run\)/);
});

test("combine: CI's job result keeps an older attempt's green result from making the run green", () => {
  const stale = [result(1, 2, [pass("a")], { attempt: 2 }), result(2, 2, [pass("b")], { attempt: 1 })];
  assert.equal(combineShards(stale, 2, null).exitCode, 0);
  for (const jobResult of ["failure", "cancelled", "skipped"]) {
    const { markdown, exitCode, results } = combineShards(stale, 2, null, {}, jobResult);
    assert.equal(exitCode, 2, jobResult);
    assert.equal(results.jobResult, jobResult);
    const lines = markdown.split("\n");
    const at = lines.findIndex((l) => l.startsWith(`> **The shard jobs did not all succeed (CI result: ${jobResult})`));
    assert.ok(at > 0 && at < lines.findIndex((l) => l.startsWith("| Result")), markdown);
  }
  assert.equal(combineShards(stale, 2, null, {}, "success").exitCode, 0);
  const failed = combineShards([result(1, 1, [{ check: "functional", scenario: "a", outcome: "fail", message: "x" }])], 1, null, {}, "failure");
  assert.equal(failed.exitCode, 1);
  assert.doesNotMatch(failed.markdown, /did not all succeed/);
  const pending = combineShards([result(1, 1, [{ check: "functional", scenario: "a", outcome: "pending now passes", message: "x" }])], 1, null, {}, "failure");
  assert.equal(pending.exitCode, 1);
  assert.doesNotMatch(pending.markdown, /did not all succeed/);
  const setup = combineShards([result(1, 1, [{ check: "functional", scenario: "a", outcome: "not run", message: "x" }], { setupProblem: "unlock failed" })], 1, null, {}, "failure");
  assert.equal(setup.exitCode, 2);
  assert.doesNotMatch(setup.markdown, /did not all succeed/);
});

test("combine: a shard count that differs from parallel.jobs is shown and not green", () => {
  const { markdown, exitCode } = combineShards([result(1, 2, [pass("a")]), result(2, 2, [pass("b")])], 3, null);
  assert.equal(exitCode, 2);
  assert.match(markdown, /The shards disagree on how many there are\.\*\* The config's `parallel.jobs` is 3; the results say 2/);
  assert.match(markdown, /Shard 3 of 3: no result/);
});

test("combine: the newest attempt of a shard wins, and an older attempt's result is labelled", () => {
  const old = result(1, 2, [{ check: "functional", scenario: "a", outcome: "could not check", message: "refused" }], { attempt: 1, notices: ["> refused"] });
  const rerun = result(1, 2, [pass("a")], { attempt: 2, finishedAt: "2026-12-07T11:00:00.000Z" });
  const { markdown, exitCode } = combineShards([rerun, old, result(2, 2, [pass("b")])], 2, null);
  assert.equal(exitCode, 0);
  assert.doesNotMatch(markdown, /refused/);
  assert.match(markdown, /\*\*Shard 2 of 2:\*\* This result is from attempt 1; the run is on attempt 2/);
});

test("combine: identical notices from several shards are shown once, naming each shard", () => {
  const warn = "**Warning:** The crawler signature expires in 3 days.";
  const { markdown } = combineShards([result(1, 2, [pass("a")], { notices: [warn] }), result(2, 2, [pass("b")], { notices: [warn] })], 2, null);
  assert.equal(markdown.split("expires in 3 days").length, 2);
  assert.match(markdown, /\*\*Shards 1, 2 of 2:\*\* \*\*Warning:\*\*/);
});

test("findShardResults reads every depth, skipping unsharded and combined results", () => {
  const root = mkdtempSync(join(tmpdir(), "sc-find-"));
  for (const [p, body] of [
    ["results.json", { combined: true, rows: [], shard: null }],
    ["a/shard-1-of-2/results.json", result(1, 2, []).results],
    ["b/x/shard-2-of-2/results.json", result(2, 2, []).results],
    ["plain/results.json", { ...result(1, 1, []).results, shard: null }],
    ["broken/results.json", "{"],
  ]) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), typeof body === "string" ? body : JSON.stringify(body));
  }
  assert.deepEqual(findShardResults(root).map((f) => f.results.shard.index).sort(), [1, 2]);
});

test("parallel.jobs: default 1, whole numbers 1 to 12", () => {
  assert.equal(loadConfig(dir({ store: "example-store.myshopify.com", themeId: 1 })).parallelJobs, 1);
  assert.equal(loadConfig(dir({ store: "example-store.myshopify.com", themeId: 1, parallel: { jobs: 3 } })).parallelJobs, 3);
  for (const jobs of [0, 13, 2.5, "3"]) assert.throws(() => loadConfig(dir({ store: "example-store.myshopify.com", themeId: 1, parallel: { jobs } })), /"parallel.jobs" must be a whole number from 1 to 12/);
});

test("matrix prints one JSON line from parallel.jobs, without a target or any secret", () => {
  const root = dir({ targets: { one: { store: "a.example", themeId: 1 }, two: { store: "b.example", themeId: 2 } }, parallel: { jobs: 3 } });
  const r = spawnSync(process.execPath, [cli, "matrix"], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '{"shard":[1,2,3]}\n');
  const single = spawnSync(process.execPath, [cli, "matrix"], { cwd: dir({ store: "example-store.myshopify.com", themeId: 1 }), encoding: "utf8" });
  assert.equal(single.stdout, '{"shard":[1]}\n');
});

test("run --shard refuses a malformed value and warns when it differs from parallel.jobs", () => {
  const root = dir({ store: "http://127.0.0.1:9", themeId: 1, parallel: { jobs: 2 }, crawlerSignature: { inputEnv: "NO_SUCH_INPUT", signatureEnv: "NO_SUCH_SIG" } });
  const bad = spawnSync(process.execPath, [cli, "run", "--shard", "3/2"], { cwd: root, encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /index must be from 1 to 2/);
  // In CI a missing secret stops before any page open, so this checks the shard's folder and results without a store.
  const r = spawnSync(process.execPath, [cli, "run", "--shard", "2/3"], { cwd: root, env: { PATH: process.env.PATH, CI: "true" }, encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--shard 2\/3, but "parallel.jobs" is 2/);
  const results = JSON.parse(readFileSync(join(root, ".storefront-checks/shard-2-of-3/results.json"), "utf8"));
  assert.deepEqual(results.shard, { index: 2, total: 3 });
  assert.equal(results.store, "127.0.0.1:9");
  assert.ok(results.notices.some((n) => /secret/.test(n)));
});

/** A storefront on 127.0.0.1 with a home page and its cart; records every path it serves. */
function store() {
  const seen = [];
  const s = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    seen.push(u);
    if (u === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><html lang="en"><head><title>Fake</title></head><body><main><h1>Home</h1><p>Welcome</p></main><script>window.Shopify = { theme: { id: 1 } }</script></body></html>`);
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, seen, origin: `http://127.0.0.1:${s.address().port}` })));
}

const runCli = (args, cwd, env = {}) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...process.env, CI: "", GITHUB_ACTIONS: "", STORE_PASSWORD: "unused-fake", GITHUB_RUN_ATTEMPT: "1", ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });

test("fake-store run in two shards: disjoint scenarios, scans in shard 1, own folders, one combined comment", { timeout: 300_000 }, async () => {
  const shop = await store();
  try {
    const feature = ["Feature: shards", ...[1, 2, 3].map((n) => `  Scenario: home ${n}\n    Given I open page "home"\n    Then I see the text "Welcome"`)].join("\n\n");
    const root = dir(
      {
        store: shop.origin,
        themeId: "1",
        parallel: { jobs: 2 },
        checks: { accessibility: { pages: ["home"], mode: "report" } },
        timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1 },
      },
      { "checks/features/shards.feature": feature },
    );
    const one = await runCli(["run", "--shard", "1/2"], root);
    const two = await runCli(["run", "--shard", "2/2"], root);
    assert.equal(one.status, 0, one.out.slice(-3000));
    assert.equal(two.status, 0, two.out.slice(-3000));
    const read = (i) => JSON.parse(readFileSync(join(root, `.storefront-checks/shard-${i}-of-2/results.json`), "utf8"));
    const [r1, r2] = [read(1), read(2)];
    const names = (r) => r.rows.filter((x) => x.check === "functional").map((x) => x.scenario);
    assert.deepEqual([...names(r1), ...names(r2)].sort(), ["shards > home 1", "shards > home 2", "shards > home 3"]);
    assert.equal(names(r1).length + names(r2).length, 3);
    assert.ok(r1.rows.some((x) => x.check === "accessibility"));
    assert.ok(!r2.rows.some((x) => x.check === "accessibility"));
    assert.ok(r1.pageLoads > 0 && r2.pageLoads > 0);
    assert.match(readFileSync(join(root, ".storefront-checks/shard-1-of-2/summary.md"), "utf8"), /Page loads: \d+/);

    const c = await runCli(["combine"], root);
    assert.equal(c.status, 0, c.out);
    const md = readFileSync(join(root, ".storefront-checks/summary.md"), "utf8");
    assert.match(md, /### Storefront checks: 0 failed, 0 could not check, 4 passed · 2 shards/);
    assert.match(md, /^#### Accessibility \(report only\) · Shard 1 of 2$/m);
    assert.doesNotMatch(md, /^#### Shard/m);
    assert.equal(md.match(/\| Result \|/g).length, 1);
  } finally {
    shop.s.close();
  }
});

/** A GitHub API on 127.0.0.1 with no comments yet; records what is posted. */
function fakeGitHub() {
  const posted = [];
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "GET") return res.end("[]");
      posted.push(JSON.parse(body).body);
      res.end('{"id":1}');
    });
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, posted, url: `http://127.0.0.1:${s.address().port}` })));
}

test("comment --file with a missing file still posts, says which result is missing, and exits 2", async () => {
  const gh = await fakeGitHub();
  try {
    const root = dir({ store: "example-store.myshopify.com", themeId: 1 });
    mkdirSync(join(root, "out/job-a"), { recursive: true });
    writeFileSync(join(root, "out/job-a/summary.md"), "<!-- storefront-checks:summary -->\n### Storefront checks: 0 failed, 0 could not check, 1 passed\n");
    const r = await runCli(["comment", "--pr", "7", "--file", "out/job-a/summary.md", "--file", "out/job-b/summary.md"], root, { GH_TOKEN: "fake", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: gh.url });
    assert.equal(r.status, 2, r.out);
    assert.equal(gh.posted.length, 1);
    assert.match(gh.posted[0], /^<!-- storefront-checks:summary -->\n> \*\*No result from `job-b`\.\*\*/);
    assert.match(gh.posted[0], /### job-a[\s\S]*1 passed[\s\S]*### job-b\n\n\*\*No result:\*\*/);
    assert.ok(!existsSync(join(root, "out/job-b")));
  } finally {
    gh.s.close();
  }
});

test("fake-store run writes diagnosis.json: theme served, failing-step requests and console errors, page snapshot", { timeout: 300_000 }, async () => {
  const s = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    if (u.startsWith("/missing")) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" });
    // One error while the page opens (an earlier step), one 1.5 s later (during the failing step).
    res.end(`<!doctype html><html lang="en"><head><title>Fake</title></head><body><main><h1>Home</h1><p>Welcome</p></main><script>window.Shopify = { theme: { id: 222 } }; console.error("early error"); fetch("/missing-early?t=1"); setTimeout(() => { console.error("late error https://example-store.myshopify.com/x.js?token=abc"); fetch("/missing-late?token=abc"); }, 1500);</script></body></html>`);
  });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  try {
    const feature = `Feature: evidence\n\n  Scenario: welcome\n    Given I open page "home"\n    Then I see the text "Welcome"\n\n  Scenario: missing text\n    Given I open page "home"\n    Then I see the text "Not on the page"`;
    const root = dir({ store: `http://127.0.0.1:${s.address().port}`, themeId: "222", timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1, visibleTimeoutSeconds: 4 } }, { "checks/features/evidence.feature": feature });
    const r = await runCli(["run", "--retries=0"], root);
    assert.equal(r.status, 1, r.out.slice(-3000));
    const diag = JSON.parse(readFileSync(join(root, ".storefront-checks/diagnosis.json"), "utf8"));
    assert.equal(diag.environment, "local");
    assert.equal(diag.themeId, "222");
    const pass = diag.scenarios.find((x) => x.scenario.endsWith("welcome"));
    const fail = diag.scenarios.find((x) => x.scenario.endsWith("missing text"));
    assert.equal(pass.themeServed, "222");
    assert.ok(pass.documents.some((d) => d.path === "/" && d.themePin === true && d.status === 200), JSON.stringify(pass));
    assert.equal(fail.outcome, "fail");
    assert.equal(fail.themeServed, "222");
    assert.match(fail.step, /Not on the page/);
    assert.deepEqual(fail.failedRequests, [{ method: "GET", path: "/missing-late", status: 404 }]);
    // Chromium logs the 404 itself; the early error of the previous step is gone.
    assert.deepEqual(fail.consoleErrors, ["late error https://example-store.myshopify.com/x.js", "Failed to load resource: the server responded with a status of 404 (Not Found)"]);
    assert.match(fail.snapshot, /^# Page snapshot\n\n```yaml\n[\s\S]*heading "Home"/);
    assert.ok(!JSON.stringify(diag).includes("unused-fake"));
    const results = JSON.parse(readFileSync(join(root, ".storefront-checks/results.json"), "utf8"));
    assert.ok(results.rows.every((row) => !("evidence" in row)));
  } finally {
    s.close();
  }
});
