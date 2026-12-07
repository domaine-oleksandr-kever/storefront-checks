/**
 * The Claude Code skill shipped in this package's `skill/` folder, kept in sync with the copy a
 * project commits at `<repo root>/.claude/skills/storefront-scenario/`, so whoever clones the
 * project has the skill without an install step.
 *
 * `skill --install` replaces the project's copy with the package's; `skill --check` exits 0 when
 * they are the same, 1 when the copy differs or is missing, 2 outside a git repository.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const SKILL_NAME = "storefront-scenario";
export const SKILL_SOURCE = join(__dirname, "..", "skill");
const SKILL_USAGE = "usage: storefront-checks skill [--check | --install]";
const INSTALL_COMMAND = "npx storefront-checks skill --install";

/** The git top level of `cwd`, or null outside a repository. */
export function repoRoot(cwd: string): string | null {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

export function skillTarget(root: string): string {
  return join(root, ".claude", "skills", SKILL_NAME);
}

function files(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(dir, path));
    }
  };
  walk(dir);
  return found.sort();
}

/** Relative paths that are missing on either side or differ in content; empty when the folders match. */
export function skillDifferences(source: string, target: string): string[] {
  const a = files(source);
  const b = existsSync(target) && statSync(target).isDirectory() ? files(target) : [];
  const all = [...new Set([...a, ...b])].sort();
  return all.filter((f) => !a.includes(f) || !b.includes(f) || !readFileSync(join(source, f)).equals(readFileSync(join(target, f))));
}

function packageVersion(): string {
  return (JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string }).version;
}

export function skillCommand(args: string[], cwd = process.cwd(), source = SKILL_SOURCE): number {
  const mode = args.length === 0 ? "--check" : args.length === 1 ? args[0] : "";
  if (mode !== "--check" && mode !== "--install") {
    console.error(SKILL_USAGE);
    return 2;
  }
  if (!existsSync(join(source, "SKILL.md"))) {
    console.error(`storefront-checks skill: the package has no skill folder at ${source}; reinstall the package`);
    return 2;
  }
  const root = repoRoot(cwd);
  if (!root) {
    console.error(`storefront-checks skill: ${cwd} is not inside a git repository; the skill goes in the repository's .claude/skills/${SKILL_NAME}/`);
    return 2;
  }
  const target = skillTarget(root);
  const version = packageVersion();
  if (mode === "--install") {
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true });
    console.log(`storefront-checks skill: installed ${files(target).length} files from package ${version} in ${target}; commit that folder`);
    return 0;
  }
  if (!existsSync(target)) {
    console.log(`storefront-checks skill: missing in ${target}; run ${INSTALL_COMMAND}`);
    return 1;
  }
  const differing = skillDifferences(source, target);
  if (differing.length) {
    console.log(`storefront-checks skill: ${differing.length} file(s) differ from package ${version} in ${target}; run ${INSTALL_COMMAND}`);
    return 1;
  }
  console.log(`storefront-checks skill: same as package ${version} in ${target}`);
  return 0;
}
