#!/usr/bin/env node
// The macOS 26 app icon catalogs, checked in beside their Icon Composer source
// (see mac-icon-composer.cjs): `build/<name>.icon` -> `build/<name>.car` plus
// `build/<name>.car.source-sha256`, the hash of the `.icon` it came from.
//
//   npm run build:mac-icons   compiles every build/*.icon (macOS, Xcode 26+)
//   npm run check:mac-icons   fails when a catalog is missing or stale (any OS; CI)
//
// Compile on a Mac with Xcode 26 or newer, then commit the `.car` and
// `.car.source-sha256` files. A failed actool run is tried again (its asset
// catalog agent can crash); an Xcode 26 catalog also opens on macOS 26.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const icons = require("./mac-icon-composer.cjs");

const buildDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "build");
const check = process.argv.includes("--check");

const sources = fs.readdirSync(buildDir)
  .filter((name) => /\.icon$/i.test(name) && fs.existsSync(path.join(buildDir, name, "icon.json")))
  .sort()
  .map((name) => path.join(buildDir, name));
if (sources.length === 0) {
  console.error(`[mac-icons] No .icon package in ${buildDir}.`);
  process.exit(1);
}

if (check) {
  const problems = sources.map((source) => icons.catalogProblem(source)).filter(Boolean);
  // A catalog left behind by a deleted `.icon` would ship nowhere; say so too.
  const known = new Set(sources.map((source) => path.basename(icons.catalogPathsFor(source).catalog)));
  for (const name of fs.readdirSync(buildDir)) {
    if (/\.car$/i.test(name) && !known.has(name)) problems.push(`${name} has no .icon package`);
  }
  if (problems.length > 0) {
    console.error(`[mac-icons] ${problems.join("\n[mac-icons] ")}\n[mac-icons] Run \`npm run build:mac-icons\` in apps/desktop on a Mac with Xcode 26 or newer and commit the results.`);
    process.exit(1);
  }
  console.log(`[mac-icons] ${sources.length} catalogs match their .icon packages.`);
  process.exit(0);
}

if (process.platform !== "darwin") {
  console.error("[mac-icons] actool runs only on macOS.");
  process.exit(1);
}
const tool = icons.findActoolEnv(process.env);
if (!tool) {
  console.error("[mac-icons] No Xcode 26 or newer was found (actool).");
  process.exit(1);
}
const actool = icons.xcodeActoolPath(tool.env);
console.log(`[mac-icons] actool ${tool.version} (${tool.developerDir || "the selected Xcode"}, ${actool || "path unknown"})`);
const developerDir = tool.developerDir || (actool ? actool.replace(/\/usr\/bin\/actool$/, "") : null);
for (const source of sources) {
  const { catalog, sourceHash } = icons.catalogPathsFor(source);
  const bytes = icons.compileAssetCatalog(source, tool.env, { developerDir });
  fs.writeFileSync(catalog, bytes);
  fs.writeFileSync(sourceHash, `${icons.iconSourceHash(source)}\n`);
  console.log(`[mac-icons] ${path.basename(source)} -> ${path.basename(catalog)} (${bytes.length} bytes)`);
}
