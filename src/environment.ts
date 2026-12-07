/** Where a run happens: "ci" when `CI` is truthy or `GITHUB_ACTIONS` is `true`, else "local". */
export type RunEnvironment = "ci" | "local";

/** `CI` counts unless it is unset, empty, `false` or `0` (any case). */
export function runEnvironment(env: NodeJS.ProcessEnv = process.env): RunEnvironment {
  const ci = env.CI?.trim().toLowerCase();
  if (ci && ci !== "false" && ci !== "0") return "ci";
  return env.GITHUB_ACTIONS?.trim().toLowerCase() === "true" ? "ci" : "local";
}
