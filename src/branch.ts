/**
 * `storefront-checks branch --show`: what the skill needs before it picks the branch a new check
 * starts from. Prints the current branch, the repository's default branch, whether the current
 * branch is a main-line branch, whether the project config is in this folder and on which remote
 * main-line branches, and any open pull request whose head is the current branch.
 * Read-only: no git writes and no fetch; the pull request lookup uses `gh` and tolerates it missing.
 * Exit 0, or 2 outside a git repository.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Gh } from "./ci";
import { CONFIG_FILE } from "./config";

const FIXED_MAIN_LINE = ["main", "master", "develop"];

export type BranchInfo = {
  current: string | null;
  defaultBranch: string | null;
  defaultSource: "gh" | "origin/HEAD" | null;
  mainLine: string[];
  currentIsMainLine: boolean;
  configHere: boolean;
  configOnRemote: string[];
  openPullRequests: { number: number; url: string; base: string }[] | null;
};

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

function defaultBranch(cwd: string, gh: Gh): { name: string; source: "gh" | "origin/HEAD" } | null {
  const viaGh = gh(["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]);
  if (viaGh.code === 0 && viaGh.stdout.trim()) return { name: viaGh.stdout.trim(), source: "gh" };
  const ref = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return ref ? { name: ref.replace(/^origin\//, ""), source: "origin/HEAD" } : null;
}

function openPullRequests(current: string, gh: Gh): BranchInfo["openPullRequests"] {
  const r = gh(["pr", "list", "--head", current, "--state", "open", "--json", "number,url,baseRefName"]);
  if (r.code !== 0) return null;
  try {
    return (JSON.parse(r.stdout) as { number: number; url: string; baseRefName: string }[]).map((p) => ({ number: p.number, url: p.url, base: p.baseRefName }));
  } catch {
    return null;
  }
}

/** Null outside a git repository. */
export function branchInfo(cwd: string, gh: Gh): BranchInfo | null {
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  if (prefix === null) return null;
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null;
  const found = defaultBranch(cwd, gh);
  const mainLine = [...new Set([...FIXED_MAIN_LINE, ...(found ? [found.name] : [])])];
  const configPath = `${prefix}${CONFIG_FILE}`;
  const configOnRemote = mainLine.filter((b) => !!git(cwd, ["ls-tree", "--full-tree", "--name-only", `refs/remotes/origin/${b}`, "--", configPath]));
  return {
    current,
    defaultBranch: found?.name ?? null,
    defaultSource: found?.source ?? null,
    mainLine,
    currentIsMainLine: current !== null && mainLine.includes(current),
    configHere: existsSync(join(cwd, CONFIG_FILE)),
    configOnRemote,
    openPullRequests: current ? openPullRequests(current, gh) : [],
  };
}

export function branchLines(info: BranchInfo): string[] {
  const prs = info.openPullRequests;
  return [
    `current: ${info.current ?? "none (detached HEAD)"}`,
    `default: ${info.defaultBranch ? `${info.defaultBranch} (from ${info.defaultSource})` : "unknown (gh could not tell and origin/HEAD is not set)"}`,
    `main-line branches: ${info.mainLine.join(", ")}`,
    `current is main-line: ${info.currentIsMainLine ? "yes" : "no"}`,
    `config here: ${info.configHere ? "yes" : "no"} (${CONFIG_FILE} in this folder)`,
    `config on remote main-line branches: ${info.configOnRemote.length ? info.configOnRemote.map((b) => `origin/${b}`).join(", ") : "none found (as of the last fetch)"}`,
    `open pull requests from current: ${prs === null ? "could not check (gh missing, not logged in or no GitHub remote)" : prs.length ? prs.map((p) => `#${p.number} into ${p.base} ${p.url}`).join("; ") : "none"}`,
  ];
}

export function branchCommand(args: string[], cwd: string, gh: Gh): number {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--show")) {
    console.error("usage: storefront-checks branch [--show]");
    return 2;
  }
  const info = branchInfo(cwd, gh);
  if (!info) {
    console.error("storefront-checks branch: not inside a git repository");
    return 2;
  }
  for (const line of branchLines(info)) console.log(`storefront-checks branch: ${line}`);
  return 0;
}
