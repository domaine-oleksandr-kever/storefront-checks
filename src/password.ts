/**
 * The storefront password on a QA engineer's machine: `.storefront-checks.env` next to the config file,
 * written only by `password --set` from a masked terminal prompt, so an agent never sees the value.
 *
 * Lookup order: env store-specific name, env `passwordEnv`, file store-specific name, file `passwordEnv`.
 * The store-specific name is `STORE_PASSWORD_` + the store handle, e.g. STORE_PASSWORD_EXAMPLE_STORE.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ProjectConfig } from "./config";

export const PASSWORD_FILE = ".storefront-checks.env";
export const SET_COMMAND = "npx storefront-checks password --set";

/** `example-store.myshopify.com` → `EXAMPLE_STORE`; a custom domain uses its whole host. Names every per-store line of the file. */
export function storeHandle(origin: string): string {
  const host = new URL(/^https?:\/\//.test(origin) ? origin : `https://${origin}`).hostname;
  const handle = host.endsWith(".myshopify.com") ? host.slice(0, -".myshopify.com".length) : host;
  return handle.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** `example-store.myshopify.com` → `STORE_PASSWORD_EXAMPLE_STORE`. */
export function storeVariable(origin: string): string {
  return `STORE_PASSWORD_${storeHandle(origin)}`;
}

/** `NAME=value` lines: no `export`, no interpolation, no inline comments; one pair of wrapping quotes is stripped. */
export function parseEnvFile(text: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const eq = line.indexOf("=");
    if (line.trimStart().startsWith("#") || eq === -1) continue;
    const name = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    let value = line.slice(eq + 1);
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    vars.set(name, value);
  }
  return vars;
}

function lineName(line: string): string | null {
  const eq = line.indexOf("=");
  return eq === -1 ? null : line.slice(0, eq).trim();
}

/** The file with `name` set to `value`: its first line replaced (later duplicates dropped), or appended; other lines kept. */
export function withVariable(text: string, name: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`${name} cannot contain a line break`);
  const entry = `${name}="${value}"`;
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  let placed = false;
  for (const line of lines) {
    if (lineName(line) !== name) out.push(line);
    else if (!placed) {
      out.push(entry);
      placed = true;
    }
  }
  if (!placed) out.push(entry);
  return `${out.join("\n")}\n`;
}

/** The file without `name`; null when nothing but blank lines would remain. */
export function withoutVariable(text: string, name: string): string | null {
  const kept = text.replace(/\n$/, "").split("\n").filter((l) => lineName(l) !== name);
  return kept.some((l) => l.trim() !== "") ? `${kept.join("\n")}\n` : null;
}

export type PasswordSource = { value: string; from: "environment" | "file"; name: string };

/** The names looked for, in order, without duplicates. */
export function passwordNames(config: Pick<ProjectConfig, "origin" | "passwordEnv">): string[] {
  return [...new Set([storeVariable(config.origin), config.passwordEnv])];
}

export function findPassword(names: string[], env: NodeJS.ProcessEnv, file: Map<string, string>): PasswordSource | null {
  for (const name of names) if (env[name]) return { value: env[name]!, from: "environment", name };
  for (const name of names) if (file.get(name)) return { value: file.get(name)!, from: "file", name };
  return null;
}

export function passwordFile(config: Pick<ProjectConfig, "root">): string {
  return join(config.root, PASSWORD_FILE);
}

export function readEnvFile(file: string): Map<string, string> {
  return existsSync(file) ? parseEnvFile(readFileSync(file, "utf8")) : new Map();
}

export function resolvePassword(config: Pick<ProjectConfig, "root" | "origin" | "passwordEnv">, env = process.env): PasswordSource | null {
  return findPassword(passwordNames(config), env, readEnvFile(passwordFile(config)));
}

/**
 * Puts the resolved password into `passwordEnv`, where the unlock, the Playwright child process and
 * every redaction list already read it.
 */
export function applyStoredPassword(config: ProjectConfig): void {
  const found = resolvePassword(config);
  if (found) process.env[config.passwordEnv] = found.value;
}

/** The `--check` line; never carries the value or its length. */
export function checkLine(found: PasswordSource | null, names: string[]): string {
  if (found) return `set (from ${found.from}, variable ${found.name})`;
  return `missing (looked for ${names.join(", ")} in environment and ${PASSWORD_FILE})`;
}

export function missingMessage(config: Pick<ProjectConfig, "origin" | "passwordEnv">): string {
  return `the store password is not set (looked for ${passwordNames(config).join(", ")} in the environment and ${PASSWORD_FILE}); a person saves it by running \`${SET_COMMAND}\` in a terminal`;
}

/** Masked-input state after one chunk of terminal bytes; a pasted chunk holds many characters. */
export type KeyState = { value: string; done: boolean; aborted: boolean; escape: boolean };

export function applyKeys(state: KeyState, chunk: string): KeyState {
  let { value, done, aborted, escape } = state;
  for (const ch of chunk) {
    if (done || aborted) break;
    if (escape) {
      // Arrow keys and the like arrive as ESC [ ... final byte; none of it is part of the password.
      if (/[A-Za-z~]/.test(ch)) escape = false;
      continue;
    }
    if (ch === "\r" || ch === "\n") done = true;
    else if (ch === "\u0003" || (ch === "\u0004" && value === "")) aborted = true;
    else if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
    else if (ch === "\u001b") escape = true;
    else if (ch >= " ") value += ch;
  }
  return { value, done, aborted, escape };
}

/** What the terminal shows for one chunk: a star per character added, an erased star per character removed. */
export function starEcho(before: string, after: string): string {
  const diff = [...after].length - [...before].length;
  return diff > 0 ? "*".repeat(diff) : "\b \b".repeat(-diff);
}

/** The masked prompt of `password --set`, naming the store the password is for. */
export function passwordPrompt(host: string): string {
  return `Store password for ${host} (shown as ***): `;
}

function promptHidden(question: string): Promise<string | null> {
  return new Promise((done) => {
    const input = process.stdin;
    process.stdout.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.resume();
    let state: KeyState = { value: "", done: false, aborted: false, escape: false };
    const onData = (chunk: string) => {
      const before = state.value;
      state = applyKeys(state, chunk);
      process.stdout.write(starEcho(before, state.value));
      if (!state.done && !state.aborted) return;
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      process.stdout.write("\n");
      done(state.aborted ? null : state.value);
    };
    input.on("data", onData);
  });
}

function git(root: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return { status: r.error ? null : r.status, out: (r.stdout ?? "").trim() };
}

/**
 * Makes sure git will never commit the password file: refuses when it is tracked, and adds it to
 * `info/exclude` when nothing ignores it yet. Returns an error message, or null when it is safe.
 */
export function guardFromGit(root: string, file: string): string | null {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]).out !== "true") return null;
  if (git(root, ["ls-files", "--error-unmatch", "--", file]).status === 0) return `${PASSWORD_FILE} is tracked by git; remove it from the repository (git rm --cached ${PASSWORD_FILE}) and commit that before saving anything in it`;
  if (git(root, ["check-ignore", "-q", "--", file]).status === 0) return null;
  const common = git(root, ["rev-parse", "--git-common-dir"]).out;
  const exclude = join(isAbsolute(common) ? common : resolve(root, common), "info", "exclude");
  mkdirSync(dirname(exclude), { recursive: true });
  const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  appendFileSync(exclude, `${before && !before.endsWith("\n") ? "\n" : ""}${PASSWORD_FILE}\n`);
  if (git(root, ["check-ignore", "-q", "--", file]).status === 0) return null;
  return `${PASSWORD_FILE} is still not ignored by git after adding it to ${exclude} (a .gitignore rule re-includes it); fix that before saving anything in it`;
}

export const NO_TERMINAL = `storefront-checks password --set needs a real terminal: a person runs \`${SET_COMMAND}\` themselves and types the password; it never reads the password from a pipe or an argument.`;

export async function passwordCommand(config: ProjectConfig, args: string[]): Promise<number> {
  const mode = args.length === 0 ? "--check" : args.length === 1 ? args[0] : "";
  const names = passwordNames(config);
  const file = passwordFile(config);
  const name = names[0];
  if (mode === "--check") {
    const found = resolvePassword(config);
    console.log(checkLine(found, names));
    return found ? 0 : 1;
  }
  if (mode === "--clear") {
    if (!existsSync(file) || !readEnvFile(file).has(name)) {
      console.log(`nothing to clear: ${name} is not in ${PASSWORD_FILE}`);
      return 0;
    }
    const rest = withoutVariable(readFileSync(file, "utf8"), name);
    if (rest === null) rmSync(file);
    else writeFileSync(file, rest);
    console.log(`cleared ${name} from ${PASSWORD_FILE}${rest === null ? " (the file was empty, so it was deleted)" : ""}`);
    return 0;
  }
  if (mode !== "--set") {
    console.error("usage: storefront-checks password [--check | --set | --clear] [--target t]");
    return 2;
  }
  if (!process.stdin.isTTY) {
    console.error(NO_TERMINAL);
    return 2;
  }
  const refused = guardFromGit(config.root, file);
  if (refused) {
    console.error(`storefront-checks password: ${refused}`);
    return 2;
  }
  const value = await promptHidden(passwordPrompt(new URL(config.origin).host));
  if (value === null) {
    console.error("storefront-checks password: cancelled; nothing was saved");
    return 1;
  }
  if (value === "") {
    console.error("storefront-checks password: nothing was typed; nothing was saved");
    return 1;
  }
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, withVariable(text, name, value), { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log(`saved ${name} to ${PASSWORD_FILE}`);
  return 0;
}
