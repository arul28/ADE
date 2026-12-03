import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { githubExtraHeaderGitEnv, type GitTransportTokenReader } from "../../../../desktop/src/main/services/git/gitTransportAuth";
import { resolveGitExecutable } from "../../../../desktop/src/main/services/git/git";
export { OFFICIAL_MARKETPLACE, OFFICIAL_MARKETPLACE_REF } from "../../../../desktop/src/shared/marketplace";
import {
  describeCatalog,
  inspectMarketplaceItem,
  MARKETPLACE_MAX_FILE_BYTES,
  marketplacePath,
  readMarketplaceCatalog,
  type MarketplaceTreeEntry,
} from "./marketplaceCatalog";

const MAX_TREE_BYTES = 2 * 1024 * 1024;
const MAX_TREE_ENTRIES = 5000;
const COMMIT_HASH = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const SNAPSHOT_REF = "refs/marketplace/snapshot";
const run = promisify(execFile);

type MarketplaceSourceInput = { url: string; ref?: string; folder?: string; privateGithub?: boolean };
export type MarketplaceSource = {
  url: string;
  publisher: string | null;
  ref: string;
  folder: string;
  privateGithub: boolean;
};

export function normalizeMarketplaceSource(input: MarketplaceSourceInput): MarketplaceSource {
  let parsed: URL;
  try {
    parsed = new URL(input.url.trim());
  } catch {
    throw new Error("Enter a Git repository URL over HTTPS.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
    throw new Error("Use a Git HTTPS URL without embedded credentials, a port, a query, or a fragment.");
  }
  const repository = parsed.pathname.replace(/\/+$/, "");
  if (!/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(repository) || repository.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("Enter the clone URL of a Git repository.");
  }
  const githubMatch = parsed.hostname === "github.com" ? /^\/([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?$/i.exec(repository) : null;
  if (parsed.hostname === "github.com" && !githubMatch) throw new Error("Use a GitHub repository URL with its owner and name.");
  if (input.privateGithub && !githubMatch) throw new Error("Private marketplace sources require a GitHub HTTPS repository.");
  const ref = input.ref?.trim() || "HEAD";
  if (ref.length > 240 || !/^[\w][\w./-]*$/.test(ref) || ref.includes("..") ||
    ref.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) {
    throw new Error("Enter a valid branch, tag, or full commit ID.");
  }
  return {
    url: githubMatch ? `https://github.com/${githubMatch[1].toLowerCase()}/${githubMatch[2].toLowerCase()}` : `${parsed.origin}${repository}`,
    publisher: githubMatch?.[1].toLowerCase() ?? null,
    ref,
    folder: input.folder ? marketplacePath(input.folder) : "",
    privateGithub: input.privateGithub === true,
  };
}

function isolatedGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith("GIT_")) delete env[key];
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_ALLOW_PROTOCOL: "https",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GCM_INTERACTIVE: "Never",
    LC_ALL: "C",
  };
}

export async function readMarketplaceCliGithubToken(): Promise<string | null> {
  const envToken = process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    const { stdout } = await run("gh", ["auth", "token", "--hostname", "github.com"], { timeout: 5_000, maxBuffer: 4096, windowsHide: true });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function parseTree(buffer: Buffer): MarketplaceTreeEntry[] {
  let listing: string;
  try {
    listing = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new Error("The Git repository has paths that cannot be read as UTF-8.");
  }
  const rows = listing.split("\0");
  rows.pop();
  if (rows.length > MAX_TREE_ENTRIES) throw new Error("The Git repository has too many files for marketplace discovery.");
  return rows.map((row) => {
    const tab = row.indexOf("\t");
    const metadata = /^(\d{6}) (?:blob|commit) ([a-f0-9]{40}(?:[a-f0-9]{24})?)\s+(\d+|-)\s*$/.exec(row.slice(0, tab));
    if (tab < 0 || !metadata) throw new Error("The Git repository returned an invalid tree entry.");
    return { path: row.slice(tab + 1), mode: metadata[1], oid: metadata[2], size: metadata[3] === "-" ? null : Number(metadata[3]) };
  });
}

export async function readMarketplaceSnapshot(
  input: MarketplaceSourceInput,
  itemId?: string,
  readToken: GitTransportTokenReader = readMarketplaceCliGithubToken,
  includeSourceDocs = false,
) {
  const source = normalizeMarketplaceSource(input);
  const token = source.privateGithub ? await readToken({ owner: source.publisher }) : null;
  if (source.privateGithub && !token) throw new Error("Connect GitHub to read this private marketplace source.");
  const gitPath = await resolveGitExecutable();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "daex-marketplace-"));
  const env = isolatedGitEnv();
  async function git(args: string[], maxBuffer = 128 * 1024, authenticated = false): Promise<Buffer> {
    try {
      const { stdout } = await run(gitPath, [
        "-c", "http.followRedirects=false", "-c", "credential.helper=", "-c", `core.hooksPath=${os.devNull}`, ...args,
      ], {
        cwd: dir,
        env: authenticated ? { ...env, ...githubExtraHeaderGitEnv(token) } : env,
        maxBuffer,
        timeout: authenticated || args[0] === "fetch" ? 35_000 : 8_000,
        encoding: "buffer",
        windowsHide: true,
      });
      return stdout;
    } catch {
      if (args[0] === "fetch") {
        const hint = source.privateGithub ? "Check your GitHub access and the selected ref." : "Check the URL and ref. For private GitHub repositories, select GitHub authentication.";
        throw new Error(`Couldn't fetch marketplace source. ${hint}`);
      }
      throw new Error("Couldn't read the marketplace Git snapshot, or it exceeded the read limit.");
    }
  }
  try {
    await git(["init", "--bare", "--template="]);
    await git(["fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", "--no-auto-gc", "--", source.url, `+${source.ref}:${SNAPSHOT_REF}`], undefined, Boolean(token));
    const commit = (await git(["rev-parse", "--verify", `${SNAPSHOT_REF}^{commit}`])).toString("ascii").trim();
    if (!COMMIT_HASH.test(commit)) throw new Error("The marketplace ref does not identify a Git commit.");
    const args = ["ls-tree", "-r", "-l", "-z", "--full-tree", commit];
    if (source.folder) args.push("--", `:(literal)${source.folder}`);
    const tree = parseTree(await git(args, MAX_TREE_BYTES));
    const readBlob = (entry: MarketplaceTreeEntry) => git(["cat-file", "blob", entry.oid], MARKETPLACE_MAX_FILE_BYTES + 1);
    const catalog = await readMarketplaceCatalog(tree, source.folder, readBlob);
    if (!itemId) {
      await describeCatalog(catalog, tree, readBlob);
      const prefix = source.folder ? source.folder + "/" : "";
      async function readDoc(names: string[], exact = false) {
        const entry = names.map((name) => tree.find((file) => exact ? file.path === prefix + name : file.path.toLowerCase() === (prefix + name).toLowerCase())).find(Boolean);
        if (!entry || entry.mode !== "100644" || entry.size == null) return null;
        if (entry.size > MARKETPLACE_MAX_FILE_BYTES) return { path: entry.path, text: "", truncated: true };
        const bytes = await readBlob(entry);
        return { path: entry.path, text: bytes.subarray(0, 32768).toString("utf8"), truncated: bytes.length > 32768 };
      }
      const docs = includeSourceDocs ? {
        readme: await readDoc(["README.md", "README", "README.txt"]),
        manifest: catalog.format === "discovered" ? null : await readDoc(catalog.format === "library" ? ["library.json"] : ["marketplace.json"], true),
      } : undefined;
      return { source, commit, catalog, docs, item: null };
    }
    const item = catalog.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new Error(`No marketplace item has the ID ${itemId}.`);
    return { source, commit, catalog, item: await inspectMarketplaceItem(item, tree, readBlob) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
