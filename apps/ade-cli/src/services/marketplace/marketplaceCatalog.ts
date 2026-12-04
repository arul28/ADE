import { createHash } from "node:crypto";
import { parseYaml } from "../../../../desktop/src/main/services/shared/lazyPackages";
import { harnessBodyLabel, harnessPresetIsValid, importHarnessPreset } from "../../../../desktop/src/shared/harnessPresets";
import { parseAdeThemeFile } from "../../../../desktop/src/shared/theme/validate";
import { WORK_PATH_FILE, type WorkPathDefinition } from "../../../../desktop/src/shared/workPaths";
import { parseWorkPathDefinition } from "../../../../desktop/src/shared/workPathEngine";

export const MARKETPLACE_MAX_ITEMS = 100;
export const MARKETPLACE_MAX_FILE_BYTES = 512 * 1024;
const MAX_ITEM_BYTES = 4 * 1024 * 1024;
const MAX_ITEM_FILES = 100;
const MAX_DISCOVERY_DEPTH = 6;
const ITEM_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:\.[a-z0-9]+)?$/i;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const BLOCKED_DIRS = new Set([".git", ".claude-plugin", ".mcp", "hooks"]);

export type MarketplaceTreeEntry = { path: string; oid: string; mode: string; size: number | null };
export type MarketplaceCatalogItem = { id: string; type: string; path: string; title?: string; description?: string };
export type MarketplaceCatalog = {
  name: string;
  description: string;
  format: "marketplace" | "library" | "discovered";
  items: MarketplaceCatalogItem[];
};
export type MarketplaceItemPreview = {
  item: MarketplaceCatalogItem;
  name: string;
  description: string;
  license: string | null;
  licensePath: string | null;
  compatibility: string | null;
  digest: string;
  files: { path: string; bytes: number; executableInSource: boolean }[];
  content: string;
  /**
   * A `path` item's definition, parsed by the Path runtime's own parser. The
   * review reads each script's text through the `file` action, so file
   * bodies never ride in the preview.
   */
  path?: MarketplacePathPreview;
};
export type MarketplacePathPreview = { definition: WorkPathDefinition };

/** Item types installed as a folder, and the primary file inside the folder. Every other type is one file. */
const FOLDER_ITEM_FILES: Record<string, string> = { skill: "SKILL.md", path: WORK_PATH_FILE };

export function marketplaceFolderItemFile(type: string): string | null {
  return Object.hasOwn(FOLDER_ITEM_FILES, type) ? FOLDER_ITEM_FILES[type] : null;
}

type ReadBlob = (entry: MarketplaceTreeEntry) => Promise<Buffer>;

export function marketplacePath(value: unknown): string {
  if (typeof value !== "string" || value.length > 512 || value.split("/").some((part) =>
    !part || part.length > 120 || part === "." || part === ".." || part.toLowerCase() === ".git" ||
    WINDOWS_RESERVED.test(part) || /[<>:"\\|?*\x00-\x1f\x7f]/.test(part) || /[. ]$/.test(part))) {
    throw new Error("Marketplace path must be a portable repository-relative path.");
  }
  return value;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown, length: number): string {
  return typeof value === "string" && value.length <= length ? value.trim() : "";
}

function id(value: unknown): string {
  const name = text(value, 64);
  if (!ITEM_ID.test(name)) throw new Error("Marketplace IDs must use lowercase letters, digits, and single hyphens.");
  return name;
}

export function marketplaceItemSupported(type: string): boolean {
  return type === "skill" || type === "path" || type === "prompt" || type === "theme" || type === "custom-provider";
}

function decode(bytes: Buffer): string {
  try {
    const result = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (result.includes("\0")) throw new Error();
    return result;
  } catch {
    throw new Error("This marketplace file must contain UTF-8 text.");
  }
}

function verifyFile(entry: MarketplaceTreeEntry): number {
  marketplacePath(entry.path);
  if (entry.mode !== "100644" && entry.mode !== "100755") {
    throw new Error(`Marketplace file ${entry.path} is a link or submodule.`);
  }
  if (entry.size === null || entry.size > MARKETPLACE_MAX_FILE_BYTES) {
    throw new Error(`Marketplace file ${entry.path} exceeds the file size limit.`);
  }
  return entry.size;
}

async function readFile(entry: MarketplaceTreeEntry, readBlob: ReadBlob): Promise<Buffer> {
  const size = verifyFile(entry);
  const bytes = await readBlob(entry);
  if (bytes.length !== size) throw new Error("Marketplace file size changed while reading the snapshot.");
  return bytes;
}

export async function readMarketplaceCatalog(
  tree: MarketplaceTreeEntry[], folder: string, readBlob: ReadBlob,
): Promise<MarketplaceCatalog> {
  const prefix = folder ? `${marketplacePath(folder)}/` : "";
  const manifest = tree.find((entry) => entry.path === `${prefix}marketplace.json`)
    ?? tree.find((entry) => entry.path === `${prefix}library.json`);
  if (!manifest) {
    const selectedSkill = tree.find((entry) => entry.path === `${prefix}SKILL.md`);
    const items = tree.flatMap(({ path }) => {
      if (!path.startsWith(prefix) || !path.endsWith("/SKILL.md")) return [];
      const itemPath = path.slice(prefix.length, -"/SKILL.md".length);
      const parts = itemPath.split("/");
      const itemId = parts.at(-1) ?? "";
      if (parts.length > MAX_DISCOVERY_DEPTH || !ITEM_ID.test(itemId) || itemId.length > 64 ||
        parts.some((part) => BLOCKED_DIRS.has(part.toLowerCase()))) return [];
      return [{ id: itemId, type: "skill", path: marketplacePath(`${prefix}${itemPath}`) }];
    });
    if (selectedSkill) {
      const metadata = parseSkillMetadata(decode(await readFile(selectedSkill, readBlob)), folder.split("/").at(-1));
      items.unshift({ id: metadata.name, type: "skill", path: folder });
    }
    if (!items.length) throw new Error("No marketplace manifest or Agent Skills were found in this folder.");
    if (items.length > MARKETPLACE_MAX_ITEMS) throw new Error("Too many skills. Choose a smaller source folder.");
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) throw new Error("Multiple skill folders share a name. Choose a smaller source folder.");
      seen.add(item.id);
    }
    return { name: "Discovered skills", description: "", format: "discovered", items };
  }

  let data: Record<string, unknown> | null;
  try {
    data = record(JSON.parse(decode(await readFile(manifest, readBlob))));
  } catch {
    throw new Error("The marketplace manifest could not be read as a bounded JSON file.");
  }
  if (data?.schemaVersion !== 1) throw new Error("Unsupported marketplace manifest version.");
  id(data.id);
  const name = text(data.name, 120);
  const description = text(data.description, 2048);
  const format = manifest.path.endsWith("/library.json") || manifest.path === "library.json" ? "library" : "marketplace";
  const rawItems = format === "library" ? data.skills : data.items;
  if (!name || !description || !Array.isArray(rawItems) || !rawItems.length || rawItems.length > MARKETPLACE_MAX_ITEMS) {
    throw new Error("The marketplace manifest needs a name, description, and a bounded item list.");
  }
  const seen = new Set<string>();
  const seenPaths = new Set<string>();
  const items = rawItems.map((rawItem: unknown) => {
    const item = record(rawItem);
    const path = marketplacePath(item?.path);
    const itemId = id(format === "library" ? path.split("/").at(-1) : item?.id);
    const type = format === "library" ? "skill" : id(item?.type);
    const pathKey = path.toLowerCase();
    if (seen.has(itemId) || seenPaths.has(pathKey)) throw new Error("The marketplace contains duplicate item IDs or paths.");
    seen.add(itemId);
    seenPaths.add(pathKey);
    const title = text(item?.title ?? item?.name, 120);
    const summary = text(item?.description, 1024);
    return { id: itemId, type, path: marketplacePath(`${prefix}${path}`), ...(title && { title }), ...(summary && { description: summary }) };
  });
  return { name, description, format, items };
}

function parseSkillMetadata(content: string, folderName: string | undefined) {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
  let meta: Record<string, unknown> | null = null;
  try {
    if (frontMatter) meta = record(parseYaml(frontMatter, { maxAliasCount: 0, uniqueKeys: true }));
  } catch {
    throw new Error("The skill has invalid YAML front matter.");
  }
  const name = id(meta?.name);
  const description = text(meta?.description, 1024);
  if ((folderName && name !== folderName) || !description) {
    throw new Error("The skill needs a name matching its folder and a nonempty description.");
  }
  if (meta && Object.hasOwn(meta, "allowed-tools")) {
    throw new Error("Marketplace skills cannot declare preapproved tools.");
  }
  return { name, description, license: text(meta?.license, 256) || null, compatibility: text(meta?.compatibility, 500) || null };
}

/** Read only small primary documents already present in this snapshot. Optional card copy never blocks file review. */
export async function describeCatalog(catalog: MarketplaceCatalog, tree: MarketplaceTreeEntry[], readBlob: ReadBlob): Promise<void> {
  const byPath = new Map(tree.map((entry) => [entry.path, entry]));
  let remainingBytes = 2 * 1024 * 1024;
  for (const item of catalog.items) {
    if (item.description && item.title) continue;
    const folderFile = marketplaceFolderItemFile(item.type);
    const primary = folderFile ? [item.path, folderFile].filter(Boolean).join("/") : item.path;
    const entry = byPath.get(primary);
    if (!entry || !marketplaceItemSupported(item.type) || entry.mode !== "100644" || entry.size == null || entry.size > Math.min(remainingBytes, 64 * 1024)) continue;
    remainingBytes -= entry.size;
    try {
      const content = decode(await readFile(entry, readBlob));
      if (item.type === "skill") {
        const skill = parseSkillMetadata(content, item.path.split("/").at(-1));
        item.description = skill.description;
      } else if (item.type === "path") {
        const definition = parsePathFile(content);
        item.title ||= definition.name.slice(0, 120);
        item.description ||= definition.description.slice(0, 1024);
      } else if (item.type === "theme") {
        const parsed = parseAdeThemeFile(content);
        if (parsed.ok) {
          item.title = parsed.theme.name;
          item.description ||= parsed.theme.description || `A ${parsed.theme.baseMode} appearance${parsed.theme.author ? ` by ${parsed.theme.author}` : ""}.`;
        }
      } else if (item.type === "custom-provider") {
        const { preset } = importHarnessPreset(content);
        item.title = preset.name;
        item.description ||= `Run ${preset.model} with ${harnessBodyLabel(preset.harness)}.`;
      } else {
        const lines = content.trim().split(/\r?\n/);
        if (lines[0]?.startsWith("# ")) item.title ||= lines.shift()!.slice(2).trim().slice(0, 120);
        item.description ||= lines.find((line) => line.trim() && !line.startsWith("#"))?.trim().slice(0, 350);
      }
    } catch { /* The full review reports malformed or unsupported files. */ }
  }
}

export async function inspectMarketplaceItem(
  item: MarketplaceCatalogItem, tree: MarketplaceTreeEntry[], readBlob: ReadBlob,
): Promise<{ preview: MarketplaceItemPreview; contents: Map<string, Buffer> }> {
  if (!marketplaceItemSupported(item.type)) throw new Error(`The ${item.type} item type is not supported yet.`);
  const skill = item.type === "skill";
  const folderFile = marketplaceFolderItemFile(item.type);
  const path = folderFile && item.path === "" ? "" : marketplacePath(item.path);
  const prefix = folderFile ? (path ? `${path}/` : "") : path.slice(0, path.lastIndexOf("/") + 1);
  const primary = folderFile ? `${prefix}${folderFile}` : path;
  const entries = tree.filter((entry) => folderFile ? entry.path.startsWith(prefix) : entry.path === primary);
  if (!entries.some((entry) => entry.path === primary)) throw new Error(`Marketplace item is missing ${primary}.`);
  if (entries.length > MAX_ITEM_FILES) throw new Error("The marketplace item has too many files.");
  const keys = new Map<string, { spelling: string; file: boolean }>();
  let totalBytes = 0;
  const files = entries.map((entry) => {
    const relative = entry.path.slice(prefix.length);
    const parts = relative.toLowerCase().split("/");
    if (parts.some((part) => BLOCKED_DIRS.has(part)) || parts.at(-1) === ".mcp.json") {
      throw new Error(`Marketplace item contains plugin configuration or hooks at ${entry.path}.`);
    }
    const segments = relative.split("/");
    for (let depth = 1; depth <= segments.length; depth += 1) {
      const spelling = segments.slice(0, depth).join("/");
      const key = spelling.normalize("NFC").toLowerCase();
      const file = depth === segments.length;
      const existing = keys.get(key);
      if (existing && (existing.spelling !== spelling || existing.file || file)) {
        throw new Error("The marketplace item contains paths that collide on some systems.");
      }
      keys.set(key, { spelling, file });
    }
    const bytes = verifyFile(entry);
    totalBytes += bytes;
    return { path: relative, bytes, executableInSource: entry.mode === "100755" };
  });
  if (totalBytes > MAX_ITEM_BYTES) throw new Error("The marketplace item exceeds the combined size limit.");
  const contents = new Map<string, Buffer>();
  const digest = createHash("sha256");
  for (const entry of entries) {
    const relative = entry.path.slice(prefix.length);
    const bytes = await readFile(entry, readBlob);
    contents.set(relative, bytes);
    digest.update(JSON.stringify([relative, bytes.length]));
    digest.update(bytes);
  }
  const content = decode(contents.get(primary.slice(prefix.length))!);
  let name = item.id;
  let description = "";
  let license: string | null = null;
  let compatibility: string | null = null;
  let pathPreview: MarketplacePathPreview | undefined;
  if (skill) {
    ({ name, description, license, compatibility } = parseSkillMetadata(content, path.split("/").at(-1)));
  } else if (item.type === "path") {
    pathPreview = { definition: inspectPathDefinition(item, content, contents) };
    ({ name, description } = pathPreview.definition);
  } else if (item.type === "custom-provider") {
    const { preset } = importHarnessPreset(content);
    if (!harnessPresetIsValid(preset)) throw new Error("Invalid custom provider settings.");
    name = preset.name;
    description = [harnessBodyLabel(preset.harness), preset.model, preset.reasoningEffort].filter(Boolean).join(" · ");
    compatibility = "Configure the model source in the Custom provider editor before saving it to your account.";
  } else if (item.type === "theme") {
    const parsed = parseAdeThemeFile(content);
    if (!parsed.ok) throw new Error(parsed.error);
    name = parsed.theme.name;
    description = parsed.theme.description ?? "";
  } else if (!path.toLowerCase().endsWith(".md") || !content.trim()) {
    throw new Error("A reusable prompt must be a nonempty Markdown file.");
  }
  const licensePath = entries.find((entry) => LICENSE_FILE.test(entry.path.slice(prefix.length)))?.path
    ?? tree.find((entry) => LICENSE_FILE.test(entry.path) && entry.mode === "100644")?.path ?? null;
  return {
    preview: { item, name, description, license, licensePath, compatibility, digest: digest.digest("hex"), files, content, ...(pathPreview && { path: pathPreview }) },
    contents,
  };
}

/** `path.yml` through the Path runtime's own parser, after a bounded YAML read (no aliases, no repeated keys). */
function parsePathFile(content: string): WorkPathDefinition {
  return parseWorkPathDefinition(parseYaml(content, { maxAliasCount: 0, uniqueKeys: true }));
}

/** Validate a Path's `path.yml` with the same parser the Path runtime uses, against its folder. */
function inspectPathDefinition(item: MarketplaceCatalogItem, content: string, contents: Map<string, Buffer>): WorkPathDefinition {
  let definition: WorkPathDefinition;
  try {
    definition = parsePathFile(content);
  } catch (error) {
    throw new Error(`This Path's ${WORK_PATH_FILE} is not valid: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (definition.id !== item.id) throw new Error(`The Path ID in ${WORK_PATH_FILE} (${definition.id}) must match its catalog ID (${item.id}).`);
  for (const step of definition.steps) {
    if (step.prTemplate && !contents.has(step.prTemplate.replace(/^\.\//, ""))) {
      throw new Error(`Step "${step.title}" names a PR template that is not in the Path's folder: ${step.prTemplate}.`);
    }
  }
  return definition;
}
