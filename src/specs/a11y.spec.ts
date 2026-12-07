// One axe scan per configured page. In "fail" mode only violations whose impact is in `failOn` fail it; in "report" mode it never fails on violations.
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import { test, expect } from "../fixtures";
import { pagePath } from "../elements";
import { project } from "../project";
import { goto, dismissOverlays, hiddenSelectors } from "../store";
import { axeFile } from "../summary";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const { pages, failOn, mode } = project.accessibility ?? { pages: [], failOn: [], mode: "fail" };

for (const name of pages) {
  test(`accessibility: ${name}`, async ({ page }) => {
    await goto(page, pagePath(name));
    await dismissOverlays(page);
    let axe = new AxeBuilder({ page }).withTags(TAGS);
    for (const selector of hiddenSelectors()) axe = axe.exclude(selector);
    const { violations } = await axe.analyze();
    writeFileSync(axeFile(project.outputDir, name), JSON.stringify(violations, null, 2));
    if (mode === "report") return;
    const blocking = violations.filter((v) => failOn.includes(v.impact ?? "")).map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`);
    expect(blocking, `axe violations with impact ${failOn.join("/")}: ${blocking.join(", ")}`).toEqual([]);
  });
}
