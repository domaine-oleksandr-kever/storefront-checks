const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { summarize } = require("../dist/summary");
const { DOCUMENTS_ANNOTATION, OBSERVED_ANNOTATION } = require("../dist/blocks");
const { redact } = require("../dist/crawler");
const d = require("../dist/diagnosis");
const { combine } = require("../dist/combine-shards");

const SECRET = "hunter2-store-pass";
const hide = (t) => redact(t, [SECRET]);
const dir = mkdtempSync(join(tmpdir(), "sc-diag-"));
const config = { target: null, origin: "https://example-store.myshopify.com", themeId: "111", themeSource: "config", profile: join(dir, "none.md"), outputDir: dir, accessibility: null, visual: false, environment: "ci", pauseBetweenScenariosMs: 10000, pauseBetweenPagesMs: 2000, pauseFactor: 1, parallelJobs: 2, passwordEnv: "SC_TEST_PASSWORD" };

test("evidence: lists keep the last 10, query strings stripped, secrets redacted before clipping", () => {
  const failedRequests = Array.from({ length: 14 }, (_, i) => ({ method: "GET", path: `/p/${i}?token=abc`, status: 404 }));
  const long = `${"x".repeat(290)}${SECRET} at https://example-store.myshopify.com/cart.js?key=secret`;
  const consoleErrors = [...Array.from({ length: 11 }, (_, i) => `error ${i}`), long];
  const shaped = d.shapeEvidence({ themeServed: 222, failedRequests, consoleErrors, refusals: [] }, hide);
  assert.equal(shaped.themeServed, "222");
  assert.equal(shaped.failedRequests.length, 10);
  assert.equal(shaped.failedRequests[0].path, "/p/4");
  assert.equal(shaped.consoleErrors.length, 10);
  const last = shaped.consoleErrors.at(-1);
  assert.ok(!last.includes("hunter2"), "a secret cut by the clip must already be gone");
  assert.ok(last.length <= d.MAX_TEXT);
  assert.equal(shaped.refusals, undefined);
  assert.equal(d.stripQueries("see https://example-store.myshopify.com/a?b=1&c=2 and /x"), "see https://example-store.myshopify.com/a and /x");
  assert.equal(d.shapeEvidence(null, hide).themeServed, null);
});

test("pushCapped keeps the newest entries", () => {
  const list = [];
  for (let i = 0; i < 25; i++) d.pushCapped(list, i);
  assert.deepEqual(list, [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
});

test("snapshot: cut at 8 KB, a secret on the boundary is redacted first", () => {
  const file = join(dir, "error-context.md");
  writeFileSync(file, `# Page snapshot\n\n${"- text: a\n".repeat(819)}${SECRET}\n- more`);
  const text = d.snapshotText(file, hide);
  assert.ok(!text.includes("hunter2"));
  assert.match(text, /cut at 8 KB/);
  assert.ok(Buffer.byteLength(text) < d.MAX_SNAPSHOT_BYTES + 200);
  assert.equal(d.snapshotText(join(dir, "missing.md"), hide), undefined);
  const full = join(dir, "full-error-context.md");
  writeFileSync(full, "# Instructions\n\n- Following Playwright test failed.\n\n# Test info\n\n- Name: x\n\n# Error details\n\n```\nError: boom\n```\n\n# Page snapshot\n\n```yaml\n- heading \"Cart\" [level=1]\n```\n\n# Test source\n\n```ts\ntest()\n```\n");
  assert.equal(d.snapshotText(full, hide), '# Page snapshot\n\n```yaml\n- heading "Cart" [level=1]\n```');
  const underError = join(dir, "error-yaml-context.md");
  writeFileSync(underError, "# Instructions\n\n- x\n\n# Error details\n\n```\nError: boom\n```\n\n```yaml\n- main:\n  - heading \"Home\"\n```\n\n# Test source\n\n```ts\ntest()\n```\n");
  assert.equal(d.snapshotText(underError, hide), '# Page snapshot\n\n```yaml\n- main:\n  - heading "Home"\n```');
});

test("expected and received are read from an assertion error", () => {
  const msg = "\x1b[31mError: expect(locator).toHaveText(expected)\x1b[39m\n\nExpected string: \"$10.00\"\nReceived string: \"$12.00\"\nCall log:";
  assert.deepEqual(d.expectedReceived(msg), { expected: '"$10.00"', received: '"$12.00"' });
  assert.deepEqual(d.expectedReceived("Timeout 10000ms exceeded"), {});
});

function report(file, specs) {
  writeFileSync(file, JSON.stringify({ suites: [{ title: "bag.feature", specs }] }));
  return file;
}

function failingRun() {
  const ctx = join(dir, "ctx-error-context.md");
  writeFileSync(ctx, `# Page snapshot\n\n- heading "Cart" [level=1]\n- textbox "Password": ${SECRET}\n`);
  const evidence = { themeServed: 222, failedRequests: [{ method: "POST", path: "/cart/add.js", status: 422 }], consoleErrors: [`Uncaught TypeError at https://example-store.myshopify.com/x.js?v=1 ${SECRET}`], refusals: [{ status: 429, path: "/cart.js", count: 2 }] };
  const notes = [
    { type: d.EVIDENCE_ANNOTATION, description: JSON.stringify(evidence) },
    { type: DOCUMENTS_ANNOTATION, description: JSON.stringify([{ path: "/products/a", status: 200, signed: true }]) },
    { type: OBSERVED_ANNOTATION, description: JSON.stringify({ count: 2, note: SECRET }) },
  ];
  const specs = [
    { title: "adds a product", tags: [], tests: [{ projectName: "functional", status: "unexpected", results: [{ status: "failed", errors: [{ message: `Expected: 3\nReceived: 2 ${SECRET}` }], steps: [{ title: "Given I open page \"product\"" }, { title: "Then the bag count is 3", error: {} }], annotations: notes, attachments: [{ name: "error-context", path: ctx }] }] }] },
    { title: "opens home", tags: [], tests: [{ projectName: "functional", status: "expected", results: [{ status: "passed", errors: [], annotations: [{ type: d.EVIDENCE_ANNOTATION, description: JSON.stringify({ themeServed: 222 }) }, { type: DOCUMENTS_ANNOTATION, description: JSON.stringify([{ path: "/", status: 200, signed: true }]) }] }] }] },
  ];
  return summarize(config, report(join(dir, `r-${Math.random()}.json`), specs), [SECRET], Date.now(), { state: "in use", expires: "2027-01-01", source: "signature", missing: [] }, 7);
}

test("diagnosis: per-scenario evidence and run facts, passing rows keep theme and documents", () => {
  const summary = failingRun();
  const diag = d.buildDiagnosis(config, summary, null, 1, new Date("2026-12-07T00:00:00Z"));
  assert.deepEqual(Object.keys(diag), ["format", "packageVersion", "environment", "target", "store", "themeId", "themeSource", "signature", "pauses", "pageLoads", "setupErrors", "exitCode", "shard", "attempt", "finishedAt", "refusals", "storeErrors", "scenarios"]);
  assert.equal(diag.packageVersion, require("../package.json").version);
  assert.deepEqual(diag.pauses, { beforeScenarioMs: 10000, beforePageMs: 2000, factor: 1 });
  assert.equal(diag.pageLoads, 7);
  const [fail, pass] = diag.scenarios;
  assert.equal(fail.outcome, "fail");
  assert.equal(fail.step, "Then the bag count is 3");
  assert.equal(fail.expected, "3");
  assert.equal(fail.themeServed, "222");
  assert.deepEqual(fail.documents, [{ path: "/products/a", status: 200, signed: true }]);
  assert.deepEqual(fail.refusals, [{ status: 429, path: "/cart.js", count: 2 }]);
  assert.match(fail.snapshot, /heading "Cart"/);
  assert.deepEqual(pass, { check: "functional", scenario: "opens home", outcome: "pass", themeServed: "222", documents: [{ path: "/", status: 200, signed: true }] });
});

test("diagnosis.json never holds the password: redaction over the whole file", () => {
  const summary = failingRun();
  const diag = d.buildDiagnosis(config, summary, null, 1);
  // Even a value that slipped past the field-level passes is caught by the whole-file pass.
  diag.setupErrors.push(`leaked ${SECRET}`);
  const out = mkdtempSync(join(tmpdir(), "sc-diag-out-"));
  d.writeDiagnosis(out, diag, hide);
  const text = readFileSync(join(out, "diagnosis.json"), "utf8");
  assert.ok(!text.includes(SECRET));
  assert.ok(text.includes("***"));
  assert.ok(!text.includes("?v=1"));
});

function shardDiag(index, attempt, extra = {}) {
  return { format: 1, packageVersion: "0.0.13", environment: "ci", target: null, store: "example-store.myshopify.com", themeId: "111", signature: { state: "in use", label: "in use" }, pauses: { beforeScenarioMs: 10000, beforePageMs: 2000, factor: 1 }, pageLoads: 3, setupErrors: [], exitCode: 0, shard: { index, total: 2 }, attempt, finishedAt: `2026-12-07T00:0${attempt}:00Z`, refusals: { refused: 0, other: 0, stopped: false, requests: [] }, storeErrors: { count: 0, requests: [] }, scenarios: [{ check: "functional", scenario: `s${index}-a${attempt}`, outcome: "pass", themeServed: "111", documents: [] }], ...extra };
}

test("merge: latest attempt per shard, scenarios tagged, loads summed, refusals joined", () => {
  const merged = d.mergeDiagnoses([shardDiag(1, 1, { themeSource: "workflow" }), shardDiag(1, 2, { themeSource: "workflow" }), shardDiag(2, 1, { refusals: { refused: 2, other: 1, stopped: false, requests: [{ status: 429, path: "/cart.js", count: 2 }] }, setupErrors: ["x"] })], 2, 2);
  assert.equal(merged.combined, true);
  assert.equal(merged.themeSource, "workflow", "the combined file keeps the theme source");
  assert.deepEqual(merged.scenarios.map((s) => [s.scenario, s.shard]), [["s1-a2", 1], ["s2-a1", 2]]);
  assert.equal(merged.pageLoads, 6);
  assert.equal(merged.refusals.refused, 2);
  assert.deepEqual(merged.setupErrors, ["shard 2: x"]);
  assert.deepEqual(merged.shards.map((s) => s.index), [1, 2]);
  assert.equal(d.mergeDiagnoses([], 0, 2), null);
});

test("combine writes one diagnosis.json and ignores downloaded CI runs", () => {
  const root = mkdtempSync(join(tmpdir(), "sc-diag-comb-"));
  for (const i of [1, 2]) {
    mkdirSync(join(root, `shard-${i}-of-2`), { recursive: true });
    writeFileSync(join(root, `shard-${i}-of-2`, "diagnosis.json"), JSON.stringify(shardDiag(i, 1)));
    writeFileSync(join(root, `shard-${i}-of-2`, "results.json"), JSON.stringify({ exitCode: 0, refusals: { refused: 0 }, rows: [{ check: "functional", scenario: `s${i}`, outcome: "pass" }], shard: { index: i, total: 2 }, attempt: 1 }));
  }
  mkdirSync(join(root, "ci", "99", "shard-1-of-2"), { recursive: true });
  writeFileSync(join(root, "ci", "99", "shard-1-of-2", "diagnosis.json"), JSON.stringify(shardDiag(1, 9)));
  writeFileSync(join(root, "ci", "99", "shard-1-of-2", "results.json"), JSON.stringify({ exitCode: 1, refusals: { refused: 0 }, rows: [], shard: { index: 1, total: 2 }, attempt: 9 }));
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(combine(config, root, root), 0);
  } finally {
    console.log = log;
  }
  const merged = JSON.parse(readFileSync(join(root, "diagnosis.json"), "utf8"));
  assert.deepEqual(merged.scenarios.map((s) => s.scenario), ["s1-a1", "s2-a1"]);
  assert.ok(existsSync(join(root, "summary.md")));
});
