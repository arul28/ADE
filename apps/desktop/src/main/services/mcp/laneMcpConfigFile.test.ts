import { describe, expect, it } from "vitest";

import { mergeGrokConfigMcp } from "./laneMcpConfigFile";

// The table DAEX appends for `linear`, written out by hand.
const TABLE = "[mcp_servers.\"linear\"]\nurl = \"https://mcp.linear.app/mcp\"\n";
const LINEAR = { linear: { url: "https://mcp.linear.app/mcp" } };
const NONE = { created: false, servers: {} };
const OWNS_LINEAR = { created: false, servers: { linear: { table: TABLE } } };

describe("mergeGrokConfigMcp", () => {
  it.each([
    ["creates the file", null, NONE, LINEAR, { kind: "write", text: TABLE, collisions: [] }],
    ["appends after the person's settings", "[ui]\ntheme = \"dark\"\n", NONE, LINEAR,
      { kind: "write", text: `[ui]\ntheme = "dark"\n\n${TABLE}`, collisions: [] }],
    ["keeps CRLF line ends", "[ui]\r\ntheme = \"dark\"\r\n", NONE, LINEAR,
      { kind: "write", text: `[ui]\r\ntheme = "dark"\r\n\r\n${TABLE.replace(/\n/g, "\r\n")}`, collisions: [] }],
    ["leaves the person's table of that name", "[mcp_servers.linear]\nurl = \"https://mine\"\n", NONE, LINEAR,
      { kind: "unchanged", collisions: ["linear"] }],
    ["leaves the person's dotted key of that name", "mcp_servers.linear.url = \"https://mine\"\n", NONE, LINEAR,
      { kind: "unchanged", collisions: ["linear"] }],
    ["leaves DAEX's table once the person edited it", "[mcp_servers.\"linear\"]\nurl = \"https://mine\"\n", OWNS_LINEAR, LINEAR,
      { kind: "unchanged", collisions: ["linear"] }],
    // A key added below DAEX's text would be left behind, in the table before.
    ["leaves DAEX's table once the person added a key to it", `[ui]\ntheme = "dark"\n\n${TABLE}timeout = 30\n`, OWNS_LINEAR, {},
      { kind: "unchanged", collisions: [] }],
    ["does not replace DAEX's table once the person added a key to it", `${TABLE}timeout = 30\n\n[ui]\ntheme = "dark"\n`, OWNS_LINEAR, LINEAR,
      { kind: "unchanged", collisions: ["linear"] }],
    ["takes out DAEX's own table, not the settings before it", `[ui]\ntheme = "dark"\n\n${TABLE}`, OWNS_LINEAR, {},
      { kind: "write", text: "[ui]\ntheme = \"dark\"\n", collisions: [] }],
    ["deletes a file DAEX made once nothing is left", TABLE, { ...OWNS_LINEAR, created: true }, {},
      { kind: "delete", collisions: [] }],
    ["refuses an inline mcp_servers table", "mcp_servers = { }\n", NONE, LINEAR, { kind: "unreadable", collisions: [] }],
    ["refuses an mcp_servers array of tables", "[[mcp_servers]]\nname = \"x\"\n", NONE, LINEAR, { kind: "unreadable", collisions: [] }],
    ["refuses a string that never closes", "name = \"oops\n", NONE, LINEAR, { kind: "unreadable", collisions: [] }],
  ] as const)("%s", (_name, text, owned, desired, expected) => {
    const merge = mergeGrokConfigMcp(text, owned, desired);
    expect(merge.kind).toBe(expected.kind);
    expect(merge.collisions).toEqual(expected.collisions);
    if ("text" in expected) expect(merge.kind === "write" ? merge.text : null).toBe(expected.text);
  });
});
