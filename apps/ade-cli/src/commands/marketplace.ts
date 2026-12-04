import { parseArgs } from "node:util";
import { OFFICIAL_MARKETPLACE, OFFICIAL_MARKETPLACE_REF, readMarketplaceSnapshot } from "../services/marketplace/marketplaceGit";
import { marketplaceItemSupported, marketplacePath, type MarketplaceItemPreview } from "../services/marketplace/marketplaceCatalog";
import {
  applyMarketplaceInstall,
  changeMarketplaceInstall,
  issueMarketplaceReview,
  marketplaceInstallations,
  marketplaceInstallRoot,
  marketplaceInstallScope,
  readInstalledMarketplaceItem,
  reviewMarketplaceInstall,
} from "../services/marketplace/marketplaceInstall";
import { isRemoteMcpInvocation, listAgentSkills } from "../services/skills/agentSkillCatalogService";
import { WORK_PATH_FILE } from "../../../desktop/src/shared/workPaths";
import { powerShellSingleQuotedLiteral, shellQuote } from "../serviceManager/common";

const USAGE = `Usage:
  daex skill marketplace browse [url] [--ref <ref>] [--folder <path>] [--private-github]
  daex skill marketplace inspect <item-id> [url] [--ref <ref>] [--folder <path>] [--file <path>] [--private-github]
  daex skill marketplace install <item-id> [url] [--ref <ref>] [--folder <path>] [--scope library|project|all] [--approve <review-id>]
  daex skill marketplace list
  daex skill marketplace show <installation-key> [--text|--json]
  daex skill marketplace enable|disable|rollback|uninstall <installation-key> [--scope library|project|all]

Omit the URL to browse the tagged official DAEX Marketplace. Run install first to preview an install or update. Each destination holds its own revision.`;

function terminalText(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

const PATH_FILE_PRINT_BYTES = 64 * 1024;
const PATH_FILES_PRINT_TOTAL = 512 * 1024;

/**
 * A Path's other files, printed in full so the review shows every file a
 * script check's command can run or load. A file past the bounds, or not
 * text, names the command that shows it.
 */
function pathFileLines(item: MarketplaceItemPreview, contents: Map<string, Buffer> | undefined, showCommand: (file: string) => string): string[] {
  if (item.item.type !== "path" || !contents) return [];
  const out = ["", "A script check's command can run or load any file in this Path's folder. Every file:"];
  let budget = PATH_FILES_PRINT_TOTAL;
  for (const file of item.files) {
    if (file.path === WORK_PATH_FILE) continue;
    const bytes = contents.get(file.path);
    let text: string | null = null;
    if (bytes && bytes.length <= Math.min(PATH_FILE_PRINT_BYTES, budget)) {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text.includes("\0")) text = null;
      } catch { text = null; }
    }
    out.push("", `--- ${file.path}${file.executableInSource ? " (executable in source)" : ""} ---`);
    if (text === null) {
      out.push(`Not printed here. Show it with: ${showCommand(file.path)}`);
    } else {
      budget -= bytes!.length;
      out.push(text);
    }
  }
  return out;
}

function previewLines(item: MarketplaceItemPreview, contents?: Map<string, Buffer>, showCommand?: (file: string) => string): string[] {
  return ["", `${item.name} [${item.item.type}]`, item.description,
    `License: ${item.license ?? item.licensePath ?? "Unknown"}`,
    ...(item.compatibility ? [`Compatibility: ${item.compatibility}`] : []),
    `Content digest: ${item.digest}`,
    ...item.files.map((file) => `  ${file.path} (${file.bytes} bytes${file.executableInSource ? ", executable in source" : ""})`),
    "", item.content,
    ...(showCommand ? pathFileLines(item, contents, showCommand) : [])];
}

export async function runMarketplaceCommand(args: string[], cwd: string): Promise<{ output: string; exitCode: number }> {
  if (isRemoteMcpInvocation()) throw new Error("Marketplace access is available from your own CLI session.");
  const [verb, ...rest] = args;
  if (!verb || verb === "--help" || verb === "-h" || args.every((arg) => arg === "--text" || arg === "--json")) return { output: `${USAGE}\n`, exitCode: 0 };
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      ref: { type: "string" },
      folder: { type: "string" },
      file: { type: "string" },
      scope: { type: "string" },
      approve: { type: "string" },
      "private-github": { type: "boolean" },
      text: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const output = (data: unknown, lines: string[]) => ({
    output: `${values.text ? terminalText(lines.join("\n")).trimEnd() : JSON.stringify(data, null, 2)}\n`, exitCode: 0,
  });
  const destination = values.scope ?? (verb === "install" ? "library" : "project");
  if (destination !== "library" && destination !== "project" && destination !== "all") throw new Error("Choose library, project, or all as the installation scope.");
  const [id, other] = positionals;
  if (values.file && verb !== "inspect") throw new Error("Use --file with marketplace inspect.");
  const root = marketplaceInstallRoot();
  if (verb === "list" && positionals.length === 0) {
    const pins = marketplaceInstallations(root, cwd);
    return output(pins, pins.length ? pins.map(({ key, scope, current, enabled }) =>
      `${key}  ${current.id} (${current.type}) ${scope} ${enabled ? "enabled" : "disabled"} ${current.commit}`)
      : ["No marketplace items are installed here."]);
  }
  if (verb === "show" && positionals.length === 1) {
    const { pin, content } = readInstalledMarketplaceItem(root, cwd, id);
    return output({ pin, content: content.toString("utf8") }, [content.toString("utf8")]);
  }
  if ((verb === "enable" || verb === "disable" || verb === "rollback" || verb === "uninstall") && positionals.length === 1) {
    const scope = marketplaceInstallScope(destination, cwd);
    const pin = changeMarketplaceInstall(root, id, scope, verb);
    return output({ pin }, [pin ? `${pin.current.id} ${verb === "rollback" ? "restored" : `${verb}d`} in ${scope} at ${pin.current.commit}.` : "Item uninstalled."]);
  }
  const needsItem = verb === "inspect" || verb === "install";
  if (verb !== "browse" && !needsItem || needsItem && !id || positionals.length > (needsItem ? 2 : 1)) throw new Error(USAGE);
  if (verb === "install" && values["private-github"]) throw new Error("Private marketplace content is available for inspection only.");
  const url = needsItem ? other : id;
  const snapshot = await readMarketplaceSnapshot({
    url: url ?? OFFICIAL_MARKETPLACE,
    ref: values.ref ?? (url ? undefined : OFFICIAL_MARKETPLACE_REF),
    folder: values.folder,
    privateGithub: values["private-github"],
  }, needsItem ? id : undefined);
  const { source, commit, catalog } = snapshot;
  const item = snapshot.item?.preview;
  if (values.file) {
    const file = marketplacePath(values.file);
    const bytes = snapshot.item?.contents.get(file);
    if (!bytes) throw new Error("This file is outside the marketplace item.");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (content.includes("\0")) throw new Error("This file is binary and cannot be previewed as text.");
    return output({ source, commit, file, content }, [content]);
  }
  // Item paths and source values come from an untrusted catalog. Quote each
  // one as a literal the person's shell never expands (POSIX single quotes;
  // PowerShell single quotes on Windows), so copying the command runs nothing.
  const quote = (part: string) => /^[\w@+=:,./-]+$/.test(part) ? part
    : process.platform === "win32" ? powerShellSingleQuotedLiteral(part) : shellQuote(part);
  const showFile = (file: string) => ["daex skill marketplace inspect", ...[id ?? "", source.url, "--ref", commit,
    ...(source.folder ? ["--folder", source.folder] : []), ...(source.privateGithub ? ["--private-github"] : []), "--file", file, "--text"].map(quote)].join(" ");
  const lines = [
    `${catalog.name} — ${source.url}`,
    `Publisher: ${source.publisher ?? "Unknown"}`,
    `Revision: ${source.ref} (${commit})`,
    "Untrusted source. Review the files before using anything from it.",
  ];
  if (verb === "install" && snapshot.item) {
    const scope = marketplaceInstallScope(destination, cwd);
    const review = reviewMarketplaceInstall({ root, source, commit, item: snapshot.item.preview, scope });
    if (values.approve) {
      const pin = await applyMarketplaceInstall(root, review, snapshot.item.contents, values.approve);
      return output({ pin }, [`Installed ${pin.current.id} in ${scope} at ${commit}.`, `Installation key: ${pin.key}`,
        ...(scope === "library" && (pin.current.type === "skill" || pin.current.type === "path") ? [`Enable it for a project with daex skill marketplace enable ${pin.key} --scope project.`] : []),
        ...(!pin.enabled ? ["This destination remains disabled."] : [])]);
    }
    const existing = item?.item.type === "skill" && destination !== "library"
      ? listAgentSkills({ cwd, includeUser: true }).find((skill) => skill.name.toLowerCase() === item.name)
      : null;
    const effect = item?.item.type === "skill"
      ? "Makes the skill available through the DAEX skill catalog when enabled for a project."
      : item?.item.type === "path" ? "Makes the Path available to start from a chat when enabled for a project. Its script checks run their commands in the chat's lane worktree, with $DAEX_PATH_DIR set to the Path's folder, and a command can run or load any file in that folder. path.yml and every file in the folder are shown below."
      : item?.item.type === "prompt" ? "Saves the prompt for copying into an editable composer."
      : item?.item.type === "custom-provider" ? "Saves a template for the Custom provider editor in Settings → Marketplace → Library."
      : "Saves the theme for import through Settings → Appearance → Theme files.";
    const reviewId = issueMarketplaceReview(root, review);
    const { fingerprint: _fingerprint, ...details } = review;
    return output({ review: { ...details, reviewId }, trust: "untrusted", effect, collision: existing ?? null }, [
      ...lines, `Destination: ${scope}`, effect,
      ...(review.installed ? [`Current revision: ${review.installed.current.commit}`, ...(!review.installed.enabled ? ["This destination remains disabled after updating."] : [])] : []),
      ...(existing ? [`A skill already uses this name (${existing.source}): ${existing.path}. Earlier skill sources keep priority.`] : []),
      ...previewLines(review.item, snapshot.item.contents, showFile), "", `To approve this install, repeat the command with --approve ${reviewId}.`,
    ]);
  }
  const catalogWithSupport = { ...catalog, items: catalog.items.map((entry) => ({ ...entry, supported: marketplaceItemSupported(entry.type) })) };
  return output({ source, commit, trust: "untrusted", catalog: catalogWithSupport, ...(item ? { item } : {}) }, item
    ? [...lines, ...previewLines(item, snapshot.item?.contents, showFile)]
    : [...lines, "", ...catalogWithSupport.items.map((entry) => `${entry.id} [${entry.type}]${entry.supported ? "" : " (unsupported)"}`)]);
}
