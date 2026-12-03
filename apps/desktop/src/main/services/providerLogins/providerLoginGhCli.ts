/** The github.com entry of `hosts.yml`: the active user, and the token when gh keeps it in the file. */
export function readGhHostsGithubCom(raw: string | null): { user: string | null; token: string | null } {
  if (!raw) return { user: null, token: null };
  let inGithub = false;
  let indent: number | null = null;
  let user: string | null = null;
  let token: string | null = null;
  const value = (text: string) => text.replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "").trim() || null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (/^\S/.test(line)) {
      inGithub = /^["']?github\.com["']?\s*:\s*$/.test(line.trim());
      indent = null;
      continue;
    }
    if (!inGithub) continue;
    const lead = line.length - line.trimStart().length;
    indent ??= lead;
    // Only the host's own fields: `users:` lists every account gh knows, the active one is `user`.
    if (lead !== indent) continue;
    const match = /^\s+(user|oauth_token)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    if (match[1] === "user") user = value(match[2]!);
    else token = value(match[2]!);
  }
  return { user, token };
}
