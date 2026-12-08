const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { storeVariable, parseEnvFile, withVariable, withoutVariable, findPassword, passwordNames, checkLine, applyKeys, starEcho, guardFromGit, missingMessage, PASSWORD_FILE } = require("../dist/password");

const cli = join(__dirname, "../dist/cli.js");
const SECRET = "s3cr=t #with spaces";

function project(config = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-password-"));
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ store: "example-store.myshopify.com", themeId: "123456789012", ...config }));
  return root;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (k.startsWith("STORE_PASSWORD") && !(k in extra)) delete env[k];
  return env;
}

function runCli(root, args, extra = {}) {
  return spawnSync(process.execPath, [cli, "password", ...args], { cwd: root, encoding: "utf8", env: cleanEnv(extra) });
}

test("store-specific name: handle before .myshopify.com, or the whole custom host", () => {
  assert.equal(storeVariable("example-store.myshopify.com"), "STORE_PASSWORD_EXAMPLE_STORE");
  assert.equal(storeVariable("https://example-store.myshopify.com/"), "STORE_PASSWORD_EXAMPLE_STORE");
  assert.equal(storeVariable("https://shop.example.com"), "STORE_PASSWORD_SHOP_EXAMPLE_COM");
  assert.equal(storeVariable("https://my.store-2.example.co.uk:8443"), "STORE_PASSWORD_MY_STORE_2_EXAMPLE_CO_UK");
});

test("names: store-specific first, then passwordEnv, without duplicates", () => {
  assert.deepEqual(passwordNames({ origin: "https://example-store.myshopify.com", passwordEnv: "STORE_PASSWORD" }), ["STORE_PASSWORD_EXAMPLE_STORE", "STORE_PASSWORD"]);
  assert.deepEqual(passwordNames({ origin: "https://example-store.myshopify.com", passwordEnv: "STORE_PASSWORD_EXAMPLE_STORE" }), ["STORE_PASSWORD_EXAMPLE_STORE"]);
});

test("lookup order: env specific, env generic, file specific, file generic; empty counts as unset", () => {
  const names = ["SPECIFIC", "GENERIC"];
  const file = new Map([["SPECIFIC", "file-specific"], ["GENERIC", "file-generic"]]);
  assert.deepEqual(findPassword(names, { SPECIFIC: "env-specific", GENERIC: "env-generic" }, file), { value: "env-specific", from: "environment", name: "SPECIFIC" });
  assert.deepEqual(findPassword(names, { GENERIC: "env-generic" }, file), { value: "env-generic", from: "environment", name: "GENERIC" });
  assert.deepEqual(findPassword(names, { SPECIFIC: "" }, file), { value: "file-specific", from: "file", name: "SPECIFIC" });
  assert.deepEqual(findPassword(names, {}, new Map([["GENERIC", "file-generic"]])), { value: "file-generic", from: "file", name: "GENERIC" });
  assert.equal(findPassword(names, {}, new Map([["SPECIFIC", ""]])), null);
});

test("file parsing: =, # and spaces in values, one pair of quotes, comments, CRLF, no export", () => {
  const vars = parseEnvFile(['# a comment', '', 'A=x=y', 'B=a #b c', 'C="quoted value"', "D='single'", 'E="unbalanced', 'F=""', 'export G=1', '  H = spaced value ', 'I="x"y"', 'J=crlf\r', 'no equals sign'].join("\n"));
  assert.equal(vars.get("A"), "x=y");
  assert.equal(vars.get("B"), "a #b c");
  assert.equal(vars.get("C"), "quoted value");
  assert.equal(vars.get("D"), "single");
  assert.equal(vars.get("E"), '"unbalanced');
  assert.equal(vars.get("F"), "");
  assert.equal(vars.has("G"), false);
  assert.equal(vars.has("export G"), false);
  assert.equal(vars.get("H"), " spaced value ");
  assert.equal(vars.get("I"), 'x"y');
  assert.equal(vars.get("J"), "crlf");
  assert.equal(vars.size, 9);
});

test("write: replaces only that variable, keeps other lines, appends when missing, round-trips any value", () => {
  const start = "# keep me\nOTHER=1\nNAME=old\nNAME=duplicate\nLAST=2";
  const out = withVariable(start, "NAME", SECRET);
  assert.equal(out, `# keep me\nOTHER=1\nNAME="${SECRET}"\nLAST=2\n`);
  assert.equal(parseEnvFile(out).get("NAME"), SECRET);
  assert.equal(withVariable("", "NAME", "v"), 'NAME="v"\n');
  assert.equal(withVariable("OTHER=1\n", "NAME", "v"), 'OTHER=1\nNAME="v"\n');
  for (const v of ['"quoted"', "'", " lead and trail ", "a\"b'c"]) assert.equal(parseEnvFile(withVariable("", "N", v)).get("N"), v);
  assert.throws(() => withVariable("", "N", "a\nb"), /line break/);
});

test("clear: removes that line, keeps others, null when nothing is left", () => {
  assert.equal(withoutVariable("A=1\nNAME=x\nB=2\n", "NAME"), "A=1\nB=2\n");
  assert.equal(withoutVariable("NAME=x\n", "NAME"), null);
  assert.equal(withoutVariable("\nNAME=x\n\n", "NAME"), null);
});

test("check line never carries the value or its length", () => {
  const found = { value: SECRET, from: "file", name: "STORE_PASSWORD_EXAMPLE_STORE" };
  const line = checkLine(found, ["STORE_PASSWORD_EXAMPLE_STORE", "STORE_PASSWORD"]);
  assert.equal(line, "set (from file, variable STORE_PASSWORD_EXAMPLE_STORE)");
  assert.ok(!line.includes(SECRET) && !line.includes(String(SECRET.length)));
  assert.equal(checkLine(null, ["A", "B"]), `missing (looked for A, B in environment and ${PASSWORD_FILE})`);
  assert.match(missingMessage({ origin: "https://example-store.myshopify.com", passwordEnv: "STORE_PASSWORD" }), /npx storefront-checks password --set/);
});

test("hidden input: Enter, Backspace, Ctrl+C, pasted chunks, escape sequences", () => {
  const start = { value: "", done: false, aborted: false, escape: false };
  let s = applyKeys(start, "pa");
  s = applyKeys(s, "sx\u007f");
  s = applyKeys(s, "s\u001b[Dword\r");
  assert.deepEqual(s, { value: "password", done: true, aborted: false, escape: false });
  assert.deepEqual(applyKeys(start, "pasted whole chunk\rtrailing"), { value: "pasted whole chunk", done: true, aborted: false, escape: false });
  assert.equal(applyKeys(start, "abc\u0003").aborted, true);
  assert.equal(applyKeys(start, "\u0004").aborted, true);
  assert.equal(applyKeys(start, "\b\b\r").value, "");
  assert.equal(applyKeys(start, "é😀\u007f\n").value, "é");
});

test("star echo: one star per typed or pasted character, one erased per Backspace, never the value", () => {
  assert.equal(starEcho("", "p"), "*");
  assert.equal(starEcho("p", "pasted"), "*****");
  assert.equal(starEcho("abc", "ab"), "\b \b");
  assert.equal(starEcho("abc", ""), "\b \b".repeat(3));
  assert.equal(starEcho("ab", "ab"), "");
  assert.equal(starEcho("", "é😀"), "**");
  const start = { value: "", done: false, aborted: false, escape: false };
  const s = applyKeys(start, "secret\r");
  assert.ok(!starEcho(start.value, s.value).includes("s"));
});

test("password --check: missing names both variables and the file; exit 1", () => {
  const r = runCli(project(), ["--check"]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), `missing (looked for STORE_PASSWORD_EXAMPLE_STORE, STORE_PASSWORD in environment and ${PASSWORD_FILE})`);
});

test("password (default --check): set from the file, the value never printed", () => {
  const root = project();
  writeFileSync(join(root, PASSWORD_FILE), `STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\n`);
  const r = runCli(root, []);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "set (from file, variable STORE_PASSWORD_EXAMPLE_STORE)");
  assert.ok(!(r.stdout + r.stderr).includes(SECRET));
});

test("password --check: the environment wins over the file, and passwordEnv is honoured", () => {
  const root = project({ passwordEnv: "MY_PASS" });
  writeFileSync(join(root, PASSWORD_FILE), "STORE_PASSWORD_EXAMPLE_STORE=x\n");
  assert.equal(runCli(root, ["--check"]).stdout.trim(), "set (from file, variable STORE_PASSWORD_EXAMPLE_STORE)");
  const r = runCli(root, ["--check"], { MY_PASS: SECRET });
  assert.equal(r.stdout.trim(), "set (from environment, variable MY_PASS)");
  const e = runCli(root, ["--check"], { STORE_PASSWORD_EXAMPLE_STORE: SECRET });
  assert.equal(e.stdout.trim(), "set (from environment, variable STORE_PASSWORD_EXAMPLE_STORE)");
  const g = runCli(project({ passwordEnv: "MY_PASS" }), ["--check"], { MY_PASS: SECRET });
  assert.equal(g.stdout.trim(), "set (from environment, variable MY_PASS)");
});

test("password --set refuses without a terminal, even with input on stdin, and writes nothing", () => {
  const root = project();
  const r = spawnSync(process.execPath, [cli, "password", "--set"], { cwd: root, encoding: "utf8", env: cleanEnv(), input: `${SECRET}\n` });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /needs a real terminal: a person runs `npx storefront-checks password --set` themselves/);
  assert.equal(r.stderr.trim().split("\n").length, 1);
  assert.equal(existsSync(join(root, PASSWORD_FILE)), false);
});

test("password --set takes no value argument", () => {
  const r = runCli(project(), ["--set", SECRET]);
  assert.equal(r.status, 2);
  assert.ok(!(r.stdout + r.stderr).includes(SECRET));
});

test("password --clear removes that store's line and deletes an empty file", () => {
  const root = project();
  const file = join(root, PASSWORD_FILE);
  writeFileSync(file, "OTHER=1\nSTORE_PASSWORD_EXAMPLE_STORE=x\n");
  assert.equal(runCli(root, ["--clear"]).stdout.trim(), `cleared STORE_PASSWORD_EXAMPLE_STORE from ${PASSWORD_FILE}`);
  assert.equal(readFileSync(file, "utf8"), "OTHER=1\n");
  writeFileSync(file, "STORE_PASSWORD_EXAMPLE_STORE=x\n");
  runCli(root, ["--clear"]);
  assert.equal(existsSync(file), false);
  assert.equal(runCli(root, ["--clear"]).stdout.trim(), `nothing to clear: STORE_PASSWORD_EXAMPLE_STORE is not in ${PASSWORD_FILE}`);
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

function repo() {
  const root = project();
  const g = (...a) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8" });
  g("init", "-q");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "test");
  return { root, g };
}

test("git guard: appends the file to info/exclude when nothing ignores it, once", { skip: !hasGit }, () => {
  const { root, g } = repo();
  const file = join(root, PASSWORD_FILE);
  assert.equal(guardFromGit(root, file), null);
  const exclude = readFileSync(join(root, ".git", "info", "exclude"), "utf8");
  assert.ok(exclude.endsWith(`\n${PASSWORD_FILE}\n`) || exclude === `${PASSWORD_FILE}\n`);
  assert.equal(g("check-ignore", "-q", "--", file).status, 0);
  assert.equal(guardFromGit(root, file), null);
  assert.equal(readFileSync(join(root, ".git", "info", "exclude"), "utf8"), exclude);
});

test("git guard: refuses a tracked file", { skip: !hasGit }, () => {
  const { root, g } = repo();
  writeFileSync(join(root, PASSWORD_FILE), "OTHER=1\n");
  g("add", PASSWORD_FILE);
  g("commit", "-q", "-m", "x");
  assert.match(guardFromGit(root, join(root, PASSWORD_FILE)), /is tracked by git/);
});

test("git guard: refuses when a .gitignore rule re-includes the file", { skip: !hasGit }, () => {
  const { root } = repo();
  writeFileSync(join(root, ".gitignore"), `!${PASSWORD_FILE}\n`);
  assert.match(guardFromGit(root, join(root, PASSWORD_FILE)), /still not ignored/);
});

test("git guard: does nothing outside a git work tree", () => {
  const root = project();
  assert.equal(guardFromGit(root, join(root, PASSWORD_FILE)), null);
  assert.equal(existsSync(join(root, ".git")), false);
});

/** A password-protected storefront on 127.0.0.1: `/` redirects to `/password` until the right password is posted. */
function lockedStore(password, form = '<form method="post" action="/password"><label for="p">Password</label><input type="text" id="p" name="password"></form>') {
  const posted = [];
  const fields = [];
  const s = require("node:http").createServer((req, res) => {
    const u = req.url.split("?")[0];
    const unlocked = (req.headers.cookie ?? "").includes("unlocked=1");
    if (u === "/password" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const params = new URLSearchParams(body);
        const ok = [...params.values()].includes(password);
        fields.push(...params.keys());
        posted.push(ok);
        res.writeHead(302, { location: ok ? "/" : "/password", ...(ok ? { "set-cookie": "unlocked=1; Path=/" } : {}) }).end();
      });
      return;
    }
    if (u === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    if (u === "/password") return res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html lang="en"><head><title>Locked</title></head><body><main>${form}</main></body></html>`);
    if (!unlocked) return res.writeHead(302, { location: "/password" }).end();
    res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html lang="en"><head><title>Fake</title></head><body><main><h1>Home</h1><p>Welcome</p></main><script>window.Shopify = { theme: { id: 1 } }</script></body></html>');
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, posted, fields, origin: `http://127.0.0.1:${s.address().port}` })));
}

function filesUnder(dir) {
  const { readdirSync } = require("node:fs");
  return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name)) : [];
}

async function runAgainst(shop, secret) {
  const root = project({ store: shop.origin, themeId: "1", timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1 } });
  require("node:fs").mkdirSync(join(root, "checks/features"), { recursive: true });
  writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/" }, elements: {} }));
  writeFileSync(join(root, "checks/features/home.feature"), 'Feature: home\n\n  Scenario: home\n    Given I open page "home"\n    Then I see the text "Welcome"\n');
  writeFileSync(join(root, PASSWORD_FILE), `${storeVariable(shop.origin)}="${secret}"\n`);
  const out = await new Promise((ok) => {
    const child = require("node:child_process").spawn(process.execPath, [cli, "run"], { cwd: root, env: cleanEnv() });
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    child.stderr.on("data", (d) => (text += d));
    child.on("close", (status) => ok({ status, text }));
  });
  return { root, ...out };
}

test("run: a password only in the file unlocks the store and appears in no output or file", { timeout: 180_000 }, async () => {
  const secret = "file-only-s3cret";
  const shop = await lockedStore(secret);
  try {
    const { root, ...out } = await runAgainst(shop, secret);
    assert.equal(out.status, 0, out.text.slice(-3000));
    assert.deepEqual(shop.posted, [true]);
    const results = JSON.parse(readFileSync(join(root, ".storefront-checks/results.json"), "utf8"));
    assert.ok(results.rows.some((r) => r.scenario === "home > home" && r.outcome === "pass"), JSON.stringify(results.rows));
    assert.ok(!out.text.includes(secret));
    const files = filesUnder(join(root, ".storefront-checks"));
    assert.ok(files.some((f) => f.endsWith("results.json")) && files.some((f) => f.endsWith("summary.md")));
    for (const f of files) assert.ok(!readFileSync(f).toString("latin1").includes(secret), `${f} holds the password`);
  } finally {
    shop.s.close();
  }
});

for (const [name, form] of [
  ["run: unlocks a store whose password field is type=password", '<form method="post" action="/password"><label for="p">Password</label><input type="password" id="p" name="password"></form>'],
  ["run: unlocks a store whose password field has no label", '<form method="post" action="/password"><input type="password" name="password"></form>'],
]) {
  test(name, { timeout: 180_000 }, async () => {
    const secret = "file-only-s3cret";
    const shop = await lockedStore(secret, form);
    try {
      const out = await runAgainst(shop, secret);
      assert.equal(out.status, 0, out.text.slice(-3000));
      assert.deepEqual(shop.posted, [true]);
    } finally {
      shop.s.close();
    }
  });
}

test("run: leaves the email signup field alone", { timeout: 180_000 }, async () => {
  const secret = "file-only-s3cret";
  const shop = await lockedStore(secret, '<form method="post" action="/contact"><input type="email" name="contact[email]" placeholder="Email"></form><form method="post" action="/password"><input type="text" name="pw"></form>');
  try {
    const out = await runAgainst(shop, secret);
    assert.equal(out.status, 0, out.text.slice(-3000));
    assert.deepEqual(shop.posted, [true]);
    assert.ok(!shop.fields.includes("contact[email]"), shop.fields.join());
  } finally {
    shop.s.close();
  }
});
