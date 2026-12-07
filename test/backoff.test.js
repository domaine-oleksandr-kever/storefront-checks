const test = require("node:test");
const assert = require("node:assert/strict");
const { backoffMs, startStep, MAX_BACKOFF_MS } = require("../dist/blocks");

test("backoff uses Retry-After seconds or date, else the configured wait, capped at 120 s", () => {
  assert.equal(backoffMs(undefined, 60_000), 60_000);
  assert.equal(backoffMs("30", 60_000), 30_000);
  assert.equal(backoffMs("3600", 60_000), MAX_BACKOFF_MS);
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(backoffMs("Thu, 01 Jan 2026 00:00:45 GMT", 60_000, now), 45_000);
  assert.equal(backoffMs("not a value", 60_000), 60_000);
  assert.equal(backoffMs(undefined, 500_000), MAX_BACKOFF_MS);
});

test("start step: wait out a cooldown, retry only a refused attempt, stop after a second refusal", () => {
  const now = 1_000_000;
  assert.deepEqual(startStep(0, {}, undefined, now), { kind: "run", waitMs: 0 });
  assert.deepEqual(startStep(0, { backoffMs: 60_000 }, undefined, now), { kind: "run", waitMs: 60_000 });
  assert.deepEqual(startStep(1, {}, { blocked: true }, now), { kind: "run", waitMs: 0 });
  assert.deepEqual(startStep(1, {}, { blocked: false, message: "boom" }, now), { kind: "repeat-failure", message: "boom" });
  assert.deepEqual(startStep(0, { stopped: true }, undefined, now), { kind: "stop" });
});

test("a repeated failure's message carries one Error prefix, not two", () => {
  const { startStep: start } = require("../dist/blocks");
  const step = start(1, {}, { blocked: false, message: "Error: expect(locator).toBeVisible() failed" });
  assert.equal(step.message, "expect(locator).toBeVisible() failed");
  assert.equal(new Error(step.message).toString(), "Error: expect(locator).toBeVisible() failed");
});

test("the backoff is the full configured time, however long the worker took to restart", () => {
  // The state is written when the refused scenario ends; the retry's gate runs seconds later.
  const state = { backoffMs: backoffMs(undefined, 60_000) };
  assert.deepEqual(startStep(1, state, { blocked: true }), { kind: "run", waitMs: 60_000 });
  assert.deepEqual(startStep(1, { backoffMs: backoffMs("30", 60_000) }, { blocked: true }), { kind: "run", waitMs: 30_000 });
});
