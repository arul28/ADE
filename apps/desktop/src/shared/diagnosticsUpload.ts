import {
  DEFAULT_ADE_ACCOUNT_DIRECTORY_URL,
  resolveTrustedAccountDirectoryBaseUrl,
} from "./accountDirectory";
import type { DiagnosticsManualSendResult } from "./types/diagnostics";
import { BRAND } from "./brand";

/**
 * "Send to ADE": posts an already-redacted diagnostic report to the account
 * directory Worker's `POST /diagnostics/upload`.
 *
 * ONE home for the upload, shared by every surface that offers it — the desktop
 * main process (Settings and every "Report this error to ADE…" dialog send
 * through it) and
 * `ade report-issue --send`. It lives under `apps/desktop/src/shared` because
 * that is the only directory both can import, and the renderer reads its
 * failure copy from here too. The renderer never uploads itself: its CSP's
 * `connect-src` does not include the account directory.
 *
 * Deliberately free of Node built-ins and of `import.meta`, so the identical
 * module loads in the renderer bundle, in the main process, and in the CLI.
 * Plain `fetch` with no platform branches: Windows behaves exactly as macOS.
 *
 * Everything private is stripped by `redactDiagnosticText` before a report
 * exists at all, so this module deliberately does nothing to the text: it posts
 * the exact bytes the user could have pasted themselves. Any transformation
 * here would mean the thing that was sent is not the thing that was shown,
 * and the report dialog shows the person this exact text before it sends.
 *
 * Surface-specific concerns stay with their surface: the CLI reads an account
 * token out of the machine's credential store in `sendDiagnosticReport`, and
 * the desktop main process sends none, so desktop uploads are anonymous.
 */

export const DIAGNOSTICS_UPLOAD_PATH = "/diagnostics/upload";

/**
 * Mirror of `MAX_DIAGNOSTIC_REPORT_BYTES` in `apps/account-directory/src/diagnostics.ts`.
 *
 * Same number, deliberately measured against a different thing on each side —
 * and they still agree. The Worker has to bound the bytes as they arrive, before
 * anything is parsed, so its cap is on the WHOLE request body; this side knows
 * what it is about to send, so it weighs the serialized body too rather than the
 * report inside it. Checking only the report would pass a report sitting exactly
 * at the cap and then have the `{"report":...}` envelope and its escaping push
 * the request over on the wire — a 413 a round-trip later for something that was
 * knowable here.
 */
export const MAX_DIAGNOSTIC_UPLOAD_BYTES = 512 * 1024;

/**
 * Mirror of `MAX_DIAGNOSTIC_UPLOADS_PER_DAY` in the Worker: the reports one
 * sender may send in a day. The desktop's manual budget
 * (`MAX_MANUAL_DIAGNOSTICS_PER_WINDOW`) and the web client's Report issue both
 * hold to it, so neither refuses a report the server would have taken.
 */
export const MAX_DIAGNOSTIC_REPORTS_PER_DAY = 5;

const DEFAULT_UPLOAD_TIMEOUT_MS = 20_000;

/**
 * Why a send failed, in terms a UI can turn into one short sentence. Never a
 * server string: the caller is a user who already hit one failure, and a raw
 * status line is not an improvement on "couldn't send".
 */
export type DiagnosticUploadFailure =
  | "too_large"
  /** THIS caller has stored its allowance of reports today. */
  | "rate_limited"
  /** Nothing to do with this caller: the fleet's day is spent, or the route is down. */
  | "unavailable"
  | "rejected"
  | "network";

/**
 * The fleet-wide 429's body, mirrored from `apps/account-directory/src/diagnostics.ts`.
 *
 * The route answers two DISTINCT 429s on purpose — one about the caller's own
 * quota, one about the whole fleet's daily ceiling — because only the first is
 * something the caller can do anything about. Telling someone "you have sent
 * several today" when in fact ADE stopped taking reports from everyone is a
 * lie, and the wire already carries enough to avoid it.
 *
 * A literal rather than an import: the Worker is a separate deploy unit and this
 * module is loaded by the renderer, main and the CLI. Change one, change both.
 */
const FLEET_BUDGET_EXHAUSTED_ERROR = "daily diagnostics budget exhausted";

export type DiagnosticUploadResult =
  | { ok: true; id: string; reference: string }
  | {
      ok: false;
      reason: DiagnosticUploadFailure;
      /** The HTTP status of a non-2xx answer, for the log only. */
      httpStatus?: number;
      /**
       * A short, bounded hint for the log only (the server's JSON `error`, the
       * status text, `timeout`, or a network error code). Never a header, a
       * token or a raw body, and never shown to the user.
       */
      errorDetail?: string;
    };

const MAX_ERROR_DETAIL_CHARS = 160;

/** Single line, printable, at most 160 characters; empty when nothing is left. */
function boundedErrorDetail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, MAX_ERROR_DETAIL_CHARS) : undefined;
}

/** The JSON body's `error` string when there is one, else the status text. Never the body itself. */
function errorDetailFromBody(bodyText: string, statusText: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const detail = boundedErrorDetail((parsed as Record<string, unknown>).error);
      if (detail) return detail;
    }
  } catch {
    // Not JSON (an HTML error page, an empty body): fall back to the status text.
  }
  return boundedErrorDetail(statusText);
}

async function readBodyText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function rejectedHttp(
  reason: DiagnosticUploadFailure,
  response: Response,
  bodyText: string,
): Extract<DiagnosticUploadResult, { ok: false }> {
  const errorDetail = errorDetailFromBody(bodyText, response.statusText);
  return { ok: false, reason, httpStatus: response.status, ...(errorDetail ? { errorDetail } : {}) };
}

/**
 * Where DESKTOP uploads go.
 *
 * The desktop's own account origin is resolved in the main process by the
 * account bridge, which the renderer cannot reach, so the base is derived here
 * from the same two sources that bridge uses: an explicit override, else ADE's
 * hosted directory. A malformed override falls back to the default rather than
 * silently posting a report somewhere else.
 *
 * The CLI does NOT go through this: it already resolves the directory origin
 * the way the brain does (project secret, machine override, else the official
 * URL for the issuer) and hands the result to `uploadDiagnosticReport`. Passing
 * it through here as well would silently redirect a self-hosted machine's
 * report — and its account token — to ADE's directory instead.
 */
export function resolveDiagnosticsUploadBaseUrl(override?: string | null): string {
  return resolveTrustedAccountDirectoryBaseUrl(override) ?? DEFAULT_ADE_ACCOUNT_DIRECTORY_URL;
}

export function diagnosticsUploadUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}${DIAGNOSTICS_UPLOAD_PATH}`;
}

/**
 * The short handle a user reads back to support. Full uuids are unreadable over
 * a phone call and the prefix is enough to find the object.
 */
export function diagnosticReference(id: string): string {
  return id.trim().slice(0, 8);
}

export type DiagnosticUploadRequest = {
  /** The redacted report, byte-for-byte as the user sees it. */
  report: string;
  installId?: string | null;
  appVersion?: string | null;
  /**
   * `machine_id` (`machineTelemetryId.ts`), stored as the object's metadata so
   * a report can be found from a Sentry event or a PostHog machine. 16 hex
   * characters; anything else is dropped here.
   */
  machineId?: string | null;
  /**
   * Clerk access token, when a caller has one. `ade report-issue --send` reads
   * the machine's credential store and does send one; the desktop does not and
   * uploads anonymously against the install id the report already carries.
   */
  token?: string | null;
  /** Already resolved by the caller; see `resolveDiagnosticsUploadBaseUrl`. */
  baseUrl: string;
  /**
   * True when ADE decided to send this, rather than a person pressing a button.
   *
   * The route stores it so the two populations stay separable: an automatic
   * report is one nobody chose to file, and reading them as if a user had
   * would badly misread which failures people actually care about.
   */
  auto?: boolean;
  /**
   * The failure that triggered an automatic send — a short code such as
   * `brain_crash_looping`, never text. Shape is `/^[a-z][a-z0-9_-]{0,47}$/`;
   * anything else is dropped here rather than sent for the Worker to refuse.
   */
  failureCode?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Mirror of the account directory route's `failureCode` shape.
 *
 * Exported because the auto-send ledger has to reject a code BEFORE it spends
 * one of the day's three sends on a request this uploader would then strip. The
 * Worker keeps its own copy (`apps/account-directory/src/diagnostics.ts`) on
 * purpose — it is a separate deploy unit and must not import from the app — but
 * inside this process there is exactly one.
 */
export const FAILURE_CODE_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

export async function uploadDiagnosticReport(
  request: DiagnosticUploadRequest,
): Promise<DiagnosticUploadResult> {
  const report = request.report;
  if (!report.trim()) return { ok: false, reason: "rejected" };

  const failureCode = request.failureCode?.trim() ?? "";
  const body = JSON.stringify({
    report,
    ...(request.installId ? { installId: request.installId } : {}),
    ...(request.appVersion ? { appVersion: request.appVersion } : {}),
    ...(request.machineId && /^[0-9a-f]{16}$/.test(request.machineId) ? { machineId: request.machineId } : {}),
    ...(request.auto ? { auto: true } : {}),
    ...(FAILURE_CODE_PATTERN.test(failureCode) ? { failureCode } : {}),
  });
  // Checked here as well as on the Worker so an oversized report fails without
  // spending one of the user's few daily uploads on a doomed request. The exact
  // bytes that would go on the wire, so this side never sends something the
  // Worker's identical cap would refuse.
  if (new TextEncoder().encode(body).byteLength > MAX_DIAGNOSTIC_UPLOAD_BYTES) {
    return { ok: false, reason: "too_large" };
  }

  const send = request.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS);
  // Held through the body read too: an answer whose body stalls ends at the
  // same deadline instead of holding the caller's one upload slot forever.
  try {
    let response: Response;
    try {
      response = await send(
        diagnosticsUploadUrl(request.baseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
          },
          body,
          signal: controller.signal,
        },
      );
    } catch (error) {
      const errorDetail = error instanceof Error && error.name === "AbortError"
        ? "timeout"
        : boundedErrorDetail((error as { code?: unknown } | null)?.code)
          ?? boundedErrorDetail((error as { message?: unknown } | null)?.message);
      return { ok: false, reason: "network", ...(errorDetail ? { errorDetail } : {}) };
    }
    return await uploadOutcome(response);
  } finally {
    clearTimeout(timer);
  }
}

/** What the Worker's answer means, read within the upload's deadline. */
async function uploadOutcome(response: Response): Promise<DiagnosticUploadResult> {
  if (response.status === 413) return { ok: false, reason: "too_large", httpStatus: 413 };
  if (response.status === 429) {
    // Which 429 is it? A body we cannot read falls back to the caller-scoped
    // reading, which is what this returned before there were two of them —
    // the conservative answer, since it only ever asks the user to wait.
    const body = await readBodyText(response);
    return rejectedHttp(
      body.includes(FLEET_BUDGET_EXHAUSTED_ERROR) ? "unavailable" : "rate_limited",
      response,
      body,
    );
  }
  if (response.status === 503) return rejectedHttp("unavailable", response, await readBodyText(response));
  if (!response.ok) return rejectedHttp("rejected", response, await readBodyText(response));

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: "rejected" };
  }
  const id = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).id
    : null;
  if (typeof id !== "string" || !id.trim()) return { ok: false, reason: "rejected" };
  return { ok: true, id: id.trim(), reference: diagnosticReference(id) };
}

/**
 * One short sentence per manual-send outcome, and never a status code. Shared
 * by Settings' "Send a report to ADE" and every error screen's "Report this
 * error to ADE…" dialog.
 * On desktop both send through the main process; the web client sends its
 * Report issue as Sentry User Feedback and answers in the same shape.
 *
 * The two refusals a person can act on differently are deliberately worded
 * differently: `rate_limited` is the account directory saying THIS computer has
 * stored its allowance today, `unavailable` is it saying it is not taking
 * reports from anyone right now. The route answers those as two distinct 429
 * bodies precisely so a client can tell them apart, and telling someone to come
 * back tomorrow when the truth is "ADE is full" would waste their time.
 *
 * The CLI words its own line differently (`describeDiagnosticUpload` in
 * `apps/ade-cli/src/commands/reportIssue.ts`) because it prints a terminal line
 * rather than a sentence under a button.
 */
export function describeManualSendFailure(result: Extract<DiagnosticsManualSendResult, { ok: false }>): string {
  switch (result.reason) {
    case "local_limit":
      return `You've already sent ${result.limit ?? 5} reports from this computer today. Try again tomorrow.`;
    case "rate_limited":
      return "You've already sent several reports today. Try again tomorrow.";
    case "unavailable":
      return `${BRAND.NAME} isn't accepting reports right now. Try again later.`;
    case "too_large":
      // Two situations, and only one of them leaves the user something to do.
      // The local copy is written before the upload is attempted, so it usually
      // exists — but when it could not be written the main process answers
      // without a path, and telling someone to open a file that is not there
      // sends them looking for it. The offer is made only when it is real.
      return result.reportPath
        ? "This report is too big to send. A copy is saved on this computer."
        : `This report is too big to send, and ${BRAND.NAME} couldn't save a copy on this computer.`;
    case "expired":
      return `This report is out of date. ${BRAND.NAME} made a new one. Check it, then press Send again.`;
    default:
      // `failed` covers more than the network (the bridge threw, the service
      // is absent, a send was already running), so the sentence does not
      // guess at a cause. The retry is the surface's own (a "Try again" link,
      // or Settings' send button).
      return `${BRAND.NAME} couldn't send the report.`;
  }
}
