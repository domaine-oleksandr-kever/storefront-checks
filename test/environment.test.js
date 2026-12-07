const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { runEnvironment } = require("../dist/environment");
const { signatureStatus, signatureBlocksRun, signatureLabel } = require("../dist/crawler");
const { loadConfig } = require("../dist/config");
const { summarize, pausesLine, unsignedRunNote, CONTROL_RUN_NOTICE } = require("../dist/summary");
const { combineShards } = require("../dist/combine-shards");
const { passwordPrompt } = require("../dist/password");

const INPUT = `sig1=("@authority" "signature-agent");keyid="FAKEKEYQ1=";tag="web-bot-auth";created=1764000000;expires=1893456000`;
const SIG = "sig1=:RkFLRVNJR05BVFVSRQ==:";
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ENV_KEYS = ["CI", "GITHUB_ACTIONS", "STOREFRONT_SIGNATURE", "STOREFRONT_SIGNATURE_TRANSPORT", "T_IN", "T_SIG", "STORE_DOMAIN", "THEME_ID", "STOREFRONT_CHECKS_OUT", "STOREFRONT_CHECKS_TARGET"];

function project(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-env-"));
  mkdirSync(join(root, "checks"), { recursive: true });
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ store: "example-store.myshopify.com", themeId: 1, ...extra }));
  return root;
}

/** loadConfig with exactly `env` for the variables the decision reads. */
function withEnv(env, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
}

test("environment: CI when CI is truthy or GITHUB_ACTIONS is true", () => {
  const cases = [
    [{}, "local"],
    [{ CI: "" }, "local"],
    [{ CI: "false" }, "local"],
    [{ CI: "0" }, "local"],
    [{ CI: "FALSE" }, "local"],
    [{ CI: "true" }, "ci"],
    [{ CI: "1" }, "ci"],
    [{ CI: "yes" }, "ci"],
    [{ GITHUB_ACTIONS: "true" }, "ci"],
    [{ GITHUB_ACTIONS: "false" }, "local"],
    [{ CI: "false", GITHUB_ACTIONS: "true" }, "ci"],
  ];
  for (const [env, want] of cases) assert.equal(runEnvironment(env), want, JSON.stringify(env));
});

const VARS = { none: {}, one: { T_IN: INPUT }, both: { T_IN: INPUT, T_SIG: SIG } };
const SWITCH = { unset: {}, off: { STOREFRONT_SIGNATURE: "off" }, control: { STOREFRONT_SIGNATURE: "off-control-run" }, typo: { STOREFRONT_SIGNATURE: "of" }, empty: { STOREFRONT_SIGNATURE: " " } };
const CI = { local: {}, ci: { CI: "true" } };

// [environment, variables, switch] -> [state, exit code of a run whose only scenario passed, pages opened]
const TABLE = [
  ["local", "none", "unset", "local run, unsigned", 0, true],
  ["local", "one", "unset", "secret missing", 2, false],
  ["local", "both", "unset", "in use", 0, true],
  ["local", "none", "off", "switched off", 0, true],
  ["local", "one", "off", "switched off", 0, true],
  ["local", "both", "off", "switched off", 0, true],
  ["local", "none", "control", "switched off", 0, true],
  ["local", "one", "control", "switched off", 0, true],
  ["local", "both", "control", "switched off", 0, true],
  ["ci", "none", "unset", "secret missing", 2, false],
  ["ci", "one", "unset", "secret missing", 2, false],
  ["ci", "both", "unset", "in use", 0, true],
  ["ci", "none", "off", "switched off in CI", 2, false],
  ["ci", "one", "off", "switched off in CI", 2, false],
  ["ci", "both", "off", "switched off in CI", 2, false],
  ["ci", "none", "control", "control run, unsigned", 2, true],
  ["ci", "one", "control", "control run, unsigned", 2, true],
  ["ci", "both", "control", "control run, unsigned", 2, true],
  ["ci", "both", "typo", "unknown switch value", 2, false],
  ["ci", "none", "typo", "unknown switch value", 2, false],
  ["ci", "both", "empty", "in use", 0, true],
];

const passedReport = (dir) => {
  const file = join(dir, `report-${Math.random()}.json`);
  writeFileSync(file, JSON.stringify({ suites: [{ title: "bag.feature", specs: [{ title: "adds", tags: [], tests: [{ projectName: "functional", status: "expected", results: [{ status: "passed", errors: [], annotations: [] }] }] }] }] }));
  return file;
};

test("decision table: environment x signature variables x switch", () => {
  const root = project({ crawlerSignature: { inputEnv: "T_IN", signatureEnv: "T_SIG" } });
  for (const [where, vars, sw, state, exitCode, opens] of TABLE) {
    const name = `${where} / ${vars} / ${sw}`;
    const env = { ...CI[where], ...VARS[vars], ...SWITCH[sw] };
    const config = withEnv(env, () => loadConfig(root));
    assert.equal(config.environment, where, name);
    const sig = signatureStatus(config.crawlerSignature, env, NOW, config.unsigned);
    assert.equal(sig.state, state, name);
    assert.equal(signatureBlocksRun(sig), !opens, name);
    assert.equal(config.crawlerSignature === null, state !== "in use" && state !== "secret missing", `${name}: signs only when in use`);
    const summary = withEnv(env, () => summarize({ ...config, profile: join(root, "none.md"), outputDir: root }, opens ? passedReport(root) : null, [], NOW, sig));
    assert.equal(summary.exitCode, exitCode, name);
    const line = summary.markdown.split("\n")[3];
    assert.ok(line.includes(`· Run: ${where === "ci" ? "CI" : "local"} ·`), `${name}: ${line}`);
    assert.ok(line.includes(`Crawler signature: ${signatureLabel(sig)}`), name);
  }
});

test("status line texts for the new states", () => {
  const label = (state) => signatureLabel({ state, expires: null, source: null, missing: [] });
  assert.equal(label("local run, unsigned"), "local run, unsigned (configured; its variables are not set on this machine)");
  assert.equal(label("switched off in CI"), "configured, switched off in the workflow (STOREFRONT_SIGNATURE=off is not allowed in CI)");
  assert.equal(label("control run, unsigned"), "unsigned control run (STOREFRONT_SIGNATURE=off-control-run)");
  assert.match(unsignedRunNote("local run, unsigned"), /^local run, unsigned: .*In CI the signature is required\.$/);
});

test("CI with the switch off: callout at the top, no page, exit 2", () => {
  const root = project({ crawlerSignature: { inputEnv: "T_IN", signatureEnv: "T_SIG" } });
  const env = { CI: "true", STOREFRONT_SIGNATURE: "off", ...VARS.both };
  const config = withEnv(env, () => loadConfig(root));
  const s = summarize({ ...config, profile: join(root, "none.md"), outputDir: root }, null, [], NOW, signatureStatus(null, env, NOW, config.unsigned));
  assert.equal(s.exitCode, 2);
  const lines = s.markdown.split("\n");
  assert.equal(
    lines[5],
    "> **Could not check: the crawler signature was switched off in the workflow.** The crawler signature is configured for this store, and the workflow sets `STOREFRONT_SIGNATURE=off`, which is not allowed in CI. Remove the switch from the workflow. For a deliberate unsigned control run, set `STOREFRONT_SIGNATURE=off-control-run`; its result cannot approve the pull request. No pages were opened.",
  );
  assert.match(s.rows[0].message, /^COULD NOT CHECK: the crawler signature is configured for this store and STOREFRONT_SIGNATURE=off switched it off in the workflow; remove the switch/);
});

test("control run: first notice, never green, and stays non-green through combine", () => {
  const root = project({ crawlerSignature: { inputEnv: "T_IN", signatureEnv: "T_SIG" } });
  const env = { CI: "true", STOREFRONT_SIGNATURE: "off-control-run" };
  const config = withEnv(env, () => loadConfig(root));
  const s = withEnv(env, () => summarize({ ...config, profile: join(root, "none.md"), outputDir: root }, passedReport(root), [], NOW));
  assert.equal(s.exitCode, 2);
  assert.equal(s.markdown.split("\n")[5], CONTROL_RUN_NOTICE);
  assert.match(CONTROL_RUN_NOTICE, /^> \*\*Unsigned control run: do not use this result to approve the pull request\.\*\*/);
  assert.deepEqual(s.rows.map((r) => [r.scenario, r.outcome]), [["Unsigned control run", "could not check"], ["adds", "pass"]]);
  const shard = (index) => ({ file: `s${index}`, results: { exitCode: s.exitCode, refusals: s.refusals, rows: s.rows, target: null, store: "example-store.myshopify.com", themeId: "1", signatureLabel: s.signatureLabel, environment: "ci", notices: s.notices, shard: { index, total: 2 }, attempt: 1 } });
  const combined = combineShards([shard(1), shard(2)], 2, null);
  assert.equal(combined.exitCode, 2);
  assert.match(combined.markdown, /· Run: CI · Crawler signature: unsigned control run/);
  assert.match(combined.markdown, /Unsigned control run: do not use this result/);
});

test("CI with an unrecognised switch value: setup error naming the allowed values", () => {
  const root = project({ crawlerSignature: { inputEnv: "T_IN", signatureEnv: "T_SIG" } });
  const env = { CI: "true", STOREFRONT_SIGNATURE: "yes", ...VARS.both };
  const config = withEnv(env, () => loadConfig(root));
  const s = summarize({ ...config, profile: join(root, "none.md"), outputDir: root }, null, [], NOW, signatureStatus(null, env, NOW, config.unsigned));
  assert.equal(s.exitCode, 2);
  assert.match(s.rows[0].message, /STOREFRONT_SIGNATURE holds a value CI does not accept; leave it unset \(signed\) or set it to off-control-run/);
  assert.match(s.markdown, /> \*\*Could not check: `STOREFRONT_SIGNATURE` holds a value CI does not accept/);
});

test("unsigned pause factor: multiplied pauses are capped at 120 s", () => {
  const c = withEnv({}, () => loadConfig(project({ timing: { pauseBetweenScenariosSeconds: 90, pauseBetweenPagesSeconds: 30, unsignedPauseFactor: 3 } })));
  assert.deepEqual([c.pauseBetweenScenariosMs, c.pauseBetweenPagesMs], [120_000, 90_000]);
  const one = withEnv({}, () => loadConfig(project({ timing: { pauseBetweenScenariosSeconds: 120, unsignedPauseFactor: 1 } })));
  assert.equal(one.pauseBetweenScenariosMs, 120_000);
});

test("unsigned pause factor: default 2 on any unsigned run, 1 when signed, explicit values multiplied, validated", () => {
  const signed = { crawlerSignature: { inputEnv: "T_IN", signatureEnv: "T_SIG" } };
  const pauses = (extra, env) => {
    const c = withEnv(env, () => loadConfig(project(extra)));
    return [c.pauseBetweenScenariosMs, c.pauseBetweenPagesMs, c.pauseFactor];
  };
  assert.deepEqual(pauses(signed, VARS.both), [10_000, 2_000, 1]);
  assert.deepEqual(pauses(signed, {}), [20_000, 4_000, 2]);
  assert.deepEqual(pauses({}, {}), [20_000, 4_000, 2], "no signature configured is unsigned too");
  assert.deepEqual(pauses({ ...signed, timing: { pauseBetweenScenariosSeconds: 5, pauseBetweenPagesSeconds: 3, unsignedPauseFactor: 3 } }, { STOREFRONT_SIGNATURE: "off" }), [15_000, 9_000, 3]);
  assert.deepEqual(pauses({ ...signed, timing: { pauseBetweenScenariosSeconds: 5, unsignedPauseFactor: 3 } }, VARS.both), [5_000, 2_000, 1]);
  assert.deepEqual(pauses({ timing: { unsignedPauseFactor: 1 } }, {}), [10_000, 2_000, 1]);
  for (const bad of [0.5, 11, "2"]) assert.throws(() => pauses({ timing: { unsignedPauseFactor: bad } }, {}), /"timing.unsignedPauseFactor" must be a number from 1 to 10/);
  assert.equal(pausesLine({ pauseBetweenScenariosMs: 20_000, pauseBetweenPagesMs: 4_000, pauseFactor: 2 }), "pauses: 20 s before each scenario, 4 s before each further page (unsigned run: the configured pauses × timing.unsignedPauseFactor 2)");
  assert.equal(pausesLine({ pauseBetweenScenariosMs: 10_000, pauseBetweenPagesMs: 2_000, pauseFactor: 1 }), "pauses: 10 s before each scenario, 2 s before each further page");
});

test("the password prompt names the store", () => {
  assert.equal(passwordPrompt("example-store.myshopify.com"), "Store password for example-store.myshopify.com (shown as ***): ");
});
