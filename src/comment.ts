/**
 * `storefront-checks comment --pr <n> [--file f]...`: posts the target's `summary.md` on a pull
 * request, or several summaries combined under one heading each, or updates the comment that
 * carries the same hidden marker, through the GitHub REST API. A `--file` that does not exist is
 * named in the comment as "no result" instead of stopping it, and the command then exits 2. Reads
 * `GH_TOKEN` (or `GITHUB_TOKEN`), `GITHUB_REPOSITORY` (`owner/repo`) and, if set, `GITHUB_API_URL`.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ProjectConfig } from "./config";
import { marker } from "./summary";

type IssueComment = { id: number; body?: string };

/**
 * One body from several summaries: one marker, then each summary under a heading named after the
 * folder that holds it (the run's `--out`), its own marker removed and its title one level down.
 */
export function combine(mark: string, parts: { label: string; body: string | null }[]): string {
  const strip = (body: string) => body.replace(/<!-- storefront-checks:summary[^>]*-->\n?/g, "").replace(/^### /m, "#### ");
  const missing = parts.filter((p) => p.body === null).map((p) => `\`${p.label}\``);
  const top = missing.length ? [`> **No result from ${missing.join(", ")}.** The summary file was not found: that run was cancelled, failed before writing it, or its artifact was not downloaded. Treat it as not checked.`, ""] : [];
  return [mark, ...top, ...parts.flatMap(({ label, body }) => [`### ${label}`, "", body === null ? "**No result:** the summary file was not found." : strip(body).trim(), ""])].join("\n");
}

export async function comment(config: ProjectConfig, pr: number, files: string[] = []): Promise<number> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    console.error("storefront-checks comment: set GH_TOKEN and GITHUB_REPOSITORY (owner/repo)");
    return 2;
  }
  const paths = files.length ? files.map((f) => resolve(f)) : [join(config.outputDir, "summary.md")];
  const absent = paths.filter((f) => !existsSync(f));
  for (const f of absent) console.error(`storefront-checks comment: no summary at ${f}; the comment says so`);
  const mark = marker(config.target);
  const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : null);
  const body = files.length
    ? combine(mark, paths.map((f) => ({ label: basename(dirname(f)), body: read(f) })))
    : (read(paths[0]) ?? `${mark}\n### Storefront checks${config.target ? ` (${config.target})` : ""}: no result\n\n> **No result.** The run wrote no summary: it was cancelled or failed before writing one. Treat it as not checked.\n`);
  const api = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`GitHub API ${method} ${path} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as T;
  };

  let existing: IssueComment | undefined;
  for (let page = 1; !existing; page++) {
    const list = await call<IssueComment[]>("GET", `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    existing = list.find((c) => c.body?.includes(mark));
    if (list.length < 100) break;
  }
  if (existing) {
    await call("PATCH", `/repos/${repo}/issues/comments/${existing.id}`, { body });
    console.log(`storefront-checks: updated comment ${existing.id} on #${pr}`);
  } else {
    const made = await call<IssueComment>("POST", `/repos/${repo}/issues/${pr}/comments`, { body });
    console.log(`storefront-checks: created comment ${made.id} on #${pr}`);
  }
  return absent.length ? 2 : 0;
}
