const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { skillDifferences, SKILL_SOURCE } = require("../dist/skill");

const cli = join(__dirname, "../dist/cli.js");

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sc-skill-")));
  spawnSync("git", ["init", "-q", root]);
  const sub = join(root, "storefront-checks");
  mkdirSync(sub);
  return { root, sub, target: join(root, ".claude", "skills", "storefront-scenario") };
}

function skill(cwd, ...args) {
  return spawnSync(process.execPath, [cli, "skill", ...args], { cwd, encoding: "utf8" });
}

test("skill --check: missing, then --install from a subfolder copies the package's folder to the repo root, then same", () => {
  const { sub, target } = repo();
  const missing = skill(sub, "--check");
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /^storefront-checks skill: missing in .*\.claude\/skills\/storefront-scenario; run npx storefront-checks skill --install\n$/);

  const installed = skill(sub, "--install");
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /^storefront-checks skill: installed \d+ files from package [\d.]+ in .*; commit that folder\n$/);
  assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), readFileSync(join(SKILL_SOURCE, "SKILL.md"), "utf8"));
  assert.deepEqual(skillDifferences(SKILL_SOURCE, target), []);

  const same = skill(sub);
  assert.equal(same.status, 0);
  assert.match(same.stdout, /^storefront-checks skill: same as package [\d.]+ in /);
  assert.equal(same.stdout.split("\n").filter(Boolean).length, 1);
});

test("skill --check: an edited or extra file differs, prints one line without file contents; --install replaces the folder", () => {
  const { root, target } = repo();
  assert.equal(skill(root, "--install").status, 0);
  writeFileSync(join(target, "SKILL.md"), "edited by hand\n");
  writeFileSync(join(target, "extra.md"), "not in the package\n");

  const differs = skill(root, "--check");
  assert.equal(differs.status, 1);
  assert.match(differs.stdout, /^storefront-checks skill: 2 file\(s\) differ from package [\d.]+ in .*; run npx storefront-checks skill --install\n$/);
  assert.doesNotMatch(differs.stdout, /edited by hand|not in the package/);

  assert.equal(skill(root, "--install").status, 0);
  assert.equal(existsSync(join(target, "extra.md")), false, "files the package does not have are removed");
  assert.equal(skill(root, "--check").status, 0);
});

test("skill: outside a git repository or with an unknown argument it exits 2", () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "sc-skill-nogit-")));
  const r = spawnSync(process.execPath, [cli, "skill", "--check"], { cwd: outside, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not inside a git repository/);
  assert.equal(skill(outside, "--frobnicate").status, 2);
  assert.equal(skill(outside, "--check", "--install").status, 2);
});
