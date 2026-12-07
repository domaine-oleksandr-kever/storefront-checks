const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { loadSchema, schemaKeys, unknownKeys } = require("../dist/config-info");

const cli = join(__dirname, "../dist/cli.js");

/** Every config key src/config.ts reads, as a dotted path, found by scanning its source. */
function keysTheCodeReads() {
  const src = readFileSync(join(__dirname, "../src/config.ts"), "utf8");
  const found = new Set();
  for (const m of src.matchAll(/\braw\.(\w+)(?:\?\.(\w+))?/g)) if (m[1] !== "targets" && m[1] !== "timing") found.add(m[2] ? `${m[1]}.${m[2]}` : m[1]);
  for (const m of src.matchAll(/\bfields\.(\w+)/g)) found.add(m[1]);
  for (const m of src.matchAll(/\bsig\.(\w+)/g)) found.add(`crawlerSignature.${m[1]}`);
  for (const m of src.matchAll(/\ba11y\.(\w+)/g)) found.add(`checks.accessibility.${m[1]}`);
  for (const m of src.matchAll(/\bseconds\("(\w+)"/g)) found.add(`timing.${m[1]}`);
  for (const m of src.matchAll(/\braw\.timing\?\.(\w+)/g)) found.add(`timing.${m[1]}`);
  if (/raw\.targets/.test(src)) found.add("targets");
  return [...found];
}

const missingFrom = (schema) => {
  const known = new Set(schemaKeys(schema).map((k) => k.key));
  return keysTheCodeReads().filter((k) => !known.has(k));
};

test("every config key the code reads is described in the schema", () => {
  const read = keysTheCodeReads();
  assert.ok(read.length >= 20, `the scan found only ${read.length} keys: ${read}`);
  for (const k of ["parallel.jobs", "timing.visibleTimeoutSeconds", "crawlerSignature.transport", "checks.accessibility.mode", "cart.ignoreZeroPriceLines"]) assert.ok(read.includes(k), `scan misses ${k}`);
  assert.deepEqual(missingFrom(loadSchema()), []);
});

test("the completeness check fails when the schema loses a key", () => {
  const schema = loadSchema();
  delete schema.properties.parallel.properties.jobs;
  delete schema.$defs.crawlerSignature.properties.expires;
  assert.deepEqual(missingFrom(schema).sort(), ["crawlerSignature.expires", "parallel.jobs"]);
});

test("every schema key has a description, and defaults match the loader's", () => {
  const keys = schemaKeys();
  for (const k of keys) assert.ok(k.description, `${k.key} has no description`);
  const def = (key) => keys.find((k) => k.key === key).default;
  assert.deepEqual([def("parallel.jobs"), def("timing.loadWaitSeconds"), def("timing.pauseBetweenScenariosSeconds"), def("timing.pauseBetweenPagesSeconds"), def("timing.blockedBackoffSeconds"), def("timing.visibleTimeoutSeconds"), def("timing.unsignedPauseFactor")], [1, 20, 10, 2, 60, 10, 2]);
  assert.deepEqual([def("passwordEnv"), def("outputDir"), def("features"), def("elements"), def("profile")], ["STORE_PASSWORD", ".storefront-checks", "checks/features", "checks/elements.json", "checks/store-profile.md"]);
});

test("unknown keys are found at any depth, a target's keys included", () => {
  assert.deepEqual(unknownKeys({ store: "x", timing: { loadWait: 1 }, targets: { a: { store: "y", theme: 1 } }, parallel: { jobs: 2 }, checks: { accessibility: { pages: ["home"] } } }), ["timing.loadWait", "targets.a.theme"]);
});

test("config prints each key with its value, default and meaning, and flags unknown keys", () => {
  const root = mkdtempSync(join(tmpdir(), "sc-config-"));
  mkdirSync(join(root, "checks"), { recursive: true });
  writeFileSync(join(root, "checks/elements.json"), "{}");
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ $schema: "./node_modules/storefront-checks/storefront-checks.schema.json", store: "example-store.myshopify.com", themeId: 1, parallel: { jobs: 3 }, extra: true }));
  const r = spawnSync(process.execPath, [cli, "config"], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /^parallel\.jobs = 3\n {4}How many CI jobs share the scenarios/m);
  assert.match(r.stdout, /^timing\.loadWaitSeconds = 20 \(default\)/m);
  assert.match(r.stdout, /^timing\.unsignedPauseFactor = 2 \(default\)/m);
  assert.match(r.stdout, /^timing\.pauseBetweenScenariosSeconds = 10 \(default\) \(in effect: 20\)/m);
  assert.match(r.stdout, /^crawlerSignature = off \(default\)/m);
  assert.doesNotMatch(r.stdout, /^crawlerSignature\.transport/m);
  assert.match(r.stdout, /^checks\.accessibility = off \(default\)/m);
  assert.match(r.stderr, /"extra" is not a known key/);
});
