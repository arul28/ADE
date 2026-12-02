import { authenticate, type CallerTokenEnv } from "./callerToken";
import { refuseSignedOutMachine } from "./machineGrants";
import { logModelRegistryRefresh, logModelRegistryRequest } from "./logging";
import {
  MODEL_REGISTRY_AA_ATTRIBUTION,
  MODEL_REGISTRY_PATH,
  MODEL_REGISTRY_PRICE_CHANNELS,
  MODEL_REGISTRY_SCHEMA_VERSION,
  type ModelRegistryAgentRow,
  type ModelRegistryMediaKind,
  type ModelRegistryMediaRow,
  type ModelRegistryModality,
  type ModelRegistryModel,
  type ModelRegistryPrice,
  type ModelRegistrySnapshot,
  type ModelRegistrySourceStatus,
} from "./modelRegistryContract";
import { sha256Hex } from "./sinkUtils";

/**
 * The model registry: one snapshot a day of what each model scores, costs and
 * how fast it runs, served to signed-in ADE machines at `GET /router/registry`
 * for the model router.
 *
 * Two public sources, read by the minute cron, at most once a day while it
 * keeps storing a snapshot. A refresh that stores nothing retries after a
 * growing backoff (ten minutes, doubling up to the daily interval), so a
 * persistent source failure is bounded rather than re-fetching every minute.
 *
 * - Artificial Analysis. `/leaderboards/models` embeds a row for every
 *   current model variant (273 on 2026-10-20) and an index of every variant
 *   with its family; a `/models/<slug>` page embeds the full record of each
 *   featured model (27); `/agents/coding-agents` embeds the Coding Agent Index
 *   rows; and three speech leaderboards embed their rows. Six page fetches per
 *   refresh, never more. There is no API for this data; the parser reads each
 *   page's own payload, so a redesign of the site can break it. A broken parse
 *   is caught by the count checks below, never stored.
 * - models.dev `api.json`: per-token prices for each channel ADE bills
 *   through.
 *
 * Failure isolation: a source that fails (HTTP error, too few records, a shape
 * the parser does not know) keeps the previous snapshot's data for that
 * source, and the snapshot records `ok: false` with the reason. A snapshot
 * with no models is never stored. The newest seven snapshots are kept.
 *
 * `MODEL_REGISTRY_REFRESH=0` stops every fetch at once; serving goes on from
 * the stored snapshots. See README, "Model registry".
 */

export type ModelRegistryEnv = CallerTokenEnv & {
  /** Optional in the type so a Worker without the binding answers 503 instead of throwing. */
  DB?: D1Database;
  /** `0` stops the daily refresh (no fetches at all). Anything else, or unset, refreshes. */
  MODEL_REGISTRY_REFRESH?: string;
};

export { MODEL_REGISTRY_PATH };

export const MODEL_REGISTRY_ERRORS = {
  unavailable: "model_registry_unavailable",
  methodNotAllowed: "model_registry_method_not_allowed",
} as const;

/**
 * The model page the refresh reads for full records. Any `/models/<slug>`
 * page carries the featured models' records (until 2026-10 it carried all).
 */
export const AA_MODELS_URL = "https://artificialanalysis.ai/models/gpt-6-luna";
/** One row per current model variant, plus the variant → family index. */
export const AA_LEADERBOARD_URL = "https://artificialanalysis.ai/leaderboards/models";
export const AA_CODING_AGENTS_URL = "https://artificialanalysis.ai/agents/coding-agents";
/** The speech leaderboards. Image and video arenas render in the browser and carry no data. */
export const AA_MEDIA_URLS: Record<ModelRegistryMediaKind, string> = {
  "text-to-speech": "https://artificialanalysis.ai/text-to-speech/models",
  "speech-to-text": "https://artificialanalysis.ai/speech-to-text/non-streaming",
  "speech-to-speech": "https://artificialanalysis.ai/speech-to-speech",
};
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const MODEL_REGISTRY_USER_AGENT = "DAEX model registry (+https://daex.dev)";

/**
 * A refresh whose two model pages yield fewer variants than this together is
 * a broken parse, not a smaller catalog.
 */
export const MIN_AA_MODELS = 100;
/** Snapshots kept; older ones are deleted in the same batch as the insert. */
export const MODEL_REGISTRY_KEEP_SNAPSHOTS = 7;
/** A refresh runs when the newest snapshot is at least this old. */
export const MODEL_REGISTRY_REFRESH_INTERVAL_MS = 24 * 60 * 60_000;
/** After a refresh that stored nothing, the next attempt waits this long. */
export const MODEL_REGISTRY_RETRY_AFTER_MS = 10 * 60_000;
/**
 * How long a claim holds the refresh. It outlives any refresh (fetches time
 * out at `FETCH_TIMEOUT_MS` each), so an isolate that dies mid-run frees the
 * claim on its own and no two ticks ever refresh at once.
 */
export const MODEL_REGISTRY_CLAIM_TTL_MS = 15 * 60_000;
/**
 * D1 caps a row (and a single string value) at 2 MB. The real snapshot is
 * about 0.52 MB (2026-09-29). A body past this is refused, so a runaway source
 * can never make the insert fail, and the previous snapshot keeps serving.
 */
export const MAX_MODEL_REGISTRY_BODY_BYTES = 1_900_000;

const FETCH_TIMEOUT_MS = 60_000;
const encoder = new TextEncoder();

export function isModelRegistryRequest(url: URL): boolean {
  return url.pathname.replace(/\/+$/, "") === MODEL_REGISTRY_PATH;
}

// ---------------------------------------------------------------------------
// Artificial Analysis page parsing
// ---------------------------------------------------------------------------

const RSC_CHUNK_START = 'self.__next_f.push([1,"';

/**
 * The page's React Server Components payload as one string.
 *
 * Next.js writes the payload as `self.__next_f.push([1,"..."])` script chunks,
 * each a JSON-escaped string literal. A record can straddle two chunks, so the
 * chunks are decoded one by one and joined before anything is searched.
 * `JSON.parse` of the quoted literal is the exact inverse of how the server
 * wrote it, raw non-ASCII included (a byte-level `unicode_escape` decode
 * mangles UTF-8). A chunk that does not decode is dropped; the count checks
 * catch a page where that mattered.
 */
export function readRscPayload(html: string): string {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const start = html.indexOf(RSC_CHUNK_START, from);
    if (start < 0) break;
    const bodyStart = start + RSC_CHUNK_START.length;
    let end = bodyStart;
    while (end < html.length) {
      const char = html.charCodeAt(end);
      if (char === 92 /* \ */) end += 2;
      else if (char === 34 /* " */) break;
      else end += 1;
    }
    try {
      parts.push(JSON.parse(`"${html.slice(bodyStart, end)}"`) as string);
    } catch {
      // Dropped; see above.
    }
    from = end + 1;
  }
  return parts.join("");
}

/**
 * The JSON value that starts at `start`, found by bracket depth outside
 * strings. Null when it never closes.
 */
function balancedJson(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (inString) {
      if (char === 92 /* \ */) index += 1;
      else if (char === 34 /* " */) inString = false;
    } else if (char === 34) {
      inString = true;
    } else if (char === 123 /* { */ || char === 91 /* [ */) {
      depth += 1;
    } else if (char === 125 /* } */ || char === 93 /* ] */) {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every object that starts with `startPattern` and has `requiredKey` as its
 * own key, deduplicated on `id`. The payload repeats a record where more than
 * one component uses it, sometimes with nested objects replaced by `$`
 * references, so the longest copy wins.
 */
function extractObjects(payload: string, startPattern: RegExp, requiredKey: string, idKey = "id"): JsonObject[] {
  const byId = new Map<string, { text: string; value: JsonObject }>();
  const pattern = new RegExp(startPattern.source, "g");
  for (let match = pattern.exec(payload); match; match = pattern.exec(payload)) {
    const text = balancedJson(payload, match.index);
    if (!text) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    // Own key, not a substring: an outer object that merely CONTAINS a record
    // (a host row carrying its model) must not be read as one.
    const id = isObject(value) ? value[idKey] : undefined;
    if (!isObject(value) || !(requiredKey in value) || typeof id !== "string") continue;
    const previous = byId.get(id);
    if (!previous || text.length > previous.text.length) byId.set(id, { text, value });
  }
  return [...byId.values()].map((entry) => entry.value);
}

/** A finite number, else null. The payload writes absent values as `"$undefined"` or null. */
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value && !value.startsWith("$") ? value : null;
}

function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

function aaModel(record: JsonObject): ModelRegistryModel | null {
  const slug = str(record.slug);
  const name = str(record.name);
  if (!slug || !name) return null;
  return {
    slug,
    releaseSlug: str(field(record.release, "slug")) ?? slug,
    name,
    shortName: str(record.shortName),
    creator: str(field(record.creator, "name")),
    releaseDate: str(record.releaseDate),
    deprecated: record.deprecated === true,
    effort: str(field(record.effort, "slug")),
    reasoning: record.isReasoning === true,
    openWeights: record.isOpenWeights === true,
    contextWindow: num(record.contextWindowTokens),
    intelligenceIndex: num(record.intelligenceIndex),
    intelligenceIndexEstimated: record.intelligenceIndexIsEstimated === true,
    terminalBench40: num(record.terminalBench40),
    sciCode: num(record.scicode),
    longContextReasoning: num(record.lcr),
    humanitysLastExam: num(record.hle),
    gpqa: num(record.gpqa),
    ifBench: num(record.ifbench),
    costPerIndexTaskUsd: num(field(field(record.intelligenceIndexCostPerTask, "cost"), "total")),
    secondsPerIndexTask: num(record.intelligenceIndexTimePerTask),
    outputTokensPerSecond: num(field(record.timescaleData, "medianOutputSpeed")),
    // Seconds, on AA's "long" prompt workload, to the first streamed chunk.
    // For a reasoning model that does not stream its thinking, that includes
    // the whole hidden reasoning time: Claude Opus 5.5 at max effort reads
    // about 692 s here while Sonnet 5.5 at low reads about 1 s, and
    // `timeToFirstAnswerToken.input` carries the same number with
    // `.reasoning` at 0. Read it as "seconds until the user sees output".
    timeToFirstTokenSeconds: num(field(record.timescaleData, "medianTimeToFirstChunk")),
    price: {
      input: num(record.price1mInputTokens),
      output: num(record.price1mOutputTokens),
      cacheRead: num(record.cacheHitPrice),
      cacheWrite: num(record.cacheWritePrice),
    },
    ...present({
      profile: "record",
      evals: numbers({
        ...evalScores(record, RECORD_EVAL_KEYS),
        briefcaseElo: field(field(record.briefcaseBreakdown, "overall"), "elo"),
        briefcaseRubricPassRate: field(record.briefcaseBreakdown, "rubricPassRate"),
        omniscienceHallucinationRate: record.omniscienceHallucinationRate,
        opennessIndex: field(record.openness, "opennessIndex"),
      }),
      domains: numbers(isObject(record.capabilities) ? record.capabilities : {}),
      personality: numbers(isObject(field(record.personalityBench, "indexScores"))
        ? field(record.personalityBench, "indexScores") as JsonObject
        : {}),
      modalities: modalities(record),
      license: str(record.licenseName),
      licenseCategory: str(record.openSourceCategorization),
      parametersBillions: num(record.parameters),
      activeParametersBillions: num(record.inferenceParametersActiveBillions),
      sizeClass: str(record.sizeClass),
      knowledgeCutoff: str(record.knowledgeCutoffDate),
      timeToFirstAnswerTokenSeconds: num(field(record.timeToFirstAnswerToken, "total")),
      endToEndSeconds: num(field(record.endToEndResponseTime, "total")),
      outputTokensPerIndexTask: num(field(record.intelligenceIndexOutputTokensPerTask, "output")),
    }),
  };
}

/** `MODEL_REGISTRY_EVALS` key → the payload key, where the two differ only by name. */
const RECORD_EVAL_KEYS: Record<string, string> = {
  terminalBench21: "terminalBench21",
  terminalBenchHard: "terminalbenchHard",
  terminalBenchScience: "terminalBenchScience",
  critPt: "critpt",
  mmmuPro: "mmmuPro",
  apexAgents: "apexAgents",
  analystAgent: "analystAgent",
  tau2Bench: "tau2",
  tauBanking: "tauBanking",
  itBenchSre: "itBenchSre",
  harveyLab: "harveyLab",
  frontierCode: "frontierCode",
  enterpriseOpsGym: "enterpriseOpsGym",
  automationBench: "automationBenchPartialScore",
  gdpPdf: "gdpPdfAllPass",
  gdpval: "gdpvalNormalized",
  gdpvalElo: "gdpval",
  aa3dElo: "aa3dElo",
  mlcr: "mlcrOverall",
  omniscienceIndex: "omniscience",
  omniscienceAccuracy: "omniscienceAccuracy",
  aime25: "aime25",
  liveCodeBench: "livecodebench",
};

/** The leaderboard row spells two keys differently and has no full-record-only evals. */
const ROW_EVAL_KEYS: Record<string, string> = {
  terminalBench21: "terminalBench21",
  terminalBenchHard: "terminalbenchHard",
  critPt: "critpt",
  mmmuPro: "mmmuPro",
  apexAgents: "apexAgents",
  analystAgent: "analystAgent",
  tau2Bench: "tau2",
  tauBanking: "tauBanking",
  itBenchSre: "itbenchSre",
  gdpval: "gdpvalNormalized",
  omniscienceIndex: "omniscience",
  omniscienceAccuracy: "omniscienceAccuracy",
  liveCodeBench: "livecodebench",
};

function evalScores(source: JsonObject, keys: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(keys).map(([key, sourceKey]) => [key, source[sourceKey]]));
}

/** The finite numbers of `values`, or undefined when there are none. */
function numbers(values: Record<string, unknown>): Record<string, number> | undefined {
  const entries = Object.entries(values)
    .map(([key, value]) => [key, num(value)] as const)
    .filter((entry): entry is readonly [string, number] => entry[1] !== null);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** The fields of `values` that have a value: the profile leaves out what it lacks. */
function present<T extends Record<string, unknown>>(values: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== null && value !== undefined),
  ) as Partial<{ [K in keyof T]: NonNullable<T[K]> }>;
}

const MODALITIES: Array<[ModelRegistryModality, string]> = [
  ["text", "Text"],
  ["image", "Image"],
  ["speech", "Speech"],
  ["video", "Video"],
];

function modalities(record: JsonObject): ModelRegistryModel["modalities"] {
  if (typeof record.inputModalityText !== "boolean") return undefined;
  return {
    input: MODALITIES.filter(([, key]) => record[`inputModality${key}`] === true).map(([modality]) => modality),
    output: MODALITIES.filter(([, key]) => record[`outputModality${key}`] === true).map(([modality]) => modality),
  };
}

const AA_MODEL_START = /\{"id":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","slug":"/;
const AA_AGENT_START = /\{"id":"[0-9a-f]{32}","isDefault":/;

/** Every model variant on an Artificial Analysis model page, sorted by slug. */
export function parseArtificialAnalysisModels(html: string): ModelRegistryModel[] {
  return extractObjects(readRscPayload(html), AA_MODEL_START, "intelligenceIndexIsEstimated")
    .map(aaModel)
    .filter((model): model is ModelRegistryModel => model !== null)
    .sort((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0));
}

const AA_LEADERBOARD_ROW_START = /\{"slug":"[^"\\]+","name":"/;
const AA_VARIANT_INDEX_KEY = '"modelsAndReleases":';
const AA_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

/** A variant's family and release, from the leaderboard page's variant index. */
export type ArtificialAnalysisVariant = { releaseSlug: string; releaseDate: string | null; deprecated: boolean | null };

/**
 * Every variant Artificial Analysis lists, current and deprecated (706 on
 * 2026-10-20), with its family: the `modelsAndReleases` index the leaderboard
 * page embeds for its search box. Null when the page has none.
 */
export function parseArtificialAnalysisVariantIndex(html: string): Map<string, ArtificialAnalysisVariant> | null {
  const payload = readRscPayload(html);
  const at = payload.indexOf(AA_VARIANT_INDEX_KEY);
  if (at < 0) return null;
  const text = balancedJson(payload, at + AA_VARIANT_INDEX_KEY.length);
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
  const releases = new Map<string, JsonObject>();
  for (const release of Array.isArray(field(value, "releases")) ? field(value, "releases") as unknown[] : []) {
    const slug = str(field(release, "slug"));
    if (slug && isObject(release)) releases.set(slug, release);
  }
  const index = new Map<string, ArtificialAnalysisVariant>();
  for (const variant of Array.isArray(field(value, "models")) ? field(value, "models") as unknown[] : []) {
    const slug = str(field(variant, "slug"));
    const releaseSlug = str(field(variant, "releaseSlug"));
    if (!slug || !releaseSlug) continue;
    const release = releases.get(releaseSlug);
    index.set(slug, {
      releaseSlug,
      releaseDate: str(release?.releaseDate),
      deprecated: typeof release?.deprecated === "boolean" ? release.deprecated : null,
    });
  }
  return index.size ? index : null;
}

/**
 * The effort a leaderboard name ends with: `Claude Opus 5.5 (High, Default
 * Fallback)` is `high`. Only for a variant no full record ever named; on
 * 2026-10-20 this agreed with the records on 676 of 691 variants, and the 15
 * others have no effort word in the name at all (null, never a wrong level).
 */
function effortFromName(name: string): string | null {
  const last = /\(([^()]*)\)\s*$/.exec(name)?.[1];
  const word = last?.trim().split(/[\s,]/)[0]?.toLowerCase();
  return word && AA_EFFORTS.has(word) ? word : null;
}

function aaLeaderboardModel(
  row: JsonObject,
  variant: ArtificialAnalysisVariant | undefined,
  previous: ModelRegistryModel | undefined,
): ModelRegistryModel | null {
  const slug = str(row.slug);
  const name = str(row.name);
  if (!slug || !name) return null;
  const nonHallucination = num(row.omniscienceNonHallucination);
  // Evals the row does not publish keep their value from an earlier full record.
  const kept = Object.entries(previous?.evals ?? {})
    .filter(([key]) => !(key in ROW_EVAL_KEYS) && key !== "omniscienceHallucinationRate");
  return {
    ...previous,
    slug,
    releaseSlug: variant?.releaseSlug ?? previous?.releaseSlug ?? slug,
    name,
    shortName: str(row.shortName),
    creator: str(row.modelCreatorName) ?? previous?.creator ?? null,
    releaseDate: variant?.releaseDate ?? previous?.releaseDate ?? null,
    deprecated: row.deprecated === true,
    effort: previous ? previous.effort : effortFromName(name),
    reasoning: row.isReasoning === true,
    openWeights: row.isOpenWeights === true,
    contextWindow: num(row.contextWindowTokens),
    intelligenceIndex: num(row.intelligenceIndex),
    intelligenceIndexEstimated: row.intelligenceIndexIsEstimated === true,
    terminalBench40: num(row.terminalBench40),
    sciCode: num(row.scicode),
    longContextReasoning: num(row.lcr),
    humanitysLastExam: num(row.hle),
    gpqa: num(row.gpqa),
    ifBench: num(row.ifbench),
    costPerIndexTaskUsd: num(row.intelligenceIndexCostPerTask),
    // The row has no time per index task; an earlier record's figure stands.
    secondsPerIndexTask: previous?.secondsPerIndexTask ?? null,
    outputTokensPerSecond: num(row.medianOutputTokensPerSecond),
    timeToFirstTokenSeconds: num(row.medianTimeToFirstTokenSeconds),
    price: {
      input: num(row.price1mInputTokens),
      output: num(row.price1mOutputTokens),
      cacheRead: num(row.cacheHitPrice),
      cacheWrite: num(row.cacheWritePrice),
    },
    profile: "leaderboard",
    evals: numbers({
      ...Object.fromEntries(kept),
      ...evalScores(row, ROW_EVAL_KEYS),
      omniscienceHallucinationRate: nonHallucination === null ? null : 1 - nonHallucination,
    }),
    sizeClass: str(row.paramClass) ?? previous?.sizeClass,
    timeToFirstAnswerTokenSeconds: num(row.medianTimeToFirstAnswerTokenSeconds) ?? undefined,
    endToEndSeconds: num(row.medianEndToEndResponseTimeSeconds) ?? undefined,
  };
}

/**
 * Every row of `/leaderboards/models` (one per current variant), sorted by
 * slug. A row has no family, effort or release date: the family and date come
 * from the page's variant index, the effort from `previous` (the last
 * snapshot's same slug) or else the name, and the fields only a full record
 * has stay from `previous`.
 */
export function parseArtificialAnalysisLeaderboard(
  html: string,
  index: Map<string, ArtificialAnalysisVariant> | null,
  previous: readonly ModelRegistryModel[],
): ModelRegistryModel[] {
  const bySlug = new Map(previous.map((model) => [model.slug, model]));
  return extractObjects(readRscPayload(html), AA_LEADERBOARD_ROW_START, "modelCreatorName", "slug")
    .map((row) => aaLeaderboardModel(row, index?.get(String(row.slug)), bySlug.get(String(row.slug))))
    .filter((model): model is ModelRegistryModel => model !== null)
    .sort((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0));
}

/**
 * One model list from both model pages and the previous snapshot. A full
 * record wins over a leaderboard row of the same slug. A previous variant that
 * neither page has is carried (`profile: "carried"`, deprecated as its family
 * now is) while the variant index still lists it, and dropped once Artificial
 * Analysis no longer does. With no index, every previous variant is carried.
 */
export function mergeArtificialAnalysisModels(
  records: readonly ModelRegistryModel[],
  leaderboard: readonly ModelRegistryModel[],
  index: Map<string, ArtificialAnalysisVariant> | null,
  previous: readonly ModelRegistryModel[],
): ModelRegistryModel[] {
  const bySlug = new Map<string, ModelRegistryModel>();
  for (const model of leaderboard) bySlug.set(model.slug, model);
  for (const model of records) bySlug.set(model.slug, model);
  for (const model of previous) {
    if (bySlug.has(model.slug)) continue;
    const listed = index?.get(model.slug);
    if (index && !listed) continue;
    bySlug.set(model.slug, { ...model, deprecated: listed?.deprecated ?? model.deprecated, profile: "carried" });
  }
  return [...bySlug.values()].sort((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Speech leaderboards
// ---------------------------------------------------------------------------

const AA_MEDIA_ROW_START = /\{"id":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}","name":"/;
/** A key only a row of that leaderboard has as its own. */
const AA_MEDIA_ROW_KEY: Record<ModelRegistryMediaKind, string> = {
  "text-to-speech": "pricePer1mCharacters",
  "speech-to-text": "aaWerIndex",
  "speech-to-speech": "bbaScore",
};

function mediaScores(kind: ModelRegistryMediaKind, row: JsonObject): Record<string, unknown> {
  const performance = row.performance;
  switch (kind) {
    case "text-to-speech":
      return {
        qualityElo: field(row.model, "qualityElo"),
        pricePer1mCharacters: row.pricePer1mCharacters,
        charactersPerSecond: field(performance, "medianCharactersPerSecond"),
        generationSeconds: field(performance, "medianGenerationTimeSeconds"),
      };
    case "speech-to-text":
      return {
        werIndex: row.aaWerIndex,
        aaSttWer: row.aaSttDatasetWer,
        voxPopuliWer: row.voxpopuliCleanedWer,
        earnings22Wer: row.earnings22CleanedWer,
        pricePer1kMinutes: row.pricePer1kMinutes,
        speedFactor: field(performance, "medianSpeedFactor"),
      };
    case "speech-to-speech":
      return {
        qualityIndex: row.stsQualityIndex,
        bigBenchAudio: row.bbaScore,
        fullDuplexBench: row.fdbScore,
        tauVoice: row.tauVoiceAggScore,
        timeToFirstAudioSeconds: row.timeToFirstAudioSeconds,
        costPerHourInputAudio: row.costPerHourOfInputAudio,
        pricePerHourInput: row.pricePerHourInput,
        pricePerHourOutput: row.pricePerHourOutput,
      };
  }
}

/** Every row of one speech leaderboard page, sorted by model then id. `modelSlug` is set by `linkMediaRows`. */
export function parseArtificialAnalysisMedia(kind: ModelRegistryMediaKind, html: string): ModelRegistryMediaRow[] {
  return extractObjects(readRscPayload(html), AA_MEDIA_ROW_START, AA_MEDIA_ROW_KEY[kind])
    .map((row): ModelRegistryMediaRow | null => {
      const id = str(row.id);
      const model = str(field(row.model, "name"));
      if (!id || !model) return null;
      const openWeights = field(row.model, kind === "speech-to-speech" ? "openSource" : kind === "speech-to-text" ? "openWeights" : "isOpenWeights");
      return {
        kind,
        id,
        model,
        host: str(field(row.host, "name")),
        releaseDate: str(field(row.model, "releaseDate")),
        openWeights: typeof openWeights === "boolean" ? openWeights : null,
        modelSlug: null,
        scores: numbers(mediaScores(kind, row)) ?? {},
      };
    })
    .filter((row): row is ModelRegistryMediaRow => row !== null)
    .sort((left, right) => left.model.localeCompare(right.model) || (left.id < right.id ? -1 : 1));
}

/**
 * Links each speech row to the LLM variant whose name or short name is exactly
 * the row's model name. A name two variants share links to none: never a guess.
 */
export function linkMediaRows(rows: readonly ModelRegistryMediaRow[], models: readonly ModelRegistryModel[]): ModelRegistryMediaRow[] {
  const byName = new Map<string, string | null>();
  for (const model of models) {
    for (const label of new Set([model.name, model.shortName])) {
      if (!label) continue;
      const existing = byName.get(label);
      byName.set(label, existing === undefined || existing === model.slug ? model.slug : null);
    }
  }
  return rows.map((row) => ({ ...row, modelSlug: byName.get(row.model) ?? null }));
}// ---------------------------------------------------------------------------
// Coding Agent Index
// ---------------------------------------------------------------------------

function matchKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Name → slug over every record's `shortName` and `name`. A key two records
 * share maps to null: an ambiguous name is never guessed.
 */
function modelNameIndex(models: ModelRegistryModel[]): Map<string, string | null> {
  const index = new Map<string, string | null>();
  for (const model of models) {
    for (const label of [model.shortName, model.name]) {
      if (!label) continue;
      const key = matchKey(label);
      if (!key) continue;
      const existing = index.get(key);
      if (existing === undefined) index.set(key, model.slug);
      else if (existing !== model.slug) index.set(key, null);
    }
  }
  return index;
}

/**
 * The variant an agent row ran, or null.
 *
 * The row's model label and the model records name the same variant
 * differently: `Sonnet 5.5 (max)` against `Claude Sonnet 5.5 (max with
 * fallback)`, `GLM-5.3 ({'reasoning_effort': 'max'})` against `GLM-5.3 (max)`.
 * The label is normalized, then matched exactly (letters and digits only)
 * against each record's short and long name, with and without a `Claude `
 * prefix and a ` with fallback` effort suffix. Failing that, the row's own
 * `hostModelSlug` (`zai_glm-5-3`) names a record exactly once the host prefix
 * is dropped. Anything else is null.
 */
function agentModelSlug(
  modelLabel: string,
  hostModelSlug: string | null,
  index: Map<string, string | null>,
  slugs: Set<string>,
): string | null {
  // The effort dict repeats an effort the label may already name
  // (`GPT-6 Luna (max) ({'reasoning_effort': 'max'})`); it only stands in for
  // one when the label has none (`GLM-5.3 ({...})`).
  const label = modelLabel
    .replace(/\s*\(\{[^)]*?:\s*'([^']+)'\s*\}\)/g, (_match, effort: string, offset: number, whole: string) =>
      /\)\s*$/.test(whole.slice(0, offset)) ? "" : ` (${effort})`)
    .replace(/\s*\(with fallback\)/gi, "")
    .trim();
  const candidates: string[] = [];
  for (const base of [label, `Claude ${label}`]) {
    candidates.push(base, base.replace(/\(([^()]+)\)\s*$/, "($1 with fallback)"));
  }
  for (const candidate of candidates) {
    const slug = index.get(matchKey(candidate));
    if (slug) return slug;
  }
  const hostSlug = hostModelSlug?.includes("_") ? hostModelSlug.slice(hostModelSlug.indexOf("_") + 1) : null;
  return hostSlug && slugs.has(hostSlug) ? hostSlug : null;
}

function aaAgentRow(
  row: JsonObject,
  index: Map<string, string | null>,
  slugs: Set<string>,
): ModelRegistryAgentRow | null {
  const id = str(row.id);
  const agent = str(field(row.display, "agent")) ?? str(row.agentName);
  const label = str(row.displayLabel);
  if (!id || !agent || !label) return null;
  // `displayLabel` is "<agent> - <model>" and keeps the effort dict that
  // `display.model` sometimes drops; prefer it for the model half.
  const prefix = `${agent} - `;
  const modelLabel = label.startsWith(prefix) ? label.slice(prefix.length) : str(field(row.display, "model")) ?? label;
  const pair = /\s\+\s/.test(modelLabel);
  const mean = field(row, "mean");
  const wallSeconds = num(field(mean, "agentWallTimeSec"));
  return {
    id,
    agent,
    label,
    modelSlug: pair ? null : agentModelSlug(modelLabel, str(row.hostModelSlug), index, slugs),
    pair,
    score: num(field(mean, "reward")) ?? num(row.indexScore),
    evals: (Array.isArray(row.evals) ? row.evals : [])
      .filter(isObject)
      .map((entry) => ({ name: str(entry.datasetIndexName) ?? "", score: num(field(entry.mean, "reward")) }))
      .filter((entry) => entry.name),
    costUsdPerTask: num(field(mean, "costUsd")),
    minutesPerTask: wallSeconds === null ? null : wallSeconds / 60,
    stepsPerTask: num(field(mean, "steps")),
    cacheHitRate: num(field(mean, "cacheHitRate")),
    tokensPerTask: num(field(mean, "totalTokens")),
  };
}

/**
 * Every Coding Agent Index row on the coding-agents page, each mapped to the
 * model variant it ran when the name says so exactly (see `agentModelSlug`).
 * Sorted by score, best first, then id.
 */
export function parseArtificialAnalysisAgents(html: string, models: ModelRegistryModel[]): ModelRegistryAgentRow[] {
  const index = modelNameIndex(models);
  const slugs = new Set(models.map((model) => model.slug));
  return extractObjects(readRscPayload(html), AA_AGENT_START, "agentName")
    .map((row) => aaAgentRow(row, index, slugs))
    .filter((row): row is ModelRegistryAgentRow => row !== null)
    .sort((left, right) => (right.score ?? -1) - (left.score ?? -1) || (left.id < right.id ? -1 : 1));
}

// ---------------------------------------------------------------------------
// models.dev prices
// ---------------------------------------------------------------------------

function modelsDevPrice(cost: JsonObject): ModelRegistryPrice {
  const price: ModelRegistryPrice = {
    input: num(cost.input),
    output: num(cost.output),
    cacheRead: num(cost.cache_read),
    cacheWrite: num(cost.cache_write),
  };
  // `context_over_200k` is models.dev's older spelling of the first context
  // tier and repeats it; only `tiers` is read.
  const tiers = (Array.isArray(cost.tiers) ? cost.tiers : [])
    .filter(isObject)
    .filter((tier) => field(tier.tier, "type") === "context" && num(field(tier.tier, "size")) !== null)
    .map((tier) => ({
      aboveContextTokens: num(field(tier.tier, "size"))!,
      input: num(tier.input),
      output: num(tier.output),
      cacheRead: num(tier.cache_read),
      cacheWrite: num(tier.cache_write),
    }))
    .sort((left, right) => left.aboveContextTokens - right.aboveContextTokens);
  if (tiers.length) price.tiers = tiers;
  return price;
}

/**
 * Prices by channel, then by the channel's own model id, for every channel in
 * `MODEL_REGISTRY_PRICE_CHANNELS` that models.dev lists. A channel models.dev
 * dropped is absent from the result; the caller keeps its previous prices.
 */
export function parseModelsDevPrices(apiJson: unknown): Record<string, Record<string, ModelRegistryPrice>> {
  const prices: Record<string, Record<string, ModelRegistryPrice>> = {};
  if (!isObject(apiJson)) return prices;
  for (const channel of MODEL_REGISTRY_PRICE_CHANNELS) {
    const models = field(apiJson[channel], "models");
    if (!isObject(models)) continue;
    const channelPrices: Record<string, ModelRegistryPrice> = {};
    for (const id of Object.keys(models).sort()) {
      const cost = field(models[id], "cost");
      if (isObject(cost)) channelPrices[id] = modelsDevPrice(cost);
    }
    if (Object.keys(channelPrices).length) prices[channel] = channelPrices;
  }
  return prices;
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

export type ModelRegistryRefreshOptions = {
  now?: () => number;
  fetchImpl?: typeof fetch;
};

export type ModelRegistryRefreshResult =
  | { stored: true; bytes: number; models: number; agents: number; media: number; sources: ModelRegistrySnapshot["sources"] }
  | { stored: false; reason: string; sources?: ModelRegistrySnapshot["sources"] };

class SourceError extends Error {}

async function fetchText(fetchImpl: typeof fetch, url: string, accept: string): Promise<string> {
  // No `redirect: "error"`: the Workers runtime throws on it.
  const response = await fetchImpl(url, {
    headers: { "user-agent": MODEL_REGISTRY_USER_AGENT, accept },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new SourceError(`http_${response.status}`);
  }
  return response.text();
}

function errorText(error: unknown): string {
  const text = error instanceof SourceError
    ? error.message
    : error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error);
  return text.slice(0, 200);
}

export async function readNewestSnapshot(db: D1Database): Promise<ModelRegistrySnapshot | null> {
  const row = await db
    .prepare("select body from model_registry_snapshots order by id desc limit 1")
    .first<{ body: string }>();
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.body) as ModelRegistrySnapshot;
    return parsed.schemaVersion === MODEL_REGISTRY_SCHEMA_VERSION ? parsed : null;
  } catch {
    return null;
  }
}

function failedStatus(previous: ModelRegistrySourceStatus | undefined, error: unknown): ModelRegistrySourceStatus {
  // `fetchedAt` stays the age of the data actually served.
  return { fetchedAt: previous?.fetchedAt ?? null, ok: false, error: errorText(error) };
}

/**
 * Builds a new snapshot from both sources and stores it. No gating here: the
 * cron calls `runModelRegistryCron`, which decides whether a refresh is due
 * and holds the claim.
 *
 * Stores nothing, and says why, when the result would have no models: the
 * previous snapshot keeps serving instead.
 */
export async function refreshModelRegistry(
  env: ModelRegistryEnv,
  options: ModelRegistryRefreshOptions = {},
): Promise<ModelRegistryRefreshResult> {
  const db = env.DB;
  if (!db) return { stored: false, reason: "no_database" };
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const previous = await readNewestSnapshot(db);

  const previousModels = previous?.models ?? [];
  let models = previousModels;
  let agents = previous?.agents ?? [];
  let artificialAnalysis: ModelRegistrySourceStatus;
  // Every Artificial Analysis page that failed, as `<page>: <reason>`.
  const problems: string[] = [];
  const page = async (label: string, url: string): Promise<string | null> => {
    try {
      return await fetchText(fetchImpl, url, "text/html");
    } catch (error) {
      problems.push(`${label}: ${errorText(error)}`);
      return null;
    }
  };
  const leaderboardHtml = await page("leaderboard", AA_LEADERBOARD_URL);
  const recordsHtml = await page("records", AA_MODELS_URL);
  const index = leaderboardHtml ? parseArtificialAnalysisVariantIndex(leaderboardHtml) : null;
  const leaderboard = leaderboardHtml ? parseArtificialAnalysisLeaderboard(leaderboardHtml, index, previousModels) : [];
  const records = recordsHtml ? parseArtificialAnalysisModels(recordsHtml) : [];
  if (leaderboardHtml && !leaderboard.length) problems.push("leaderboard: rows_none");
  if (leaderboardHtml && !index) problems.push("leaderboard: index_none");
  if (recordsHtml && !records.length) problems.push("records: records_none");
  const freshCount = new Set([...leaderboard, ...records].map((model) => model.slug)).size;
  const aaFresh = freshCount >= MIN_AA_MODELS;
  if (aaFresh) {
    models = mergeArtificialAnalysisModels(records, leaderboard, index, previousModels);
    const fetchedAt = new Date(now()).toISOString();
    // The agents page is a separate part of the same source. When only it
    // fails, the new models are kept and the previous rows stay.
    try {
      const parsedAgents = parseArtificialAnalysisAgents(
        await fetchText(fetchImpl, AA_CODING_AGENTS_URL, "text/html"),
        models,
      );
      if (!parsedAgents.length) throw new SourceError("agents_none");
      agents = parsedAgents;
    } catch (error) {
      problems.push(`agents: ${errorText(error)}`);
    }
    artificialAnalysis = problems.length
      ? { fetchedAt, ok: false, error: problems.join("; ").slice(0, 200) }
      : { fetchedAt, ok: true };
  } else {
    artificialAnalysis = failedStatus(
      previous?.sources.artificialAnalysis,
      [...problems, `models_too_few:${freshCount}`].join("; "),
    );
  }

  // The speech leaderboards, only while the site answers at all. Each kind
  // that fails keeps its previous rows.
  let media = previous?.media ?? [];
  let mediaStatus: ModelRegistrySourceStatus;
  if (leaderboardHtml || recordsHtml) {
    const mediaProblems: string[] = [];
    for (const kind of Object.keys(AA_MEDIA_URLS) as ModelRegistryMediaKind[]) {
      try {
        const rows = parseArtificialAnalysisMedia(kind, await fetchText(fetchImpl, AA_MEDIA_URLS[kind], "text/html"));
        if (!rows.length) throw new SourceError("rows_none");
        media = [...media.filter((row) => row.kind !== kind), ...rows];
      } catch (error) {
        mediaProblems.push(`${kind}: ${errorText(error)}`);
      }
    }
    const fetchedAt = mediaProblems.length === Object.keys(AA_MEDIA_URLS).length
      ? previous?.sources.media?.fetchedAt ?? null
      : new Date(now()).toISOString();
    mediaStatus = mediaProblems.length ? { fetchedAt, ok: false, error: mediaProblems.join("; ").slice(0, 200) } : { fetchedAt, ok: true };
  } else {
    mediaStatus = failedStatus(previous?.sources.media, "skipped: the model pages failed");
  }
  // Relinked on every refresh: the model list may have changed.
  media = linkMediaRows(media, models);

  let prices = previous?.prices ?? {};
  let modelsDev: ModelRegistrySourceStatus;
  try {
    const parsed = parseModelsDevPrices(JSON.parse(await fetchText(fetchImpl, MODELS_DEV_URL, "application/json")));
    if (!Object.keys(parsed).length) throw new SourceError("prices_none");
    // A channel models.dev stopped listing keeps its previous prices.
    prices = { ...prices, ...parsed };
    modelsDev = { fetchedAt: new Date(now()).toISOString(), ok: true };
  } catch (error) {
    modelsDev = failedStatus(previous?.sources.modelsDev, error);
  }

  const sources = { artificialAnalysis, modelsDev, media: mediaStatus };
  if (!models.length) return { stored: false, reason: "no_models", sources };
  if (!aaFresh && !modelsDev.ok) return { stored: false, reason: "all_sources_failed", sources };

  const generatedAtMs = now();
  const snapshot: ModelRegistrySnapshot = {
    schemaVersion: MODEL_REGISTRY_SCHEMA_VERSION,
    generatedAt: new Date(generatedAtMs).toISOString(),
    attribution: MODEL_REGISTRY_AA_ATTRIBUTION,
    sources,
    models,
    agents,
    media,
    prices,
  };
  const body = JSON.stringify(snapshot);
  const bytes = encoder.encode(body).byteLength;
  if (bytes > MAX_MODEL_REGISTRY_BODY_BYTES) return { stored: false, reason: `too_large:${bytes}`, sources };
  const etag = `"${(await sha256Hex(body)).slice(0, 32)}"`;
  // One batch: the insert and the pruning land together or not at all.
  await db.batch([
    db.prepare("insert into model_registry_snapshots (generated_at, body, bytes, etag) values (?, ?, ?, ?)")
      .bind(generatedAtMs, body, bytes, etag),
    db.prepare(
      "delete from model_registry_snapshots where id not in (select id from model_registry_snapshots order by id desc limit ?)",
    ).bind(MODEL_REGISTRY_KEEP_SNAPSHOTS),
  ]);
  return { stored: true, bytes, models: models.length, agents: agents.length, media: media.length, sources };
}

export type ModelRegistryCronResult =
  | { ran: false; reason: "disabled" | "no_database" | "fresh" | "claimed" }
  | { ran: true; result: ModelRegistryRefreshResult };

/**
 * The cron's entry point, called every minute. Refreshes only when the newest
 * snapshot is a day old, never while another tick holds the claim, and not
 * again for a growing retry wait after a refresh that stored nothing (ten
 * minutes, doubling up to the daily interval). A tick that has nothing to do
 * costs one indexed read.
 *
 * The claim row doubles as the retry wait: a failed refresh leaves its claim in
 * place until the wait is over, a stored one releases it at once and resets the
 * failure count.
 */
export async function runModelRegistryCron(
  env: ModelRegistryEnv,
  options: ModelRegistryRefreshOptions = {},
): Promise<ModelRegistryCronResult> {
  if (env.MODEL_REGISTRY_REFRESH?.trim() === "0") return { ran: false, reason: "disabled" };
  const db = env.DB;
  if (!db) return { ran: false, reason: "no_database" };
  const now = options.now ?? Date.now;
  const nowMs = now();
  const newest = await db
    .prepare("select generated_at from model_registry_snapshots order by id desc limit 1")
    .first<{ generated_at: number }>();
  if (newest && nowMs - Number(newest.generated_at) < MODEL_REGISTRY_REFRESH_INTERVAL_MS) {
    return { ran: false, reason: "fresh" };
  }
  // Check and take in one statement: the upsert only overwrites a claim that
  // has run out, so of two ticks racing here exactly one sees a change.
  const claim = await db
    .prepare(
      "insert into model_registry_refresh_claim (id, claimed_at, expires_at) values (1, ?, ?) "
        + "on conflict (id) do update set claimed_at = excluded.claimed_at, expires_at = excluded.expires_at "
        + "where model_registry_refresh_claim.expires_at <= ?",
    )
    .bind(nowMs, nowMs + MODEL_REGISTRY_CLAIM_TTL_MS, nowMs)
    .run();
  if (!claim.meta.changes) return { ran: false, reason: "claimed" };
  const claimRow = await db
    .prepare("select failures from model_registry_refresh_claim where id = 1")
    .first<{ failures: number }>();
  const priorFailures = Math.max(0, Number(claimRow?.failures ?? 0));

  const startedAt = Date.now();
  let result: ModelRegistryRefreshResult;
  try {
    result = await refreshModelRegistry(env, options);
  } catch (error) {
    result = { stored: false, reason: `error: ${errorText(error)}` };
  }
  // Release, or hold until the backoff is over. Only this tick's claim. The
  // wait doubles with each consecutive failure, capped at the daily interval,
  // so a source that blocks the Worker is not refetched every ten minutes
  // forever. A stored snapshot clears the count.
  const retryWaitMs = result.stored
    ? 0
    : Math.min(MODEL_REGISTRY_REFRESH_INTERVAL_MS, MODEL_REGISTRY_RETRY_AFTER_MS * 2 ** priorFailures);
  await db
    .prepare("update model_registry_refresh_claim set expires_at = ?, failures = ? where id = 1 and claimed_at = ?")
    .bind(result.stored ? now() : now() + retryWaitMs, result.stored ? 0 : priorFailures + 1, nowMs)
    .run();
  logModelRegistryRefresh({
    stored: result.stored,
    reason: result.stored ? undefined : result.reason,
    bytes: result.stored ? result.bytes : 0,
    models: result.stored ? result.models : 0,
    agents: result.stored ? result.agents : 0,
    media: result.stored ? result.media : 0,
    artificialAnalysisError: result.sources?.artificialAnalysis.error,
    mediaError: result.sources?.media?.error,
    modelsDevError: result.sources?.modelsDev.error,
    durationMs: Date.now() - startedAt,
  });
  return { ran: true, result };
}

// ---------------------------------------------------------------------------
// GET /router/registry
// ---------------------------------------------------------------------------

const CACHE_CONTROL = "private, max-age=3600";

function json(value: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

/** True when `If-None-Match` names `etag` (weak or strong) or is `*`. */
function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((candidate) => {
    const tag = candidate.trim();
    return tag === "*" || tag.replace(/^W\//, "") === etag;
  });
}

/**
 * `GET`/`HEAD /router/registry`: the newest snapshot, for a signed-in account.
 *
 * - `401 {error: <reason>}` without a valid account bearer; `503` when this
 *   Worker cannot verify tokens at all (same split as the account routes).
 * - `200` with the snapshot, an `ETag` and `Cache-Control: private,
 *   max-age=3600`; `304` when `If-None-Match` names the current ETag. A 304
 *   reads only the ETag, never the body.
 * - `503 model_registry_unavailable` before the first snapshot exists, with no
 *   D1 binding, or when D1 refuses the read.
 * - `405` for any other method.
 *
 * No CORS headers: only the ADE brain calls this, never a browser.
 */
export async function handleModelRegistryRequest(request: Request, env: ModelRegistryEnv): Promise<Response> {
  const startedAt = performance.now();
  const finish = (response: Response, reason?: string): Response => {
    logModelRegistryRequest({
      method: request.method,
      status: response.status,
      reason,
      durationMs: performance.now() - startedAt,
    });
    return response;
  };

  if (request.method !== "GET" && request.method !== "HEAD") {
    return finish(json({ error: MODEL_REGISTRY_ERRORS.methodNotAllowed }, 405, { allow: "GET, HEAD" }), "method_not_allowed");
  }
  const authentication = await authenticate(request, env);
  if (!authentication.ok) {
    const status = authentication.reason === "authentication unavailable" ? 503 : 401;
    return finish(json({ error: authentication.reason }, status), authentication.reason);
  }
  // A computer removed from the account (its key in `X-ADE-Machine-Key`) is signed out here too.
  const signedOut = env.DB ? await refuseSignedOutMachine(request, authentication.userId, { DB: env.DB }) : null;
  if (signedOut) return finish(signedOut, "machine_signed_out");
  const db = env.DB;
  if (!db) return finish(json({ error: MODEL_REGISTRY_ERRORS.unavailable }, 503), "no_database");
  try {
    const newest = await db
      .prepare("select id, etag from model_registry_snapshots order by id desc limit 1")
      .first<{ id: number; etag: string }>();
    if (!newest) return finish(json({ error: MODEL_REGISTRY_ERRORS.unavailable }, 503), "no_snapshot");
    const headers = { etag: newest.etag, "cache-control": CACHE_CONTROL };
    if (matchesEtag(request.headers.get("if-none-match"), newest.etag)) {
      return finish(new Response(null, { status: 304, headers }));
    }
    if (request.method === "HEAD") {
      return finish(new Response(null, { status: 200, headers: { "content-type": "application/json", ...headers } }));
    }
    const row = await db
      .prepare("select body from model_registry_snapshots where id = ?")
      .bind(newest.id)
      .first<{ body: string }>();
    // Pruned between the two reads: the next request sees the newer row.
    if (!row) return finish(json({ error: MODEL_REGISTRY_ERRORS.unavailable }, 503), "no_snapshot");
    return finish(new Response(row.body, { status: 200, headers: { "content-type": "application/json", ...headers } }));
  } catch {
    return finish(json({ error: MODEL_REGISTRY_ERRORS.unavailable }, 503), "database_error");
  }
}
