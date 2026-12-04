import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultOutputDir = path.resolve(scriptDir, "../dist/web-client");
// Written by vite.startupReport.ts during the build.
const startupReportPath = path.resolve(scriptDir, "../dist/web-client-startup.json");
const hardLimitKilobytes = 1000;
// CI sets a lower limit than the deploy's, so pull requests that each pass are
// unlikely to add up to a blocked deploy. It can only lower the limit.
const maxRawKilobytes = readLimitKilobytes(process.env.ADE_WEBCLIENT_STARTUP_LIMIT_KB);
const forbiddenChunkName = /monaco|graph|terminal|markdown|xterm|katex|pdf/i;

function readLimitKilobytes(value) {
  if (!value?.trim()) return hardLimitKilobytes;
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`ADE_WEBCLIENT_STARTUP_LIMIT_KB must be a number of kilobytes: ${value}`);
  }
  return Math.min(limit, hardLimitKilobytes);
}

/** What to load later: the largest startup modules and the imports that bring each one in. */
function describeLargestModules() {
  if (!fs.existsSync(startupReportPath)) return "";
  const lines = JSON.parse(fs.readFileSync(startupReportPath, "utf8")).map(({ module, bytes, importedBy }) => (
    `  ${(bytes / 1024).toFixed(1).padStart(6)} KB  ${module}`
    + (importedBy.length > 0 ? `\n             imported by ${importedBy.join(" <- ")}` : "")
  ));
  return "\nEverything here downloads before the sign-in page shows. Load what it doesn't need with import(),"
    + ` or move the part it does need to a small module.\nLargest modules at startup:\n${lines.join("\n")}`;
}

function readAttribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function localOutputPath(reference, outputDir) {
  const url = new URL(reference, "https://webclient.invalid/");
  if (url.origin !== "https://webclient.invalid") return null;

  const outputPath = path.resolve(outputDir, `.${decodeURIComponent(url.pathname)}`);
  const relativePath = path.relative(outputDir, outputPath);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error(`Webclient entry reference escapes the output directory: ${reference}`);
  }
  return outputPath;
}

/**
 * Walks the first-load graph of a built web client: the generated index.html
 * plus every local script, modulepreload, and stylesheet it references.
 * Throws on forbidden heavy chunks, external entry scripts, and any local
 * reference that resolves outside the output directory.
 */
function readWebclientEntryGraph(outputDir = defaultOutputDir) {
  const indexPath = path.join(outputDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Webclient entry check could not find ${indexPath}`);
  }

  const html = fs.readFileSync(indexPath, "utf8");
  const checkedReferences = [];
  const javaScriptPaths = new Set();
  const stylesheetPaths = new Set();

  for (const match of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tagName = match[1].toLowerCase();
    const tag = match[0];
    const relation = readAttribute(tag, "rel")?.toLowerCase().split(/\s+/) ?? [];
    const isCheckedLink = tagName === "link"
      && (relation.includes("modulepreload") || relation.includes("stylesheet"));
    if (tagName !== "script" && !isCheckedLink) continue;

    const reference = readAttribute(tag, tagName === "script" ? "src" : "href");
    if (!reference) continue;
    checkedReferences.push(reference);

    const chunkName = path.basename(new URL(reference, "https://webclient.invalid/").pathname);
    if (forbiddenChunkName.test(chunkName)) {
      throw new Error(`Webclient entry references forbidden heavy chunk: ${reference}`);
    }

    const isJavaScript = tagName === "script" || relation.includes("modulepreload");
    const outputPath = isJavaScript || relation.includes("stylesheet")
      ? localOutputPath(reference, outputDir)
      : null;
    if (tagName === "script" && !outputPath) {
      throw new Error(`Webclient entry references external JavaScript: ${reference}`);
    }
    if (outputPath) (isJavaScript ? javaScriptPaths : stylesheetPaths).add(outputPath);
  }

  return {
    html,
    checkedReferences,
    javaScriptPaths: [...javaScriptPaths],
    stylesheetPaths: [...stylesheetPaths],
  };
}

function checkWebclientEntry(outputDir = defaultOutputDir) {
  const { html, checkedReferences, javaScriptPaths } = readWebclientEntryGraph(outputDir);

  if (javaScriptPaths.length === 0) {
    throw new Error("Webclient entry check found no local JavaScript references");
  }

  let totalRawBytes = Buffer.byteLength(html);
  for (const javaScriptPath of javaScriptPaths) {
    if (!fs.existsSync(javaScriptPath)) {
      throw new Error(`Webclient entry references missing JavaScript: ${javaScriptPath}`);
    }
    totalRawBytes += fs.statSync(javaScriptPath).size;
  }

  const totalRawKilobytes = totalRawBytes / 1024;
  console.log(
    `Webclient entry graph: ${totalRawKilobytes.toFixed(1)} KB raw `
    + `(index.html + ${javaScriptPaths.length} JS file${javaScriptPaths.length === 1 ? "" : "s"})`,
  );

  if (totalRawKilobytes > maxRawKilobytes) {
    throw new Error(
      `Webclient entry graph exceeds ${maxRawKilobytes} KB raw: ${totalRawKilobytes.toFixed(1)} KB`
      + describeLargestModules(),
    );
  }

  if (checkedReferences.length === 0) {
    throw new Error("Webclient entry check found no script, modulepreload, or stylesheet references");
  }
}

checkWebclientEntry();
