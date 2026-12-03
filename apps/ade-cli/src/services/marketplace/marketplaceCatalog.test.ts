import { describe, expect, it } from "vitest";
import { inspectMarketplaceItem, readMarketplaceCatalog, type MarketplaceTreeEntry } from "./marketplaceCatalog";
import { normalizeMarketplaceSource } from "./marketplaceGit";

function treeFixture(rows: [string, string, string?][]) {
  const contents = new Map<string, Buffer>();
  const tree: MarketplaceTreeEntry[] = rows.map(([path, data, mode = "100644"], index) => {
    const oid = String(index);
    const bytes = Buffer.from(data);
    contents.set(oid, bytes);
    return { path, mode, oid, size: bytes.length };
  });
  return { tree, read: async (entry: MarketplaceTreeEntry) => contents.get(entry.oid)! };
}

const skill = "---\nname: example\ndescription: An example skill\n---\n\nInstructions\n";
const item = { id: "example", type: "skill", path: "skills/example" };

describe("marketplace source and content validation", () => {
  it("uses the canonical GitHub identity and limits credentials to GitHub", () => {
    expect(normalizeMarketplaceSource({ url: "https://GitHub.com/Yoink-Labs/DAEX-Marketplace.git/" })).toMatchObject({
      url: "https://github.com/yoink-labs/daex-marketplace", publisher: "yoink-labs", ref: "HEAD",
    });
    expect(() => normalizeMarketplaceSource({ url: "https://github.com@other.test/library" })).toThrow();
    expect(() => normalizeMarketplaceSource({ url: "https://other.test/library", privateGithub: true })).toThrow();
    expect(() => normalizeMarketplaceSource({ url: "https://other.test/library", ref: "main:refs/heads/renamed" })).toThrow();
  });

  it("reads a legacy catalog without interpreting source-supplied trust", async () => {
    const { tree, read } = treeFixture([
      ["legacy/library.json", JSON.stringify({ schemaVersion: 1, id: "example", name: "Library", description: "An example library", trusted: true, skills: [{ path: "skills/example" }] })],
      ["legacy/skills/example/SKILL.md", skill],
      ["legacy/skills/example/references/notes.md", "Notes"],
    ]);
    const catalog = await readMarketplaceCatalog(tree, "legacy", read);
    const { preview } = await inspectMarketplaceItem(catalog.items[0], tree, read);
    expect(preview).toMatchObject({ name: "example", description: "An example skill", files: [{ path: "SKILL.md" }, { path: "references/notes.md" }] });
    expect(catalog).not.toHaveProperty("trusted");
  });

  it.each(["", "skills/example"])("discovers a skill directly in the selected folder %j", async (folder) => {
    const prefix = folder ? `${folder}/` : "";
    const { tree, read } = treeFixture([[`${prefix}SKILL.md`, skill], [`${prefix}references/context.md`, "Context"]]);
    const catalog = await readMarketplaceCatalog(tree, folder, read);
    const { preview } = await inspectMarketplaceItem(catalog.items[0], tree, read);
    expect(preview.name).toBe("example");
    expect(preview.files.map((file) => file.path)).toContain("references/context.md");
  });

  it.each<[string, [string, string, string?][], RegExp]>([
    ["symlink", [["reference.md", "../../private", "120000"]], /link or submodule/],
    ["Windows device name", [["CON.txt", "data"]], /portable/],
    ["case conflict", [["refs/a.md", "A"], ["Refs/b.md", "B"]], /collide/],
    ["hook", [["hooks/plugin.json", "{}"]], /hooks/],
    ["oversized file", [["large.txt", "x".repeat(512 * 1024 + 1)]], /size limit/],
  ])("rejects a %s before it can be materialized", async (_name, entries, expected) => {
    const { tree, read } = treeFixture([[`${item.path}/SKILL.md`, skill], ...entries.map(([path, data, mode]): [string, string, string?] => [`${item.path}/${path}`, data, mode])]);
    await expect(inspectMarketplaceItem(item, tree, read)).rejects.toThrow(expected);
  });
});
