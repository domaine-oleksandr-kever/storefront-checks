/** Whether this machine can show a visible browser for `run --show`. */
import type { Browser } from "@playwright/test";

/** Null when a headed Chromium starts here, else a short reason; opens no page. */
export async function headedProblem(launch?: () => Promise<Browser>, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return "no DISPLAY or WAYLAND_DISPLAY is set";
  try {
    const start = launch ?? (async () => (await import("@playwright/test")).chromium.launch({ headless: false, timeout: 15_000 }));
    await (await start()).close();
    return null;
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)).replace(/\x1b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 160);
  }
}
