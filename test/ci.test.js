const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { ci, ciArgs, hint, differences, readArtifacts, written, DEFAULT_WORKFLOW } = require("../dist/ci");

const SHA = "abc1234def5678";
const RUN_URL = "https://github.com/example-org/example-repo/actions/runs/42";

function diag(over = {}, scenarios) {
  return {
    format: 1, packageVersion: "0.0.13", environment: "ci", target: null, store: "example-store.myshopify.com", themeId: "111",
    signature: { state: "in use", label: "in use, expires on 2027-01-01 (UTC)" }, pauses: { beforeScenarioMs: 10000, beforePageMs: 2000, factor: 1 },
    pageLoads: 9, setupErrors: [], exitCode: 1, shard: null, attempt: 1, finishedAt: "2026-12-07T10:00:00Z",
    refusals: { refused: 0, other: 0, stopped: false, requests: [] }, storeErrors: { count: 0, requests: [] },
    scenarios: scenarios ?? [
      { check: "functional", scenario: "Bag > adds a product", outcome: "fail", themeServed: "111", documents: [{ path: "/products/a", status: 200, signed: true }], step: "Then the bag count is 1", message: "expect(received).toBe(expected)", expected: "1", received: "0", observed: { variant: 7 }, failedRequests: [{ method: "POST", path: "/cart/add.js", status: 422 }], consoleErrors: ["Uncaught TypeError: x is undefined"], snapshot: "# Page snapshot\n\n```yaml\n- heading \"Bag\" [level=1]\n- text: Your bag is empty\n```" },
      { check: "functional", scenario: "Home > opens", outcome: "pass", themeServed: "111", documents: [{ path: "/", status: 200, signed: true }] },
    ],
    ...over,
  };
}
const localPass = () => diag({ environment: "local", signature: { state: "local run, unsigned", label: "local run, unsigned" }, exitCode: 0 }, [
  { check: "functional", scenario: "Bag > adds a product", outcome: "pass", themeServed: "111", documents: [{ path: "/products/a", status: 200, signed: false }] },
  { check: "functional", scenario: "Home > opens", outcome: "pass", themeServed: "111", documents: [{ path: "/", status: 200, signed: false }] },
]);

/** A fake gh: answers by the first two arguments; `run download` writes `artifacts` into --dir. */
function fakeGh({ missing = false, auth = 0, pr = 0, runs = [[{ databaseId: 42, status: "completed", conclusion: "failure", url: RUN_URL, attempt: 1, createdAt: "2026-12-07T10:00:00Z", workflowName: DEFAULT_WORKFLOW }]], artifacts = { "failure-details-attempt-1/diagnosis.json": diag() } } = {}) {
  const calls = [];
  let listed = 0;
  const gh = (args) => {
    calls.push(args.join(" "));
    if (missing) return { code: 1, stdout: "", stderr: "", missing: true };
    const [a, b] = args;
    if (a === "--version") return { code: 0, stdout: "gh version 2", stderr: "" };
    if (a === "auth") return { code: auth, stdout: "", stderr: auth ? "You are not logged into any GitHub hosts." : "" };
    if (a === "pr") return pr ? { code: 1, stdout: "", stderr: "no pull requests found for branch \"x\"\n" } : { code: 0, stdout: JSON.stringify({ number: 7, headRefOid: SHA, url: "u" }), stderr: "" };
    if (a === "run" && b === "list") return { code: 0, stdout: JSON.stringify(runs[Math.min(listed++, runs.length - 1)]), stderr: "" };
    if (a === "run" && b === "download") {
      const dir = args[args.indexOf("--dir") + 1];
      for (const [file, value] of Object.entries(artifacts)) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        writeFileSync(join(dir, file), JSON.stringify(value));
      }
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { gh, calls };
}

function deps(gh, { local } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-ci-"));
  const outRoot = join(root, ".storefront-checks");
  mkdirSync(outRoot, { recursive: true });
  if (local) writeFileSync(join(outRoot, "diagnosis.json"), JSON.stringify(local));
  let t = 0;
  const lines = [];
  const slept = [];
  return { lines, slept, root, d: { gh, outRoot, localDir: outRoot, cwd: root, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, log: (l) => lines.push(l) } };
}
const opts = (over = {}) => ({ pr: 7, wait: false, timeoutMinutes: 20, workflow: DEFAULT_WORKFLOW, json: false, ...over });

test("ci arguments", () => {
  assert.deepEqual(ciArgs(["--pr", "7"]), opts());
  assert.deepEqual(ciArgs(["--pr", "7", "--wait", "--timeout", "5", "--workflow", "QA", "--json"]), opts({ wait: true, timeoutMinutes: 5, workflow: "QA", json: true }));
  for (const bad of [[], ["--wait"], ["--pr", "x"], ["--pr", "7", "--timeout", "0"], ["--pr", "7", "--timeout"], ["--pr", "7", "--workflow", "--wait"], ["--pr", "7", "--bogus"]]) assert.equal(ciArgs(bad), null, bad.join(" "));
});

test("gh missing, not logged in, PR not found: one line, exit 2", async () => {
  for (const [setup, re] of [[{ missing: true }, /GitHub CLI \(gh\) is not installed/], [{ auth: 1 }, /gh is not logged in; run `gh auth login`/], [{ pr: 1 }, /pull request #7 not found \(no pull requests found/]]) {
    const { lines, d } = deps(fakeGh(setup).gh);
    assert.equal(await ci(opts(), null, d), 2);
    assert.equal(lines.length, 1);
    assert.match(lines[0], re);
  }
});

test("no run and no --wait: exit 2 naming the workflow and commit", async () => {
  const { lines, d } = deps(fakeGh({ runs: [[]] }).gh);
  assert.equal(await ci(opts(), null, d), 2);
  assert.match(lines[0], /no run of workflow "Storefront checks" for the head commit abc1234 of #7/);
});

test("--wait polls until the run completes, at most one progress line per minute", async () => {
  const running = { databaseId: 42, status: "in_progress", conclusion: "", url: RUN_URL, attempt: 1, createdAt: "2026-12-07T10:00:00Z" };
  const runs = [[], [running], [running], [running], [running], [running], [{ ...running, status: "completed", conclusion: "success" }]];
  const { gh, calls } = fakeGh({ runs, artifacts: { "failure-details-attempt-1/diagnosis.json": diag({ exitCode: 0 }, [diag().scenarios[1]]) } });
  const { lines, slept, d } = deps(gh);
  assert.equal(await ci(opts({ wait: true }), null, d), 0);
  assert.equal(slept.length, 6);
  const progress = lines.filter((l) => l.includes("waiting for"));
  assert.ok(progress.length <= 3, progress.join("\n"));
  assert.ok(calls.some((c) => c.startsWith(`run list --commit ${SHA} --workflow Storefront checks`)));
  assert.ok(!lines.some((l) => l.startsWith("Hint")), "a green run prints no hint");
});

test("green run with an expected-to-fail scenario: no hint line; the local file's age is shown", async () => {
  const green = diag({ exitCode: 0 }, [{ ...diag().scenarios[0], outcome: "expected to fail" }, diag().scenarios[1]]);
  const runs = [[{ databaseId: 42, status: "completed", conclusion: "success", url: RUN_URL, attempt: 1, createdAt: "2026-12-07T10:00:00Z" }]];
  const { lines, d } = deps(fakeGh({ runs, artifacts: { "a-attempt-1/diagnosis.json": green } }).gh, { local: localPass() });
  d.now = () => Date.parse("2026-12-07T11:25:00Z");
  assert.equal(await ci(opts(), null, d), 0);
  const text = lines.join("\n");
  assert.doesNotMatch(text, /Hint/);
  assert.match(text, /Local vs CI: compared with \.storefront-checks\/diagnosis\.json, written 2026-12-07 10:00 UTC, 1 h 25 min old; run differences:/);
  assert.equal(hint(green, null), "nothing to explain: CI is green");
});

test("written: time and age, no age when the clock is behind", () => {
  assert.equal(written("2026-12-07T10:00:00Z", Date.parse("2026-12-07T10:25:30Z")), "2026-12-07 10:00 UTC, 25 min old");
  assert.equal(written("2026-12-07T10:00:00Z", 0), "2026-12-07 10:00 UTC");
});

test("--wait times out: prints the run URL, exit 2", async () => {
  const running = { databaseId: 42, status: "queued", conclusion: "", url: RUN_URL, attempt: 1, createdAt: "2026-12-07T10:00:00Z" };
  const { lines, d } = deps(fakeGh({ runs: [[running]] }).gh);
  assert.equal(await ci(opts({ wait: true, timeoutMinutes: 2 }), null, d), 2);
  assert.match(lines.at(-1), new RegExp(`timed out after 2 min; run: ${RUN_URL}`));
});

test("a local --repeat-each row (\"(run 1)\") pairs with the CI row of the same scenario", () => {
  const { differences } = require("../dist/ci");
  const local = localPass();
  local.scenarios = local.scenarios.flatMap((x) => [1, 2].map((n) => ({ ...x, scenario: `${x.scenario} (run ${n})` })));
  const ci = diag();
  const lines = differences(ci, local, ci.scenarios[0]);
  assert.ok(!lines.includes("this scenario is not in the local result"), lines.join("\n"));
  assert.ok(lines.some((l) => /outcome/.test(l)), lines.join("\n"));
});

test("a failure without a received value prints no Received field, and an accessibility row names its check once", async () => {
  const ciDiag = diag();
  delete ciDiag.scenarios[0].received;
  ciDiag.scenarios.push({ ...ciDiag.scenarios[0], check: "accessibility", scenario: "accessibility: home" });
  const { lines, d } = deps(fakeGh({ artifacts: { "failure-details-attempt-1/diagnosis.json": ciDiag } }).gh, { local: localPass() });
  await ci(opts(), null, d);
  const text = lines.join("\n");
  assert.match(text, /^ {2}Expected: 1$/m);
  assert.doesNotMatch(text, /Received/);
  assert.match(text, /FAIL: accessibility: home/i);
  assert.doesNotMatch(text, /accessibility: accessibility:/);
});

test("CI-only failure: compact report with evidence, local differences and the hint", async () => {
  const ciDiag = diag();
  ciDiag.scenarios[0].themeServed = "222";
  const { lines, root, d } = deps(fakeGh({ artifacts: { "failure-details-attempt-1/diagnosis.json": diag({ setupErrors: ["old"] }), "failure-details-attempt-2/diagnosis.json": ciDiag } }).gh, { local: localPass() });
  assert.equal(await ci(opts(), null, d), 1);
  const text = lines.join("\n");
  assert.ok(lines.length < 150);
  assert.match(text, /^storefront-checks ci: PR #7: FAILED \(run 42/);
  assert.match(text, /Theme served: 222 \(under test 111\)/);
  assert.match(text, /Expected: 1 · Received: 0/);
  assert.match(text, /Failed requests \(1\): 422 POST \/cart\/add\.js/);
  assert.match(text, /Snapshot: \.storefront-checks\/ci\/42\/snapshots\/1-Bag-adds-a-product\.txt\n {4}- heading "Bag" \[level=1\]/);
  assert.match(text, /environment: local "local", CI "ci"/);
  assert.match(text, /signature state: local "local run, unsigned", CI "in use"/);
  assert.match(text, /outcome: local pass, CI fail/);
  assert.match(text, /theme served: local 111, CI 222/);
  assert.match(text, /first differing step: CI failed at "Then the bag count is 1"; local passed every step/);
  assert.ok(!/Setup error: old/.test(text), "an older attempt's artifact is ignored");
  assert.equal(lines.at(-1), "Hint (rule-based, verify): CI saw a different theme (served 222, under test 111, local 111)");
  assert.ok(existsSync(join(root, ".storefront-checks/ci/42/snapshots/1-Bag-adds-a-product.txt")));
});

test("no local result: one line says so; --json prints the same content", async () => {
  const { lines, d } = deps(fakeGh().gh);
  assert.equal(await ci(opts({ json: true }), null, d), 1);
  const report = JSON.parse(lines.join("\n"));
  assert.equal(report.outcome, "failed");
  assert.equal(report.localFile, null);
  assert.equal(report.failures[0].snapshotFile, ".storefront-checks/ci/42/snapshots/1-Bag-adds-a-product.txt");
  assert.equal(report.hint, "no automatic hint");
  const { lines: text, d: d2 } = deps(fakeGh().gh);
  await ci(opts(), null, d2);
  assert.ok(text.includes("Local vs CI: no local result in the output folder to compare with."));
});

test("old artifact without diagnosis.json: falls back to results.json and says so", async () => {
  const results = { exitCode: 1, environment: "ci", themeId: "111", store: "example-store.myshopify.com", signatureLabel: "in use", refusals: { refused: 0, other: 0, requests: [], backoffs: 0, backoffSeconds: 0, stopped: false }, rows: [{ check: "functional", scenario: "Bag > adds a product", outcome: "fail", step: "Then the bag count is 1", message: "boom", documents: [{ path: "/products/a", status: 200, signed: true }] }] };
  const { lines, d } = deps(fakeGh({ artifacts: { "failure-details-attempt-1/results.json": results } }).gh);
  assert.equal(await ci(opts(), null, d), 1);
  assert.match(lines.join("\n"), /no diagnosis\.json \(package older than 0\.0\.13\); read results\.json instead/);
});

test("sharded artifacts without a combined file are merged; an empty artifact is exit 2", async () => {
  const s = (i, outcome) => diag({ shard: { index: i, total: 2 }, exitCode: outcome === "fail" ? 1 : 0 }, [{ check: "functional", scenario: `s${i}`, outcome, themeServed: "111", documents: [] }]);
  const dir = mkdtempSync(join(tmpdir(), "sc-ci-art-"));
  for (const i of [1, 2]) {
    mkdirSync(join(dir, `storefront-shard-${i}-attempt-1`, `shard-${i}-of-2`), { recursive: true });
    writeFileSync(join(dir, `storefront-shard-${i}-attempt-1`, `shard-${i}-of-2`, "diagnosis.json"), JSON.stringify(s(i, i === 2 ? "fail" : "pass")));
  }
  const { diagnosis } = readArtifacts(dir, null);
  assert.equal(diagnosis.exitCode, 1);
  assert.deepEqual(diagnosis.scenarios.map((x) => [x.scenario, x.shard]), [["s1", 1], ["s2", 2]]);
  const { lines, d } = deps(fakeGh({ artifacts: {} }).gh);
  assert.equal(await ci(opts(), null, d), 2);
  assert.match(lines[0], /has no diagnosis\.json or results\.json/);
});

test("workflow concluded failure while every result is green: exit 2", async () => {
  const { lines, d } = deps(fakeGh({ artifacts: { "a-attempt-1/diagnosis.json": diag({ exitCode: 0 }, [diag().scenarios[1]]) } }).gh);
  assert.equal(await ci(opts(), null, d), 2);
  assert.match(lines.join("\n"), /concluded "failure" although every scenario result is green/);
});

test("hint rules apply in order", () => {
  const failing = (over) => diag({}, [{ ...diag().scenarios[0], snapshot: undefined, ...over }]);
  const local = localPass();
  // 1 setup error beats everything below it.
  assert.match(hint({ ...failing({ themeServed: "222" }), setupErrors: ["Crawler signature: expired"], refusals: { refused: 3, other: 0, stopped: true, requests: [{ status: 429, path: "/cart.js", count: 3 }] } }, local), /^setup error: Crawler signature: expired/);
  // 2 refusals the checks depend on, or a challenge, beat a theme difference.
  assert.equal(hint({ ...failing({ themeServed: "222" }), refusals: { refused: 2, other: 0, stopped: false, requests: [{ status: 429, path: "/cart.js", count: 2 }] } }, local), "the store blocked the runner");
  assert.equal(hint(failing({ themeServed: "222", refusals: [{ status: "challenge", path: "/", count: 1 }] }), local), "the store blocked the runner");
  // Refusals no check depends on do not block the verdict.
  assert.notEqual(hint({ ...failing({}), refusals: { refused: 0, other: 4, stopped: false, requests: [] } }, local), "the store blocked the runner");
  // 3 a different theme beats a document 5xx.
  assert.match(hint(failing({ themeServed: "222", documents: [{ path: "/products/a", status: 502, signed: true }] }), local), /^CI saw a different theme/);
  assert.match(hint(failing({ themeServed: "111" }), { ...local, scenarios: [{ ...local.scenarios[0], themeServed: "333" }] }), /^CI saw a different theme \(served 111, under test 111, local 333\)/);
  // An unknown served theme is not a difference.
  assert.equal(hint(failing({ themeServed: null, documents: [{ path: "/products/a", status: 503, signed: true }] }), local), "store or platform error on /products/a");
  // 5 same documents and theme: data or timing.
  assert.equal(hint(failing({}), local), "data or timing — compare the observed values");
  // 6 nothing matches.
  assert.equal(hint(failing({}), null), "no automatic hint");
  assert.equal(hint(failing({ documents: [{ path: "/products/a", status: 404, signed: true }] }), local), "no automatic hint");
});

test("differences list only what differs", () => {
  const ciDiag = diag();
  const same = { ...ciDiag, scenarios: [{ ...ciDiag.scenarios[0] }] };
  assert.deepEqual(differences(ciDiag, same, ciDiag.scenarios[0]), []);
  assert.deepEqual(differences(ciDiag, { ...same, scenarios: [] }, ciDiag.scenarios[0]), ["this scenario is not in the local result"]);
  const d = differences(ciDiag, localPass(), { ...ciDiag.scenarios[0], documents: [{ path: "/products/a", status: 500, signed: true }], refusals: [{ status: 429, path: "/cart.js", count: 1 }] });
  assert.ok(d.includes("document status: local 200 /products/a; CI 500 /products/a"));
  assert.ok(d.includes("refusals: local none; CI 429 /cart.js ×1"));
});

test("run differences name the theme under test and where each came from", () => {
  const { runDifferences } = require("../dist/ci");
  const out = runDifferences(diag({ themeId: "111", themeSource: "workflow" }), diag({ themeId: "333", themeSource: "local choice" }));
  assert.ok(out.includes("theme under test: local 333 (local choice), CI 111 (workflow)"), out.join("\n"));
  assert.ok(runDifferences(diag({ themeId: "111" }), diag({ themeId: "333" })).includes("theme under test: local 333, CI 111"), "older files have no source");
});
