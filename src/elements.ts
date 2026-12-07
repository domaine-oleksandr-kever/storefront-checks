/** Resolves element names from the project's element map into Playwright locators. */
import type { Locator, Page } from "@playwright/test";
import { elementMap } from "./project";
import type { Memory } from "./fixtures";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fill(pattern: string, memory: Memory, clean: (v: string) => string): string {
  return pattern.replace(/\{(\w+)\}/g, (_, k: string) => {
    if (!(k in memory)) throw new Error(`Element map needs "{${k}}" but no earlier step remembered it`);
    return clean(String(memory[k]));
  });
}

/** Every visible match of a named element. `name` and `hasText` are case-insensitive regexes. */
export function resolveAll(page: Page, key: string, memory: Memory = {}): Locator {
  const spec = elementMap.elements[key];
  if (!spec) throw new Error(`No element named "${key}" in the element map`);
  const root = spec.inside ? resolve(page, spec.inside, memory) : spec.within ? page.locator(spec.within) : page;
  const loc = spec.css
    ? root.locator(fill(spec.css, memory, (v) => v.replace(/['"\\]/g, "")))
    : root.getByRole(spec.role as Parameters<Page["getByRole"]>[0], {
        ...(spec.name ? { name: new RegExp(fill(spec.name, memory, escape), "i") } : {}),
        ...(spec.level ? { level: spec.level } : {}),
        ...(spec.checked !== undefined ? { checked: spec.checked } : {}),
      });
  return (spec.hasText ? loc.filter({ hasText: new RegExp(fill(spec.hasText, memory, escape), "i") }) : loc).filter({ visible: true });
}

/** The first visible match of a named element. */
export function resolve(page: Page, key: string, memory: Memory = {}): Locator {
  return resolveAll(page, key, memory).first();
}

export function pagePath(name: string): string {
  const path = elementMap.pages[name];
  if (!path) throw new Error(`No page named "${name}" in the element map`);
  return path;
}

export function optionLabel(name: string): string {
  return elementMap.options?.[name] ?? name;
}
