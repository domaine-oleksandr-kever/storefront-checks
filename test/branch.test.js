const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { branchInfo, branchLines } = require("../dist/branch");

const cli = join(__dirname, "../dist/cli.js");
const GIT_ID = ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];

function git(cwd, ...args) {
  const r = spawnSync("git", [...GIT_ID, "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A bare "remote" with main and develop, the config in `checks/` on main only, cloned. */
function cloned() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sc-branch-")));
  const seed = join(base, "seed");
  spawnSync("git", ["init", "-q", "-b", "main", seed]);
  mkdirSync(join(seed, "checks"));
  writeFileSync(join(seed, "README"), "x\n");
  git(seed, "add", "README");
  git(seed, "commit", "-q", "-m", "init");
  git(seed, "branch", "develop");
  writeFileSync(join(seed, "checks", "storefront-checks.config.json"), "{}\n");
  git(seed, "add", "checks");
  git(seed, "commit", "-q", "-m", "config");
  spawnSync("git", ["clone", "-q", "--bare", seed, join(base, "remote.git")]);
  const work = join(base, "work");
  spawnSync("git", ["clone", "-q", join(base, "remote.git"), work]);
  return { work, checks: join(work, "checks") };
}

const noGh = () => ({ code: 1, stdout: "", stderr: "", missing: true });

test("branch: on main, the default comes from origin/HEAD when gh is missing", () => {
  const { checks } = cloned();
  const info = branchInfo(checks, noGh);
  assert.equal(info.current, "main");
  assert.equal(info.defaultBranch, "main");
  assert.equal(info.defaultSource, "origin/HEAD");
  assert.deepEqual(info.mainLine, ["main", "master", "develop"]);
  assert.equal(info.currentIsMainLine, true);
  assert.equal(info.configHere, true);
  assert.deepEqual(info.configOnRemote, ["main"]);
  assert.equal(info.openPullRequests, null);
  assert.match(branchLines(info).at(-1), /could not check/);
});

test("branch: a feature branch is not main-line; gh supplies the default and the open pull request", () => {
  const { work, checks } = cloned();
  git(work, "checkout", "-q", "-b", "feature/x");
  const calls = [];
  const gh = (args) => {
    calls.push(args.slice(0, 2).join(" "));
    if (args[0] === "repo") return { code: 0, stdout: "trunk\n", stderr: "" };
    return { code: 0, stdout: JSON.stringify([{ number: 7, url: "https://example.invalid/pull/7", baseRefName: "develop" }]), stderr: "" };
  };
  const info = branchInfo(checks, gh);
  assert.equal(info.current, "feature/x");
  assert.equal(info.defaultBranch, "trunk");
  assert.equal(info.defaultSource, "gh");
  assert.deepEqual(info.mainLine, ["main", "master", "develop", "trunk"]);
  assert.equal(info.currentIsMainLine, false);
  assert.deepEqual(info.openPullRequests, [{ number: 7, url: "https://example.invalid/pull/7", base: "develop" }]);
  assert.deepEqual(calls, ["repo view", "pr list"]);
  assert.ok(branchLines(info).includes("open pull requests from current: #7 into develop https://example.invalid/pull/7"));
});

test("branch: develop has no config; detached HEAD is not main-line", () => {
  const { work } = cloned();
  git(work, "checkout", "-q", "develop");
  const onDevelop = branchInfo(work, noGh);
  assert.equal(onDevelop.configHere, false);
  assert.equal(onDevelop.currentIsMainLine, true);
  git(work, "checkout", "-q", "--detach");
  const detached = branchInfo(work, noGh);
  assert.equal(detached.current, null);
  assert.equal(detached.currentIsMainLine, false);
  assert.deepEqual(detached.openPullRequests, []);
});

test("branch --show: makes no git writes; usage and outside a repository exit 2", () => {
  const { work, checks } = cloned();
  const before = git(work, "for-each-ref");
  const status = git(work, "status", "--porcelain");
  const r = spawnSync(process.execPath, [cli, "branch", "--show"], { cwd: checks, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^storefront-checks branch: current: main\n/);
  assert.match(r.stdout, /config here: yes/);
  assert.equal(git(work, "for-each-ref"), before);
  assert.equal(git(work, "status", "--porcelain"), status);
  assert.equal(spawnSync(process.execPath, [cli, "branch", "--nope"], { cwd: checks, encoding: "utf8" }).status, 2);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "sc-nogit-")));
  assert.equal(spawnSync(process.execPath, [cli, "branch", "--show"], { cwd: outside, encoding: "utf8" }).status, 2);
});
