import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import {
  BOT_SETTING_SCOPE,
  botHomeToCtoHomeRecord,
  botSettingKey,
  ctoBotIdFor,
  ctoHomeRecordToBotHome,
  parseBotRows,
  type BotRegistryRowInput,
} from "../../../shared/botRegistry";
import type { BotId, BotSummary } from "../../../shared/types/bots";
import { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord, type CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";

/**
 * The CTO's home record (`cto.homeMachine`, an account setting filed under
 * the repository's address) across a rename: read from every address the
 * machine that holds the checkout proved (`repositoryKeys`), the current one
 * first; written to the current one. The brain answers it for the desktop
 * (`cto_state.getHomeMachine` / `setHomeMachine`, pinned to the checkout's
 * machine) and the phone (`cto.getHomeMachine` / `setHomeMachine`), so no
 * client joins addresses on the account's list alone.
 */
export function ctoHomeKeys(origin: string | null | undefined, accountUserId: string | null | undefined): RepositoryKeys | null {
  const own = accountRepoScopeKey(origin);
  return own ? repositoryKeysOnThisComputer(own, accountUserId) : null;
}

/** The first proved address holding a home record wins: the current address first. */
export function readCtoHomeAcross(get: (scope: string, key: string) => unknown, keys: RepositoryKeys): CtoHomeMachineRecord | null {
  for (const scope of keys.read) {
    const value = get(scope, CTO_HOME_SETTING_KEY);
    if (isCtoHomeMachineRecord(value)) return value;
  }
  return null;
}

/** The account settings calls `settleCtoHome` makes. */
export type CtoHomeSettings = {
  get(scope: string, key: string): unknown;
  set(scope: string, key: string, value: unknown): unknown;
  list(scope?: string): readonly BotRegistryRowInput[];
};

/** A CTO made by a project's open claims that computer within this of its making; a person's choice comes later. */
const AUTOMATIC_CLAIM_MS = 60_000;

const homeKey = (home: CtoHomeMachineRecord): string => `${home.deviceId ?? home.name}|${home.chosenAt}`;

/**
 * One home for a repository's CTO, wherever it is filed: `cto.homeMachine`
 * under each address this machine proved, and the CTO scout's `bots.home`.
 * The person's newest choice wins. The home a project's open claimed by
 * itself (a second CTO, made before the rename was known) never beats one the
 * person chose. Writes only rows that differ; a DAEX Cloud home with no
 * computer yet can't be filed in the old record, so only a newer choice
 * replaces it.
 */
export function settleCtoHome(settings: CtoHomeSettings, keys: RepositoryKeys): void {
  const ids = new Set<BotId>(keys.read.map(ctoBotIdFor));
  const rows = settings.list(BOT_SETTING_SCOPE);
  const cto: BotSummary | null = parseBotRows(rows).bots.find((bot) => ids.has(bot.id)) ?? null;
  if (!cto) return;

  const choices: CtoHomeMachineRecord[] = [];
  const automatic = new Set<string>();
  for (const id of ids) {
    // Each CTO alone: one at another address is left out of the whole list.
    const bot = parseBotRows(rows.filter((row) => row.key.endsWith(`.${id}`))).bots[0];
    const home = bot?.home ? botHomeToCtoHomeRecord(bot.home) : null;
    if (!bot || !home) continue;
    if (Math.abs(Date.parse(home.chosenAt) - Date.parse(bot.createdAt)) <= AUTOMATIC_CLAIM_MS) automatic.add(homeKey(home));
    choices.push(home);
  }
  const filed = keys.read.map((scope) => {
    const value = settings.get(scope, CTO_HOME_SETTING_KEY);
    return { scope, home: isCtoHomeMachineRecord(value) ? value : null };
  });
  for (const { home } of filed) if (home) choices.push(home);

  const chosen = choices
    .filter((home) => !automatic.has(homeKey(home)))
    .sort((left, right) => Date.parse(right.chosenAt) - Date.parse(left.chosenAt))[0];
  const current = cto.home ? botHomeToCtoHomeRecord(cto.home) : null;
  if (cto.home && !current && !(chosen && Date.parse(chosen.chosenAt) > Date.parse(cto.home.chosenAt))) return;
  const home = chosen ?? current;
  if (!home) return;
  for (const entry of filed) {
    if (entry.home ? homeKey(entry.home) !== homeKey(home) : entry.scope === keys.write) settings.set(entry.scope, CTO_HOME_SETTING_KEY, home);
  }
  const scoutHome = ctoHomeRecordToBotHome(home);
  if (scoutHome && (!current || homeKey(current) !== homeKey(home))) settings.set(BOT_SETTING_SCOPE, botSettingKey("home", cto.id), scoutHome);
}
