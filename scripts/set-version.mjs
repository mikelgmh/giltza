#!/usr/bin/env node
/**
 * Bump the version strings owned by semantic-release's exec plugin.
 *
 * Called as: bun scripts/set-version.mjs <version>
 * (wired via @semantic-release/exec `prepareCmd` in .releaserc.json)
 *
 * Files updated (kept in lockstep by this single script):
 *   - src/env.ts   -> export const APP_VERSION = "<version>"
 *   - config.yaml  -> version: "<version>" (Home Assistant add-on manifest)
 *
 * package.json is bumped by @semantic-release/npm (npmPublish: false),
 * CHANGELOG.md by @semantic-release/changelog, and all four files are
 * committed back by @semantic-release/git. Keep the file list in sync
 * with the `assets` array in .releaserc.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2];

if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?(\+[\w.]+)?$/.test(version)) {
  console.error(`set-version: expected a semver argument, got: ${JSON.stringify(version)}`);
  process.exit(1);
}

// --- src/env.ts ---
const envPath = join(root, "src", "env.ts");
const envSrc = readFileSync(envPath, "utf-8");
const envPattern = /export const APP_VERSION = "[^"]*";/;
if (!envPattern.test(envSrc)) {
  console.error("set-version: APP_VERSION line not found in src/env.ts, aborting");
  process.exit(1);
}
const envNext = envSrc.replace(envPattern, `export const APP_VERSION = "${version}";`);
writeFileSync(envPath, envNext);

// --- config.yaml ---
// Anchored to the top-level `version:` key so indented keys (e.g. under
// `arch:` or `options:`) are never touched.
const yamlPath = join(root, "config.yaml");
const yamlSrc = readFileSync(yamlPath, "utf-8");
const yamlPattern = /^version:[ \t]*"[^"]*"[ \t]*$/m;
if (!yamlPattern.test(yamlSrc)) {
  console.error('set-version: top-level version: key not found in config.yaml, aborting');
  process.exit(1);
}
const yamlNext = yamlSrc.replace(yamlPattern, `version: "${version}"`);
writeFileSync(yamlPath, yamlNext);

console.log(`set-version: bumped src/env.ts + config.yaml to ${version}`);
