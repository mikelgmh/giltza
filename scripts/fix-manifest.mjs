// The @wyattjoh/astro-bun-adapter writes static-manifest.json keys with the
// OS path separator. On Windows that means backslashes ("/_astro\foo.js")
// while the server looks up url.pathname with forward slashes, so every
// hashed asset 404s. Normalize keys to forward slashes (no-op on Linux).
import { readFileSync, writeFileSync, existsSync } from "fs";

const paths = [
  "dist/server/.astro-bun-adapter/static-manifest.json",
  "dist/.astro-bun-adapter/static-manifest.json",
];

for (const p of paths) {
  if (!existsSync(p)) continue;
  const raw = JSON.parse(readFileSync(p, "utf-8"));
  const fixed = {};
  for (const [k, v] of Object.entries(raw)) fixed[k.replace(/\\/g, "/")] = v;
  writeFileSync(p, JSON.stringify(fixed));
  console.log(`manifest normalizado: ${p}`);
}
