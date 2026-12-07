/**
 * Which theme a run checks. A QA engineer's choice lives in `.storefront-checks.env`, the password's file:
 * `THEME_ID_<STORE>=<digits>` and remembered names `THEME_NAME_<STORE>_<id>=<name>` (a cache).
 *
 * Precedence: env `THEME_ID` (the workflow; ignored when the config has targets), then the local
 * choice (local runs only, never in CI), then the config's `themeId`.
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunEnvironment } from "./environment";
import { guardFromGit, PASSWORD_FILE, parseEnvFile, storeHandle, withoutVariable, withVariable } from "./password";

export type ThemeSource = "workflow" | "local choice" | "config";

export const themeVariable = (origin: string): string => `THEME_ID_${storeHandle(origin)}`;
export const themeNameVariable = (origin: string, id: string): string => `THEME_NAME_${storeHandle(origin)}_${id}`;

export const THEME_ID_PATTERN = /^\d+$/;
const MAX_NAME = 120;

export type ThemeChoice = { themeId: string; themeSource: ThemeSource; note: string | null };

/** The theme a run uses; `local` is the file's value for this store, if any. */
export function resolveTheme(input: { workflow?: string; local?: string; config: string; environment: RunEnvironment; variable: string }): ThemeChoice {
  const workflow = input.workflow?.trim();
  const local = input.local?.trim();
  const ignored = (why: string) => (local ? `${input.variable} in ${PASSWORD_FILE} (${local}) is ignored: ${why}` : null);
  if (workflow) return { themeId: workflow, themeSource: "workflow", note: ignored("THEME_ID is set") };
  if (local && input.environment === "local") {
    if (THEME_ID_PATTERN.test(local)) return { themeId: local, themeSource: "local choice", note: null };
    return { themeId: input.config, themeSource: "config", note: ignored("not a numeric theme id") };
  }
  return { themeId: input.config, themeSource: "config", note: ignored("a CI run never reads the local choice") };
}

function envFile(root: string): string {
  return join(root, PASSWORD_FILE);
}

/** The file's variables; empty when it is missing or unreadable. */
export function readThemeLines(root: string): Map<string, string> {
  try {
    const file = envFile(root);
    return existsSync(file) ? parseEnvFile(readFileSync(file, "utf8")) : new Map();
  } catch {
    return new Map();
  }
}

/** One line on which theme a run uses and why; printed at the start of a run. */
export function themeLine(config: { themeId: string; themeSource: ThemeSource; configThemeId: string; themeNote: string | null; origin: string }): string {
  const why =
    config.themeSource === "workflow"
      ? "from the workflow (THEME_ID)"
      : config.themeSource === "local choice"
        ? `your local choice (${themeVariable(config.origin)} in ${PASSWORD_FILE}); the repository sets ${config.configThemeId || "none"}, \`storefront-checks theme --use-config\` goes back to it`
        : "from the config";
  return `theme ${config.themeId}, ${why}${config.themeNote ? `; ${config.themeNote}` : ""}.`;
}

/** Applies `change` to the file and writes it with the password file's guarantees; returns an error message or null. */
function editFile(root: string, change: (text: string) => string | null): string | null {
  const file = envFile(root);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const next = change(text);
  if (next === text || (next === null && !existsSync(file))) return null;
  if (next === null) {
    rmSync(file);
    return null;
  }
  const refused = guardFromGit(root, file);
  if (refused) return refused;
  writeFileSync(file, next, { mode: 0o600 });
  chmodSync(file, 0o600);
  return null;
}

/** Saves the local choice, or removes it when `id` is the repository's theme: the file holds only what differs. */
export function setLocalTheme(root: string, origin: string, id: string, configThemeId: string): { action: "saved" | "removed"; error: string | null } {
  const name = themeVariable(origin);
  if (id === configThemeId) return { action: "removed", error: editFile(root, (t) => (t === "" ? null : withoutVariable(t, name))) };
  return { action: "saved", error: editFile(root, (t) => withVariable(t, name, id)) };
}

export function clearLocalTheme(root: string, origin: string): string | null {
  return editFile(root, (t) => (t === "" ? null : withoutVariable(t, themeVariable(origin))));
}

/** A served theme name made safe for one line of the file. */
export function cleanName(name: string): string {
  return name.replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_NAME);
}

/** Caches a theme's name; does nothing when it is already cached as given. Returns an error message or null. */
export function rememberThemeName(root: string, origin: string, id: string, name: string): string | null {
  const value = cleanName(name);
  if (!THEME_ID_PATTERN.test(id) || !value) return null;
  const variable = themeNameVariable(origin, id);
  if (readThemeLines(root).get(variable) === value) return null;
  return editFile(root, (t) => withVariable(t, variable, value));
}

export function cachedName(lines: Map<string, string>, origin: string, id: string): string | null {
  return lines.get(themeNameVariable(origin, id)) || null;
}

export type ThemeConfig = { root: string; origin: string; themeId: string; themeSource: ThemeSource; configThemeId: string; themeNote: string | null; environment: RunEnvironment; target: string | null };

export type ThemeReport = {
  store: string;
  environment: RunEnvironment;
  config: { id: string | null; name: string | null };
  localChoice: { id: string; name: string | null; ignored: string | null } | null;
  use: { id: string; source: ThemeSource; name: string | null };
};

/** What `theme --show` prints; opens no page. */
export function themeReport(config: ThemeConfig, lines = readThemeLines(config.root)): ThemeReport {
  const name = (id: string | null) => (id ? cachedName(lines, config.origin, id) : null);
  const local = lines.get(themeVariable(config.origin))?.trim() || null;
  return {
    store: new URL(config.origin).host,
    environment: config.environment,
    config: { id: config.configThemeId || null, name: name(config.configThemeId || null) },
    localChoice: local ? { id: local, name: THEME_ID_PATTERN.test(local) ? name(local) : null, ignored: config.themeSource === "local choice" ? null : config.themeNote } : null,
    use: { id: config.themeId, source: config.themeSource, name: name(config.themeId) },
  };
}

const named = (id: string | null, name: string | null) => (id ? `${id} — ${name ?? "name not cached"}` : "none");

export function reportLines(r: ThemeReport): string[] {
  return [
    `store: ${r.store} (${r.environment} run)`,
    `repository theme (config): ${named(r.config.id, r.config.name)}`,
    `local choice: ${r.localChoice ? `${named(r.localChoice.id, r.localChoice.name)}${r.localChoice.ignored ? ` (${r.localChoice.ignored})` : ""}` : "none"}`,
    `a run here uses: ${named(r.use.id, r.use.name)} (${r.use.source})`,
  ];
}

const THEME_USAGE = "usage: storefront-checks theme [--show [--json] | --set <id> | --use-config | --use-published | --name [<id>...]] [--target t]";

export async function themeCommand(config: ThemeConfig, args: string[]): Promise<number> {
  const [mode = "--show", ...rest] = args[0] === "--json" ? ["--show", ...args] : args;
  if (mode === "--show") {
    if (rest.some((a) => a !== "--json")) return usage();
    const report = themeReport(config);
    console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : reportLines(report).join("\n"));
    return 0;
  }
  if (mode === "--set") {
    const id = rest[0] ?? "";
    if (rest.length !== 1 || !THEME_ID_PATTERN.test(id)) {
      console.error("storefront-checks theme --set: give one theme id, digits only");
      return 2;
    }
    return reportSet(config, id);
  }
  if (mode === "--use-config" && rest.length === 0) {
    if (!readThemeLines(config.root).has(themeVariable(config.origin))) {
      console.log(`nothing to clear: no local choice for ${new URL(config.origin).host}; runs use the repository's theme ${config.configThemeId || "(none set)"}`);
      return 0;
    }
    const error = clearLocalTheme(config.root, config.origin);
    if (error) return refused(error);
    console.log(`removed the local choice; local runs use the repository's theme ${config.configThemeId || "(none set)"}`);
    return workflowNote(config);
  }
  if (mode === "--use-published" && rest.length === 0) {
    const { readPublished } = await import("./theme-pages");
    const found = await readPublished();
    if (!found.theme) return couldNotCheck(found.problem, found.pageLoads);
    console.log(`published theme: ${found.theme.id} — ${found.theme.name}`);
    console.log(`page opens: ${found.pageLoads ?? "unknown"}`);
    return reportSet(config, found.theme.id);
  }
  if (mode === "--name") {
    if (rest.some((a) => !THEME_ID_PATTERN.test(a))) return usage();
    const lines = readThemeLines(config.root);
    const local = lines.get(themeVariable(config.origin))?.trim();
    const ids = [...new Set(rest.length ? rest : [config.configThemeId, ...(local && THEME_ID_PATTERN.test(local) ? [local] : [])].filter(Boolean))];
    if (!ids.length) {
      console.error("storefront-checks theme --name: no theme id given and none configured");
      return 2;
    }
    const missing = ids.filter((id) => !cachedName(lines, config.origin, id));
    const read = missing.length ? await (await import("./theme-pages")).readNames(missing) : { results: new Map<string, { name: string | null; served: string | null }>(), problem: null, pageLoads: 0 };
    for (const id of ids) {
      const found = read.results.get(id);
      const name = cachedName(lines, config.origin, id) ?? found?.name ?? null;
      const served = !name && found?.served && found.served !== id ? ` (the store served theme ${found.served} instead)` : "";
      console.log(`${id} — ${name ?? "name unknown"}${served}`);
    }
    console.log(`page opens: ${read.pageLoads ?? "unknown"}`);
    if (read.problem) return couldNotCheck(read.problem, null);
    return 0;
  }
  return usage();
}

function usage(): number {
  console.error(THEME_USAGE);
  return 2;
}

function refused(error: string): number {
  console.error(`storefront-checks theme: ${error}`);
  return 2;
}

function couldNotCheck(problem: string | null, pageLoads: number | null): number {
  console.error(`storefront-checks theme: could not check: ${(problem ?? "unknown reason").replace(/^COULD NOT CHECK: /, "")}`);
  if (pageLoads !== null) console.log(`page opens: ${pageLoads}`);
  return 2;
}

function reportSet(config: ThemeConfig, id: string): number {
  const { action, error } = setLocalTheme(config.root, config.origin, id, config.configThemeId);
  if (error) return refused(error);
  console.log(action === "removed" ? `${id} is the repository's theme, so the local choice was removed; local runs use ${id}` : `saved ${themeVariable(config.origin)}=${id} to ${PASSWORD_FILE}; local runs use ${id}`);
  return workflowNote(config);
}

function workflowNote(config: ThemeConfig): number {
  if (config.themeSource === "workflow") console.log(`note: THEME_ID is set in this environment (${config.themeId}), and it wins over the local choice`);
  if (config.environment === "ci") console.log("note: this is a CI run, which never reads the local choice");
  return 0;
}
