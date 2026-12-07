const test = require("node:test");
const assert = require("node:assert/strict");
const { accessibilityWanted, grepOf, versionMismatch } = require("../dist/run-args");

test("grep forms", () => {
  assert.equal(grepOf(["--grep", "bag"]), "bag");
  assert.equal(grepOf(["-g", "bag"]), "bag");
  assert.equal(grepOf(["--headed", "--grep=bag"]), "bag");
  assert.equal(grepOf(["--headed"]), undefined);
});

test("accessibility scans run only without grep or when grep names accessibility", () => {
  assert.equal(accessibilityWanted([]), true);
  assert.equal(accessibilityWanted(["--repeat-each", "3"]), true);
  assert.equal(accessibilityWanted(["--grep", "home"]), false);
  assert.equal(accessibilityWanted(["--grep", "a product"]), false);
  assert.equal(accessibilityWanted(["--grep", "Accessibility: home"]), true);
  assert.equal(accessibilityWanted(["--grep=bag|accessibility"]), true);
});

test("version mismatch warning", () => {
  assert.equal(versionMismatch("git+https://github.com/o/r.git#v0.0.7", "0.0.7"), null);
  assert.equal(versionMismatch("^0.0.7", "0.0.7"), null);
  assert.equal(versionMismatch(undefined, "0.0.7"), null);
  assert.match(versionMismatch("git+https://github.com/o/r.git#v0.0.7", "0.0.6") ?? "", /asks for v0\.0\.7 but v0\.0\.6 is installed/);
});

const { parallelArg, repeatCount } = require("../dist/run-args");

test("parallel arguments are found", () => {
  assert.equal(parallelArg(["--workers", "4"]), "--workers");
  assert.equal(parallelArg(["--workers=2"]), "--workers=2");
  assert.equal(parallelArg(["-j4"]), "-j4");
  assert.equal(parallelArg(["--fully-parallel"]), "--fully-parallel");
  assert.equal(parallelArg(["--grep", "bag", "--headed"]), undefined);
});

test("repeat count", () => {
  assert.equal(repeatCount([]), 1);
  assert.equal(repeatCount(["--repeat-each", "3"]), 3);
  assert.equal(repeatCount(["--repeat-each=2"]), 2);
});
