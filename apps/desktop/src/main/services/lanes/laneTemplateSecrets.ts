import fs from "node:fs";
import path from "node:path";
import { isCredentialKey } from "../../../shared/credentialKeys";
import type { LaneTemplate } from "../../../shared/types";

/**
 * Keys and passwords inside lane templates (`API_TOKEN` in Env vars) stay on
 * the computer they were typed on, as they do for lane setup. Account settings
 * are plain JSON on the account server, so the account's copy of a template
 * holds an empty value in their place. One that older versions already sent
 * there stays until someone clears it: other computers may have no copy.
 */

/**
 * Template id → where the value sits in the template → the value. Under
 * `replaced:<place>`: the account's value that the one here was typed over.
 */
type SecretsByTemplate = Record<string, Record<string, string>>;

export type LaneTemplateSecrets = {
  /** The templates as the account may hold them; `account` is what it holds now. Call `keepSecrets` once the account took them. */
  split(templates: LaneTemplate[], account: LaneTemplate[]): { clean: LaneTemplate[]; keepSecrets: () => void };
  /** The account's templates with this computer's secrets put back. */
  join(templates: LaneTemplate[]): LaneTemplate[];
};

/** Rewrites every credential-shaped string in a template. `place` survives a reordered list. */
function mapSecrets(template: LaneTemplate, edit: (place: string, value: string) => string): LaneTemplate {
  const walk = (node: unknown, key: string | undefined, place: string): unknown => {
    // `{{port}}` names a value rather than holding one.
    if (typeof node === "string") return isCredentialKey(key) && !/^\{\{[^{}]*\}\}$/.test(node.trim()) ? edit(place, node) : node;
    if (Array.isArray(node)) {
      return node.map((item: unknown, index) => {
        const named = item && typeof item === "object" ? item as { dest?: unknown; source?: unknown } : null;
        const name = typeof named?.dest === "string" ? named.dest : typeof named?.source === "string" ? named.source : index;
        return walk(item, key, `${place}/${name}`);
      });
    }
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([childKey, child]) => [childKey, walk(child, childKey, `${place}/${childKey}`)]));
    }
    return node;
  };
  return walk(template, undefined, "") as LaneTemplate;
}

function secretsOf(template: LaneTemplate | null | undefined): Map<string, string> {
  const found = new Map<string, string>();
  if (template) {
    mapSecrets(template, (place, value) => {
      found.set(place, value);
      return value;
    });
  }
  return found;
}

/** Stands in for a key or password where an agent reads a template. */
const HIDDEN_TEMPLATE_SECRET = "[hidden]";

/** The template as an agent may read it. */
export function hideLaneTemplateSecrets(template: LaneTemplate): LaneTemplate {
  return mapSecrets(template, (_place, value) => (value.trim() ? HIDDEN_TEMPLATE_SECRET : value));
}

/** A template saved by a caller that saw hidden values keeps the real ones, each only in its own place. */
export function restoreHiddenLaneTemplateSecrets(template: LaneTemplate, before: LaneTemplate | null): LaneTemplate {
  const known = secretsOf(before);
  return mapSecrets(template, (place, value) => (value === HIDDEN_TEMPLATE_SECRET ? known.get(place) ?? "" : value));
}

export function createLaneTemplateSecrets(filePath: string): LaneTemplateSecrets {
  // A missing file holds nothing. Any other failure throws, so a save never
  // replaces a damaged file.
  const readAll = (): SecretsByTemplate => {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      return parsed && typeof parsed === "object" ? parsed as SecretsByTemplate : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return {};
      throw error;
    }
  };
  const writeAll = (next: SecretsByTemplate): void => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  };

  return {
    split(templates, account) {
      const found: SecretsByTemplate = {};
      const clean = templates.map((template) => {
        const shared = secretsOf(account.find((entry) => entry.id === template.id));
        return mapSecrets(template, (place, value) => {
          if (!value.trim()) return "";
          const mine = (found[template.id] ??= {});
          mine[place] = value;
          const account = shared.get(place) ?? "";
          if (account.trim() && account !== value) mine[`replaced:${place}`] = account;
          return account;
        });
      });
      // Read first: a damaged file stops the save before the account changes.
      const before = readAll();
      return {
        clean,
        keepSecrets: () => {
          if (JSON.stringify(before) !== JSON.stringify(found)) writeAll(found);
        },
      };
    },
    join(templates) {
      let here: SecretsByTemplate | null = null;
      let learned = false;
      const joined = templates.map((template) => mapSecrets(template, (place, value) => {
        here ??= readAll();
        if (!value.trim()) return here[template.id]?.[place] ?? "";
        const mine = here[template.id];
        if (mine?.[place] && mine[`replaced:${place}`] === value) return mine[place];
        // Saved by a version that still sent secrets to the account: keep it
        // here, so it is not lost when a newer version saves the list.
        if (mine?.[place] !== value) {
          (here[template.id] ??= {})[place] = value;
          delete here[template.id]![`replaced:${place}`];
          learned = true;
        }
        return value;
      }));
      if (learned && here) writeAll(here);
      return joined;
    },
  };
}
