import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileFor, localImageFiles, srcSetOf, trailImageFiles } from "./storedImage.ts";

const photo = { hero_url: "h.webp", medium_url: "m.webp", thumb_url: "t.webp", width: 1600 };

test("a trail image offers every stored size, narrowest first", () => {
  assert.equal(srcSetOf(trailImageFiles(photo)), "t.webp 640w, m.webp 1000w, h.webp 1600w");
});

test("a hero no wider than the medium size has no medium", () => {
  const small = { hero_url: "h.webp", medium_url: null, thumb_url: "t.webp", width: 900 };
  assert.equal(srcSetOf(trailImageFiles(small)), "t.webp 640w, h.webp 900w");
});

test("the plain src is the narrowest file wide enough", () => {
  const files = trailImageFiles(photo);
  assert.equal(fileFor(files, 700), "m.webp");
  assert.equal(fileFor(files, 3000), "h.webp");
});

test("every public photo the code uses has WebP copies on disk", () => {
  const root = join(import.meta.dirname, "..");
  const used = new Set<string>();
  for (const dir of ["app", "components", "lib"]) {
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const path = join(d, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts"))
          for (const m of readFileSync(path, "utf8").matchAll(/["'](\/images\/[^"'/]+\.(?:jpe?g|png|webp))["']/g)) used.add(m[1]);
      }
    };
    walk(join(root, dir));
  }
  assert.ok(used.size > 0);
  for (const src of used) {
    const files = localImageFiles(src);
    assert.ok(files.length >= 2, `${src} has no copies: run scripts/image_renditions.py`);
    for (const f of files) assert.ok(existsSync(join(root, "public", f.url)), `${f.url} is missing`);
  }
});

test("nothing renders through next/image (Vercel's optimizer is not used)", () => {
  const root = join(import.meta.dirname, "..");
  const offenders: string[] = [];
  for (const dir of ["app", "components", "lib"]) {
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const path = join(d, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !name.includes(".test.")) {
          // Code only: comments may name the optimizer.
          const text = readFileSync(path, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/^\s*\/\/.*$/gm, "")
            .replace(/\s\/\/.*$/gm, "");
          if (/from\s+["']next\/(?:legacy\/)?image["']|["'`][^"'`\n]*\/_next\/image/.test(text)) offenders.push(path.slice(root.length + 1));
        }
      }
    };
    walk(join(root, dir));
  }
  assert.deepEqual(offenders, []);
  assert.match(readFileSync(join(root, "next.config.ts"), "utf8"), /unoptimized:\s*true/);
});
