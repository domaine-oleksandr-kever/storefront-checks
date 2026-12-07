import { join } from "node:path";
import { loadConfig, loadElementMap } from "./config";

/** The project under test, loaded once per Playwright process. */
export const project = loadConfig();
export const elementMap = loadElementMap(project);
export const authFile = join(project.outputDir, "auth.json");
