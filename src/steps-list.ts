/**
 * Lists every step phrase from the compiled step files next to this module, so the list cannot
 * drift from the code. Needs no project config. Parameter names come from each step handler, and
 * each group ends with the element map names its steps look up.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STEP = /\b(Given|When|Then)\(\s*"((?:[^"\\]|\\.)*)",\s*async\s*\(\{[^}]*\}\s*(?:,\s*([^)]*))?\)/g;
const ELEMENT = /resolve(?:All)?\)?\(page,\s*"([^"]+)"/g;

function phrase(text: string, params: string[]): string {
  let i = 0;
  return text.replace(/\{(string|int|float)\}/g, (_, type: string) => {
    const name = params[i++] ?? type;
    return type === "string" ? `"<${name}>"` : `<${name}>`;
  });
}

export function listSteps(dir = join(__dirname, "steps")): string {
  const out: string[] = [];
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .sort();
  for (const file of files) {
    const source = readFileSync(join(dir, file), "utf8");
    const steps = [...source.matchAll(STEP)].map(([, keyword, text, params]) => {
      const names = (params ?? "").split(",").map((p) => p.trim().split(/[\s:=]/)[0]).filter(Boolean);
      return `${keyword} ${phrase(JSON.parse(`"${text}"`) as string, names)}`;
    });
    const declared = source.match(/\b(?:Given|When|Then)\(\s*"/g)?.length ?? 0;
    if (declared !== steps.length) throw new Error(`${file}: read ${steps.length} of ${declared} step definitions; the step list parser needs updating`);
    if (steps.length === 0) continue;
    // Helpers the steps import (the variant reader, say) look up elements too.
    const helpers = [...source.matchAll(/require\("\.\.\/(\w[\w-]*)"\)/g)].map((m) => readFileSync(join(dir, "..", `${m[1]}.js`), "utf8"));
    const elements = [...new Set([source, ...helpers].flatMap((s) => [...s.matchAll(ELEMENT)].map((m) => m[1])))];
    out.push(`# ${file.replace(/\.js$/, "")}`, ...steps);
    if (elements.length) out.push(`  element names these steps look up: ${elements.map((e) => `"${e}"`).join(", ")}`);
    if (/\boptionLabel\)?\(/.test(source)) out.push('  the element map\'s "options" turn the word in the step into the label the theme shows');
    out.push("");
  }
  out.push(
    'Write "<...>" values in double quotes and <...> values as whole numbers.',
    'Text in round brackets is optional: "item(s)" matches "item" and "items".',
    '"<pageName>" is a page name and "<element>" an element name from the project\'s element map.',
    "Given, When, Then and And are interchangeable in a scenario; the phrase after them must match exactly.",
  );
  return out.join("\n");
}
