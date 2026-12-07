const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const http = require("node:http");
const { resolveTheme, themeVariable, themeNameVariable, setLocalTheme, clearLocalTheme, rememberThemeName, cachedName, cleanName, readThemeLines, themeLine } = require("../dist/theme");
const { loadConfig } = require("../dist/config");
const { PASSWORD_FILE, storeVariable } = require("../dist/password");

const cli = join(__dirname, "../dist/cli.js");
const STORE = "example-store.myshopify.com";
const CONFIG_THEME = "123456789012";
const OTHER = "210987654321";
const SECRET = "theme-test-s3cret";

function project(config = {}) {
  const root = mkdtempSync(join(tmpdir(), "sc-theme-"));
  writeFileSync(join(root, "storefront-checks.config.json"), JSON.stringify({ store: STORE, themeId: CONFIG_THEME, ...config }));
  return root;
}

/** A child environment where the run counts as local and no ambient theme or password leaks in, plus `extra`. */
function cleanEnv(extra = {}) {
  const env = { ...process.env, CI: "", GITHUB_ACTIONS: "", THEME_ID: "", ...extra };
  for (const k of Object.keys(env)) if ((k.startsWith("STORE_PASSWORD") || k.startsWith("STOREFRONT_")) && !(k in extra)) delete env[k];
  return env;
}

const theme = (root, args, extra) => spawnSync(process.execPath, [cli, "theme", ...args], { cwd: root, encoding: "utf8", env: cleanEnv(extra) });

/** loadConfig with exactly these run variables set, restoring the process environment afterwards. */
function configWith(root, vars) {
  const keys = ["CI", "GITHUB_ACTIONS", "THEME_ID"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, vars);
    return loadConfig(root, undefined);
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
  }
}

test("variable names use the password's store derivation", () => {
  assert.equal(themeVariable(STORE), "THEME_ID_EXAMPLE_STORE");
  assert.equal(themeNameVariable(`https://${STORE}`, CONFIG_THEME), `THEME_NAME_EXAMPLE_STORE_${CONFIG_THEME}`);
  assert.equal(storeVariable(STORE).replace("STORE_PASSWORD_", ""), themeVariable(STORE).replace("THEME_ID_", ""));
});

test("precedence: workflow, then local choice in a local run only, then config", () => {
  const variable = "THEME_ID_EXAMPLE_STORE";
  const rows = [
    // workflow, local, environment -> id, source
    ["999", OTHER, "local", "999", "workflow"],
    ["999", OTHER, "ci", "999", "workflow"],
    ["999", undefined, "local", "999", "workflow"],
    ["999", undefined, "ci", "999", "workflow"],
    [undefined, OTHER, "local", OTHER, "local choice"],
    [undefined, OTHER, "ci", CONFIG_THEME, "config"],
    [undefined, undefined, "local", CONFIG_THEME, "config"],
    [undefined, undefined, "ci", CONFIG_THEME, "config"],
    ["", OTHER, "local", OTHER, "local choice"],
    [undefined, "abc", "local", CONFIG_THEME, "config"],
  ];
  for (const [workflow, local, environment, id, source] of rows) {
    const r = resolveTheme({ workflow, local, config: CONFIG_THEME, environment, variable });
    assert.deepEqual([r.themeId, r.themeSource], [id, source], JSON.stringify({ workflow, local, environment }));
    assert.equal(r.note === null, !local || source === "local choice", `note for ${JSON.stringify({ workflow, local, environment })}`);
  }
  assert.match(resolveTheme({ local: OTHER, config: CONFIG_THEME, environment: "ci", variable }).note, /a CI run never reads the local choice/);
  assert.match(resolveTheme({ local: "abc", config: CONFIG_THEME, environment: "local", variable }).note, /not a numeric theme id/);
});

test("loadConfig: the local file never influences a CI run; THEME_ID wins; targets ignore THEME_ID", () => {
  const root = project();
  writeFileSync(join(root, PASSWORD_FILE), `STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\nTHEME_ID_EXAMPLE_STORE=${OTHER}\n`);
  const pick = (c) => [c.themeId, c.themeSource, c.configThemeId];
  assert.deepEqual(pick(configWith(root, {})), [OTHER, "local choice", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(root, { CI: "true" })), [CONFIG_THEME, "config", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(root, { GITHUB_ACTIONS: "true" })), [CONFIG_THEME, "config", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(root, { CI: "true", THEME_ID: "555" })), ["555", "workflow", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(root, { THEME_ID: "555" })), ["555", "workflow", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(project(), {})), [CONFIG_THEME, "config", CONFIG_THEME]);
  const targets = project({ targets: { a: { store: STORE } } });
  writeFileSync(join(targets, PASSWORD_FILE), `THEME_ID_EXAMPLE_STORE=${OTHER}\n`);
  assert.deepEqual(pick(configWith(targets, { THEME_ID: "555" })), [OTHER, "local choice", CONFIG_THEME]);
  assert.deepEqual(pick(configWith(targets, { THEME_ID: "555", CI: "1" })), [CONFIG_THEME, "config", CONFIG_THEME]);
  const line = themeLine({ ...configWith(root, {}), origin: `https://${STORE}` });
  assert.match(line, new RegExp(`^theme ${OTHER}, your local choice .*the repository sets ${CONFIG_THEME}`));
});

test("set, clear and equals-config: the file holds only what differs; password lines untouched", () => {
  const root = project();
  const pw = `STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\n# a comment\n`;
  writeFileSync(join(root, PASSWORD_FILE), pw);
  assert.deepEqual(setLocalTheme(root, STORE, OTHER, CONFIG_THEME), { action: "saved", error: null });
  assert.equal(readFileSync(join(root, PASSWORD_FILE), "utf8"), `${pw}THEME_ID_EXAMPLE_STORE="${OTHER}"\n`);
  assert.deepEqual(setLocalTheme(root, STORE, CONFIG_THEME, CONFIG_THEME), { action: "removed", error: null });
  assert.equal(readFileSync(join(root, PASSWORD_FILE), "utf8"), pw);
  setLocalTheme(root, STORE, OTHER, CONFIG_THEME);
  assert.equal(clearLocalTheme(root, STORE), null);
  assert.equal(readFileSync(join(root, PASSWORD_FILE), "utf8"), pw);
  const only = project();
  setLocalTheme(only, STORE, OTHER, CONFIG_THEME);
  assert.equal(statMode(join(only, PASSWORD_FILE)), 0o600);
  clearLocalTheme(only, STORE);
  assert.equal(existsSync(join(only, PASSWORD_FILE)), false, "an empty file is deleted");
});

function statMode(file) {
  return require("node:fs").statSync(file).mode & 0o777;
}

test("name cache: write, read, one line per name, unchanged file when already cached", () => {
  const root = project();
  writeFileSync(join(root, PASSWORD_FILE), `STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\n`);
  assert.equal(rememberThemeName(root, STORE, OTHER, 'Spring "draft"\nline two'), null);
  const lines = readThemeLines(root);
  assert.equal(cachedName(lines, STORE, OTHER), 'Spring "draft" line two');
  assert.equal(cachedName(lines, STORE, CONFIG_THEME), null);
  assert.equal(lines.get("STORE_PASSWORD_EXAMPLE_STORE"), SECRET);
  const before = readFileSync(join(root, PASSWORD_FILE), "utf8");
  rememberThemeName(root, STORE, OTHER, 'Spring "draft" line two');
  assert.equal(readFileSync(join(root, PASSWORD_FILE), "utf8"), before);
  assert.equal(cleanName("x".repeat(500)).length, 120);
  assert.equal(rememberThemeName(root, STORE, "abc", "x"), null);
  assert.ok(!readFileSync(join(root, PASSWORD_FILE), "utf8").includes("THEME_NAME_EXAMPLE_STORE_abc"));
});

test("theme --show / --json / --set / --use-config through the CLI; password lines never printed nor changed", () => {
  const root = project();
  writeFileSync(join(root, PASSWORD_FILE), `STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\nTHEME_NAME_EXAMPLE_STORE_${CONFIG_THEME}="Main theme"\n`);
  let r = theme(root, []);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `store: ${STORE} (local run)\nrepository theme (config): ${CONFIG_THEME} — Main theme\nlocal choice: none\na run here uses: ${CONFIG_THEME} — Main theme (config)\n`);
  r = theme(root, ["--set", "12ab"]);
  assert.equal(r.status, 2);
  r = theme(root, ["--set", OTHER]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `saved THEME_ID_EXAMPLE_STORE=${OTHER} to ${PASSWORD_FILE}; local runs use ${OTHER}`);
  const json = JSON.parse(theme(root, ["--json"]).stdout);
  assert.deepEqual(json, { store: STORE, environment: "local", config: { id: CONFIG_THEME, name: "Main theme" }, localChoice: { id: OTHER, name: null, ignored: null }, use: { id: OTHER, source: "local choice", name: null } });
  const ci = JSON.parse(theme(root, ["--show", "--json"], { CI: "true" }).stdout);
  assert.deepEqual([ci.use.id, ci.use.source], [CONFIG_THEME, "config"]);
  assert.match(ci.localChoice.ignored, /a CI run never reads the local choice/);
  const wf = JSON.parse(theme(root, ["--show", "--json"], { THEME_ID: "555" }).stdout);
  assert.deepEqual([wf.use.id, wf.use.source], ["555", "workflow"]);
  r = theme(root, ["--set", CONFIG_THEME]);
  assert.equal(r.stdout.trim(), `${CONFIG_THEME} is the repository's theme, so the local choice was removed; local runs use ${CONFIG_THEME}`);
  theme(root, ["--set", OTHER]);
  r = theme(root, ["--use-config"]);
  assert.equal(r.stdout.trim(), `removed the local choice; local runs use the repository's theme ${CONFIG_THEME}`);
  r = theme(root, ["--use-config"]);
  assert.match(r.stdout, /^nothing to clear/);
  const text = readFileSync(join(root, PASSWORD_FILE), "utf8");
  assert.ok(text.startsWith(`STORE_PASSWORD_EXAMPLE_STORE="${SECRET}"\n`));
  assert.ok(!text.includes("THEME_ID_"));
  const pc = spawnSync(process.execPath, [cli, "password", "--clear"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(pc.status, 0);
  assert.equal(readFileSync(join(root, PASSWORD_FILE), "utf8"), `THEME_NAME_EXAMPLE_STORE_${CONFIG_THEME}="Main theme"\n`, "password --clear keeps the theme lines");
  r = theme(root, ["--name", CONFIG_THEME]);
  assert.equal(r.stdout, `${CONFIG_THEME} — Main theme\npage opens: 0\n`, "a cached name opens no page");
});

/**
 * A locked storefront that serves a theme by `preview_theme_id`, remembers a preview in a cookie
 * like a real store, and serves the published theme for no or an unknown parameter. `?preview_theme_id=429` is refused.
 */
function themedStore(password) {
  const themes = { 100: { name: "Live theme", role: "main" }, 200: { name: "Repository theme", role: "unpublished" }, 300: { name: "Tester theme", role: "unpublished" } };
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push(req.url);
    const u = new URL(req.url, "http://x");
    const cookies = req.headers.cookie ?? "";
    if (u.pathname === "/password" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const ok = new URLSearchParams(body).get("password") === password;
        res.writeHead(302, { location: ok ? "/" : "/password", ...(ok ? { "set-cookie": "unlocked=1; Path=/" } : {}) }).end();
      });
      return;
    }
    if (u.pathname === "/cart.js") return res.writeHead(200, { "content-type": "application/json" }).end('{"item_count":0,"items":[]}');
    if (u.pathname === "/password") return res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html lang="en"><head><title>Locked</title></head><body><main><form method="post" action="/password"><label for="p">Password</label><input type="text" id="p" name="password"></form></main></body></html>');
    if (u.searchParams.get("preview_theme_id") === "429") return res.writeHead(429, { "content-type": "text/html" }).end("<title>Too many</title>slow down");
    if (!cookies.includes("unlocked=1")) return res.writeHead(302, { location: "/password" }).end();
    const asked = u.searchParams.get("preview_theme_id");
    const sticky = /preview=(\d+)/.exec(cookies)?.[1];
    const id = asked && themes[asked] ? asked : !asked && sticky ? sticky : "100";
    const t = themes[id];
    const headers = { "content-type": "text/html", ...(asked && themes[asked] ? { "set-cookie": `preview=${asked}; Path=/` } : {}) };
    res.writeHead(200, headers).end(`<!doctype html><html lang="en"><head><title>Fake</title></head><body><main><h1>Home</h1><p>Welcome</p></main><script>window.Shopify = { theme: ${JSON.stringify({ id: Number(id), name: t.name, role: t.role })} }</script></body></html>`);
  });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ s, seen, origin: `http://127.0.0.1:${s.address().port}` })));
}

const runAsync = (args, cwd, extra) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: cleanEnv(extra) });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });

function storeProject(origin, configTheme = "200") {
  const root = project({ store: origin, themeId: configTheme, timing: { loadWaitSeconds: 1, pauseBetweenScenariosSeconds: 0, pauseBetweenPagesSeconds: 1, visibleTimeoutSeconds: 1 } });
  mkdirSync(join(root, "checks/features"), { recursive: true });
  writeFileSync(join(root, "checks/elements.json"), JSON.stringify({ pages: { home: "/" }, elements: {} }));
  writeFileSync(join(root, "checks/features/home.feature"), 'Feature: home\n\n  Scenario: home\n    Given I open page "home"\n    Then I see the text "Welcome"\n');
  writeFileSync(join(root, PASSWORD_FILE), `${storeVariable(origin)}="${SECRET}"\n`);
  return root;
}

test("theme --use-published and --name against a fake store: one open per id, names cached, refusal stops", { timeout: 180_000 }, async () => {
  const shop = await themedStore(SECRET);
  try {
    const root = storeProject(shop.origin);
    const variable = themeVariable(shop.origin);
    let r = await runAsync(["theme", "--name", "200", "300", "999"], root);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^200 — Repository theme\n300 — Tester theme\n999 — name unknown \(the store served theme 100 instead\)\npage opens: \d+\n$/m);
    assert.equal(cachedName(readThemeLines(root), shop.origin, "300"), "Tester theme");
    assert.equal(cachedName(readThemeLines(root), shop.origin, "999"), null);
    r = await runAsync(["theme", "--use-published"], root);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /published theme: 100 — Live theme/);
    assert.match(r.out, new RegExp(`saved ${variable}=100`));
    assert.equal(readThemeLines(root).get(variable), "100");
    assert.equal(readThemeLines(root).get(storeVariable(shop.origin)), SECRET, "the password line is untouched");
    const published = await runAsync(["theme", "--use-published"], storeProject(shop.origin, "100"));
    assert.match(published.out, /100 is the repository's theme, so the local choice was removed/);
    const before = shop.seen.length;
    r = await runAsync(["theme", "--name", "429", "300"], storeProject(shop.origin));
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /could not check: storefront answered 429/);
    assert.match(r.out, /429 — name unknown/);
    assert.equal(shop.seen.slice(before).filter((u) => u.includes("preview_theme_id=300")).length, 0, "no page after the refusal");
    assert.equal(shop.seen.slice(before).filter((u) => u.includes("preview_theme_id=429")).length, 1, "the refusal is not retried");
    for (const out of [r.out, published.out]) assert.ok(!out.includes(SECRET));
  } finally {
    shop.s.close();
  }
});

test("run: a local run checks the local choice and caches its name; a CI run ignores the file", { timeout: 240_000 }, async () => {
  const shop = await themedStore(SECRET);
  try {
    const root = storeProject(shop.origin);
    writeFileSync(join(root, PASSWORD_FILE), `${storeVariable(shop.origin)}="${SECRET}"\n${themeVariable(shop.origin)}=300\n`);
    const local = await runAsync(["run"], root);
    assert.equal(local.status, 0, local.out.slice(-3000));
    assert.match(local.out, /storefront-checks: theme 300, your local choice/);
    const lr = JSON.parse(readFileSync(join(root, ".storefront-checks/results.json"), "utf8"));
    assert.deepEqual([lr.themeId, lr.themeSource], ["300", "local choice"]);
    assert.match(readFileSync(join(root, ".storefront-checks/summary.md"), "utf8"), /Theme: `300` \(local choice\)/);
    assert.equal(JSON.parse(readFileSync(join(root, ".storefront-checks/diagnosis.json"), "utf8")).themeSource, "local choice");
    assert.equal(cachedName(readThemeLines(root), shop.origin, "300"), "Tester theme", "the run cached the served name");

    shop.seen.length = 0;
    const ci = await runAsync(["run"], root, { CI: "true" });
    assert.equal(ci.status, 0, ci.out.slice(-3000));
    assert.match(ci.out, /storefront-checks: theme 200, from the config; .*a CI run never reads the local choice/);
    const cr = JSON.parse(readFileSync(join(root, ".storefront-checks/results.json"), "utf8"));
    assert.deepEqual([cr.themeId, cr.themeSource], ["200", "config"]);
    assert.ok(!shop.seen.some((u) => u.includes("preview_theme_id=300")), "the CI run never asked for the local choice");
    assert.ok(shop.seen.some((u) => u.includes("preview_theme_id=200")));
    assert.equal(cachedName(readThemeLines(root), shop.origin, "200"), null, "a CI run writes no name cache");

    const wf = await runAsync(["run"], root, { CI: "true", THEME_ID: "300" });
    assert.equal(wf.status, 0, wf.out.slice(-3000));
    assert.deepEqual(JSON.parse(readFileSync(join(root, ".storefront-checks/results.json"), "utf8")).themeSource, "workflow");
  } finally {
    shop.s.close();
  }
});
