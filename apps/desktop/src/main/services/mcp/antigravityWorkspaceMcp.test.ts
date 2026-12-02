import { describe, expect, it } from "vitest";

import { mergeAntigravityWorkspaceMcp, type AntigravityMcpEntry, type AntigravityWorkspaceMcpOwned } from "./antigravityWorkspaceMcp";

const docs = { url: "https://docs.example.com/mcp" };
const docsV2 = { url: "https://docs.example.com/v2/mcp" };
const mine = { command: "node", args: ["server.js"] };
const none: AntigravityWorkspaceMcpOwned = { created: false, servers: {} };
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("mergeAntigravityWorkspaceMcp", () => {
  it.each([
    {
      name: "creates the file when there is none",
      text: null,
      owned: none,
      desired: { docs },
      kind: "write",
      servers: { docs },
      owns: ["docs"],
      collisions: [],
    },
    {
      name: "adds beside the person's entries and keeps their other keys",
      text: json({ mcpServers: { mine }, other: true }),
      owned: none,
      desired: { docs },
      kind: "write",
      servers: { mine, docs },
      owns: ["docs"],
      collisions: [],
      other: true,
    },
    {
      name: "keeps the person's entry under a name DAEX wants",
      text: json({ mcpServers: { docs: mine } }),
      owned: none,
      desired: { docs },
      kind: "unchanged",
      owns: [],
      collisions: ["docs"],
    },
    {
      name: "updates its own entry",
      text: json({ mcpServers: { mine, docs } }),
      owned: { created: false, servers: { docs } },
      desired: { docs: docsV2 },
      kind: "write",
      servers: { mine, docs: docsV2 },
      owns: ["docs"],
      collisions: [],
    },
    {
      name: "removes its own entry and only its own",
      text: json({ mcpServers: { mine, docs } }),
      owned: { created: false, servers: { docs } },
      desired: {},
      kind: "write",
      servers: { mine },
      owns: [],
      collisions: [],
    },
    {
      name: "leaves an entry the person edited and forgets it",
      text: json({ mcpServers: { docs: { ...docs, disabled: true } } }),
      owned: { created: false, servers: { docs } },
      desired: { docs },
      kind: "unchanged",
      owns: [],
      collisions: ["docs"],
    },
    {
      name: "does not rewrite a file that already holds what DAEX wants",
      text: json({ mcpServers: { docs, mine } }),
      owned: { created: false, servers: { docs } },
      desired: { docs },
      kind: "unchanged",
      owns: ["docs"],
      collisions: [],
    },
    {
      name: "deletes a file it created once nothing is left in it",
      text: json({ mcpServers: { docs } }),
      owned: { created: true, servers: { docs } },
      desired: {},
      kind: "delete",
      owns: [],
      collisions: [],
    },
    {
      name: "keeps a file it created once the person added to it",
      text: json({ mcpServers: { docs, mine } }),
      owned: { created: true, servers: { docs } },
      desired: {},
      kind: "write",
      servers: { mine },
      owns: [],
      collisions: [],
    },
    {
      name: "leaves a file with comments alone",
      text: "{\n  // mine\n  \"mcpServers\": {}\n}\n",
      owned: { created: false, servers: { docs } },
      desired: { docs },
      kind: "unreadable",
      owns: ["docs"],
      collisions: [],
    },
    {
      name: "leaves a file whose server table is not an object alone",
      text: json({ mcpServers: [] }),
      owned: none,
      desired: { docs },
      kind: "unreadable",
      owns: [],
      collisions: [],
    },
  ])("$name", ({ text, owned, desired, kind, servers, owns, collisions, other }) => {
    const merge = mergeAntigravityWorkspaceMcp(text, owned, desired as Record<string, AntigravityMcpEntry>);
    expect(merge.kind).toBe(kind);
    expect(Object.keys(merge.owned.servers).sort()).toEqual([...owns].sort());
    expect(merge.collisions).toEqual(collisions);
    if (merge.kind === "write") {
      const written = JSON.parse(merge.text) as { mcpServers: unknown; other?: unknown };
      expect(written.mcpServers).toEqual(servers);
      expect(written.other).toBe(other);
    }
  });
});
