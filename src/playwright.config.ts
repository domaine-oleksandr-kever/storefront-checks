// The package's own Playwright config. Every path is absolute and points into the project folder,
// because this file runs from inside node_modules.
import { join } from "node:path";
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import { authFile, project } from "./project";
import { SHOW_ENV, SKIP_ACCESSIBILITY_ENV } from "./run-args";

const show = process.env[SHOW_ENV] === "1";

const specs = join(__dirname, "specs");
const checked = { dependencies: ["setup"], use: { storageState: authFile } };
const projects: NonNullable<PlaywrightTestConfig["projects"]> = [
  // Under --show only the scenarios use the visible window; the password page stays off the screen.
  { name: "probe", testDir: specs, testMatch: /probe\.setup\.js$/, use: { headless: true } },
  // The unlock types the storefront password, so nothing that could record it is switched on here.
  { name: "setup", testDir: specs, testMatch: /unlock\.setup\.js$/, dependencies: ["probe"], use: { trace: "off", screenshot: "off", video: "off", headless: true } },
];

if (project.functional) {
  const testDir = defineBddConfig({
    features: join(project.features, "**/*.feature"),
    featuresRoot: project.features,
    steps: [join(__dirname, "steps/*.js"), join(__dirname, "fixtures.js")],
    outputDir: join(project.outputDir, "gen"),
  });
  projects.push({ name: "functional", testDir, ...checked });
}
// A --grep that names a page must not pull in that page's scan, so the CLI leaves the project out.
if (project.accessibility && process.env[SKIP_ACCESSIBILITY_ENV] !== "1") projects.push({ name: "accessibility", testDir: specs, testMatch: /a11y\.spec\.js$/, ...checked });

export default defineConfig({
  // One browser at a time on one store; nothing in the project config can change these.
  workers: 1,
  fullyParallel: false,
  // Only a test the store refused really runs again, after a backoff; fixtures.ts repeats any other failure without a page open.
  retries: 1,
  // The --show pauses around every action and assertion add up, so a shown scenario gets more time.
  timeout: show ? 300_000 : 90_000,
  outputDir: join(project.outputDir, "test-results"),
  reporter: [["list"], ["json", { outputFile: join(project.outputDir, "report.json") }]],
  // A click on a covered element would otherwise retry until the 90 s test timeout and hide which element covered it.
  // Traces record request headers, so they are off while a crawler signature is in use; service workers are blocked because routing cannot sign their requests.
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
    headless: !show,
    trace: project.crawlerSignature ? "off" : "retain-on-failure",
    ...(project.crawlerSignature ? { serviceWorkers: "block" as const } : {}),
    actionTimeout: 15_000,
  },
  projects,
});
