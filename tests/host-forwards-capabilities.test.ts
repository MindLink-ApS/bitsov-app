import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The page learns what the box can do only from the host, and the host passes on
 * only the names in KNOWN_CAPABILITIES (src-tauri/src/control.rs). A name the page
 * asks for that is not there reads as "this box cannot": the feature stays off in
 * the real app while every test with sample data passes.
 */
const host = readFileSync("src-tauri/src/control.rs", "utf8");
const list = /pub const KNOWN_CAPABILITIES: &\[&str\] = &\[([^\]]*)\]/.exec(host)?.[1] ?? "";
const forwarded = new Set([...list.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]));

const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return files(path);
  // The sample source plays the box: what it lists is not something the page asks for.
  return /\.tsx?$/.test(name) && !/^sample/i.test(name) ? [path] : [];
});
/** Quoted names in code; comments name capabilities of the box that only the host uses. */
const asked = new Map<string, string>();
for (const path of files("src")) {
  const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const m of code.matchAll(/["'`]([a-z][a-z0-9_]*_v\d+)["'`]/g)) if (!asked.has(m[1])) asked.set(m[1], path);
}

describe("capabilities the page asks for", () => {
  it("finds both lists", () => {
    expect(forwarded.size).toBeGreaterThan(15);
    expect(asked.size).toBeGreaterThan(15);
  });
  it("are all passed on by the host", () => {
    expect([...asked].filter(([name]) => !forwarded.has(name)).map(([name, path]) => `${name} (${path})`)).toEqual([]);
  });
});
