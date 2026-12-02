/**
 * Line-scan helpers for the TOML config files of the provider CLIs (Codex's
 * and Grok's `config.toml`, Grok's `trusted_folders.toml`). None of this is a
 * TOML parser: DAEX edits these files as text, add only, so every comment and
 * byte the person wrote stays. Each helper reads just enough of TOML for the
 * keys DAEX looks for, and the callers leave a file alone when it cannot.
 */
import fs from "node:fs";

/** `value` as a TOML basic string (`"…"`), escaped. */
export function tomlBasicString(value: string): string {
  return `"${value.replace(/[\\"]/gu, (char) => `\\${char}`).replace(/[\u0000-\u001f\u007f]/gu, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

/** The value of a TOML basic string's body (the text between its quotes). */
export function tomlBasicUnescape(value: string): string {
  return value.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/gu, (_, code: string) => {
    if (code.length > 1) return String.fromCodePoint(Number.parseInt(code.slice(1), 16));
    return ({ b: "\b", t: "\t", n: "\n", f: "\f", r: "\r" } as Record<string, string>)[code] ?? code;
  });
}

/**
 * The text with comments and multi-line string bodies blanked to spaces
 * (newlines kept, so offsets and lines match the original), or null when a
 * string never closes. Single-line strings stay: quoted keys are read from them.
 */
export function maskTomlForLineScan(text: string): string | null {
  const blank = (part: string) => part.replace(/[^\n]/gu, " ");
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === "#") {
      const end = text.indexOf("\n", index);
      const stop = end < 0 ? text.length : end;
      out += blank(text.slice(index, stop));
      index = stop;
    } else if (text.startsWith("\"\"\"", index) || text.startsWith("'''", index)) {
      const quote = text.slice(index, index + 3);
      let end = index + 3;
      while (end < text.length && !text.startsWith(quote, end)) end += quote === "\"\"\"" && text[end] === "\\" ? 2 : 1;
      if (end >= text.length) return null;
      out += `${quote}${blank(text.slice(index + 3, end))}${quote}`;
      index = end + 3;
    } else if (char === "\"" || char === "'") {
      let end = index + 1;
      while (end < text.length && text[end] !== char && text[end] !== "\n") end += char === "\"" && text[end] === "\\" ? 2 : 1;
      if (text[end] !== char) return null;
      out += text.slice(index, end + 1);
      index = end + 1;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

/** A dotted TOML key at the start of `text` (bare, "basic" or 'literal' parts), and what follows it. */
export function readTomlKeyPath(text: string): { path: string[]; rest: string } | null {
  const parts: string[] = [];
  let rest = text.replace(/^\s+/u, "");
  for (;;) {
    const part = /^(?:([A-Za-z0-9_-]+)|"((?:[^"\\]|\\.)*)"|'([^']*)')/u.exec(rest);
    if (!part) return null;
    parts.push(part[1] ?? part[3] ?? tomlBasicUnescape(part[2]!));
    rest = rest.slice(part[0].length);
    const dot = /^\s*\.\s*/u.exec(rest);
    if (!dot) return { path: parts, rest };
    rest = rest.slice(dot[0].length);
  }
}

/** `[` minus `]` outside strings on one masked line, to skip the lines of a multi-line array. */
export function tomlBracketDepthChange(line: string): number {
  let depth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === "\"" || char === "'") {
      let end = index + 1;
      while (end < line.length && line[end] !== char) end += char === "\"" && line[end] === "\\" ? 2 : 1;
      index = end;
    } else if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
  }
  return depth;
}

/**
 * A top-level string key of a TOML file (before its first table), in any of
 * TOML's four string forms. Enough for one key a person writes by hand. Null
 * when the file or the key is missing.
 */
export function readTopLevelTomlString(file: string, key: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const firstTable = text.search(/^\s*\[/m);
  const head = firstTable >= 0 ? text.slice(0, firstTable) : text;
  const match = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*`, "m").exec(head);
  if (!match) return null;
  const rest = head.slice(match.index + match[0].length);
  const multi = /^("""|''')\r?\n?([\s\S]*?)\1/.exec(rest);
  if (multi) {
    const body = multi[2]!;
    if (multi[1] === "'''") return body;
    try {
      return JSON.parse(`"${body.replace(/\r?\n/g, "\\n").replace(/(?<!\\)"/g, "\\\"")}"`) as string;
    } catch {
      return body;
    }
  }
  const basic = /^"((?:[^"\\\r\n]|\\.)*)"/.exec(rest);
  if (basic) {
    try {
      return JSON.parse(`"${basic[1]}"`) as string;
    } catch {
      return null;
    }
  }
  const literal = /^'([^'\r\n]*)'/.exec(rest);
  return literal ? literal[1]! : null;
}
