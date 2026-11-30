/**
 * Whether a name can be a project's folder name, for Rename folder… and the
 * name field of Move project…. The dialog checks as the person types and the
 * move engine checks again before it touches anything, with this one rule.
 *
 * Pure: no disk access. An existing sibling of the same name is the engine's
 * check (it reads the disk); a case-only change ("ade" → "ADE") is allowed
 * here and handled by the engine on a drive that ignores case.
 */

/** Names Windows reserves for devices, with or without an extension (`CON`, `nul.txt`). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/iu;
/** Characters Windows never allows in a file name. */
const WINDOWS_FORBIDDEN = /[<>:"|?*]/u;
/** The longest name APFS, HFS+, ext4 and NTFS accept, in bytes of UTF-8. */
const MAX_NAME_BYTES = 255;
/** The engine builds its copy at `<destination>.ade-moving`; a name ending so would be taken for one. */
const RESERVED_SUFFIX = ".ade-moving";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

export type ProjectFolderNameCheck = { ok: true; name: string } | { ok: false; problem: string };

export function checkProjectFolderName(
  name: string,
  options: { currentName?: string | null; platform?: string } = {},
): ProjectFolderNameCheck {
  const platform = options.platform ?? (typeof process !== "undefined" ? process.platform : "darwin");
  const refuse = (problem: string): ProjectFolderNameCheck => ({ ok: false, problem });
  if (!name.trim()) return refuse("Type a folder name.");
  if (name !== name.trim()) return refuse("A folder name can't start or end with a space.");
  if (name === "." || name === "..") return refuse(`"${name}" isn't a folder name.`);
  if (/[\\/]/u.test(name)) return refuse("A folder name can't contain / or \\.");
  if (CONTROL_CHARACTERS.test(name)) return refuse("A folder name can't contain control characters.");
  // Finder shows a `:` in a name as `/`, and git, shells and Windows reject or mangle it.
  if (name.includes(":")) return refuse("A folder name can't contain :.");
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return refuse("That name is too long for a folder.");
  if (name.toLowerCase().endsWith(RESERVED_SUFFIX)) return refuse(`A folder name can't end with ${RESERVED_SUFFIX}.`);
  if (platform === "win32") {
    if (WINDOWS_FORBIDDEN.test(name)) return refuse('A folder name on Windows can\'t contain < > : " | ? or *.');
    if (WINDOWS_RESERVED.test(name)) return refuse(`Windows reserves "${name}" for a device.`);
    if (/[. ]$/u.test(name)) return refuse("A folder name on Windows can't end with a dot or a space.");
  }
  if (options.currentName != null && name === options.currentName) return refuse("That is already the folder's name.");
  return { ok: true, name };
}
