import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ADE_ACCOUNT_DIRECTORY_URL } from "./accountDirectory";
import {
  diagnosticsUploadUrl,
  MAX_DIAGNOSTIC_UPLOAD_BYTES,
  resolveDiagnosticsUploadBaseUrl,
  uploadDiagnosticReport,
} from "./diagnosticsUpload";

const REPORT = "# ADE diagnostic report\n\n- surface: brain_repair\n- note: already redacted\n";
const BASE_URL = "https://directory.example";

function capture(response: Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function ok(id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"): Response {
  return new Response(JSON.stringify({ ok: true, id }), { status: 200 });
}

function sentBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("resolveDiagnosticsUploadBaseUrl", () => {
  it("defaults to ADE's hosted directory and honours a valid override", () => {
    expect(resolveDiagnosticsUploadBaseUrl()).toBe(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL);
    expect(resolveDiagnosticsUploadBaseUrl("  ")).toBe(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL);
    expect(resolveDiagnosticsUploadBaseUrl("https://self.hosted.example"))
      .toBe("https://self.hosted.example");
  });

  it("falls back rather than posting a report to a malformed destination", () => {
    expect(resolveDiagnosticsUploadBaseUrl("not a url"))
      .toBe(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL);
    expect(resolveDiagnosticsUploadBaseUrl("https://x.dev/?leak=1"))
      .toBe(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL);
  });
});

describe("uploadDiagnosticReport", () => {
  it("posts the exact report the clipboard holds, with the caller's metadata", async () => {
    const { calls, fetchImpl } = capture(ok());
    const result = await uploadDiagnosticReport({
      report: REPORT,
      installId: "install-5",
      appVersion: "1.2.60",
      baseUrl: `${BASE_URL}/`,
      fetchImpl,
    });

    expect(result).toEqual({
      ok: true,
      id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      reference: "aaaaaaaa",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE_URL}/diagnostics/upload`);
    expect(calls[0]!.init.method).toBe("POST");
    // Redaction is upstream: whatever this module was handed is exactly what
    // goes on the wire. If this ever stops matching, the user is being shown
    // one thing and sending another.
    expect(sentBody(calls[0]!.init)).toEqual({
      report: REPORT,
      installId: "install-5",
      appVersion: "1.2.60",
    });
  });

  it("sends the account token only when a caller has one", async () => {
    // `ade report-issue --send` reads the machine's credential store; the
    // renderer cannot, and uploads anonymously against the default directory.
    const authed = capture(ok());
    await uploadDiagnosticReport({
      report: REPORT,
      baseUrl: BASE_URL,
      token: "clerk-token",
      fetchImpl: authed.fetchImpl,
    });
    expect(new Headers(authed.calls[0]!.init.headers).get("authorization"))
      .toBe("Bearer clerk-token");

    const anonymous = capture(ok());
    await uploadDiagnosticReport({
      report: REPORT,
      baseUrl: resolveDiagnosticsUploadBaseUrl(),
      fetchImpl: anonymous.fetchImpl,
    });
    expect(new Headers(anonymous.calls[0]!.init.headers).get("authorization")).toBeNull();
    expect(anonymous.calls[0]!.url.startsWith(DEFAULT_ADE_ACCOUNT_DIRECTORY_URL)).toBe(true);
    expect(sentBody(anonymous.calls[0]!.init)).toEqual({ report: REPORT });
  });

  it("refuses an oversized report locally instead of burning a daily upload", async () => {
    const { calls, fetchImpl } = capture(ok());
    await expect(uploadDiagnosticReport({
      report: "x".repeat(MAX_DIAGNOSTIC_UPLOAD_BYTES + 1),
      baseUrl: BASE_URL,
      fetchImpl,
    })).resolves.toEqual({ ok: false, reason: "too_large" });
    expect(calls).toHaveLength(0);
  });

  it("never puts a body on the wire that the Worker's identical cap would refuse", async () => {
    // The Worker bounds the whole request body, so a report sitting exactly at
    // the cap is already over it once the JSON envelope is added. Caught here,
    // it costs nothing; missed, it is a 413 that spends a request.
    const atCap = capture(ok());
    await expect(uploadDiagnosticReport({
      report: "x".repeat(MAX_DIAGNOSTIC_UPLOAD_BYTES),
      baseUrl: BASE_URL,
      fetchImpl: atCap.fetchImpl,
    })).resolves.toEqual({ ok: false, reason: "too_large" });
    expect(atCap.calls).toHaveLength(0);

    // The largest report that does fit is still sent, and what goes out is
    // within the cap the Worker applies to the same bytes.
    const envelope = new TextEncoder().encode(JSON.stringify({ report: "" })).byteLength;
    const fits = capture(ok());
    await expect(uploadDiagnosticReport({
      report: "x".repeat(MAX_DIAGNOSTIC_UPLOAD_BYTES - envelope),
      baseUrl: BASE_URL,
      fetchImpl: fits.fetchImpl,
    })).resolves.toMatchObject({ ok: true });
    expect(new TextEncoder().encode(String(fits.calls[0]!.init.body)).byteLength)
      .toBe(MAX_DIAGNOSTIC_UPLOAD_BYTES);
  });

  it("turns every refusal into a reason, never an exception on an error screen", async () => {
    for (
      const [status, reason] of [
        [413, "too_large"],
        [429, "rate_limited"],
        [503, "unavailable"],
        [400, "rejected"],
        [500, "rejected"],
      ] as const
    ) {
      const { fetchImpl } = capture(new Response("{}", { status }));
      await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl }))
        .resolves.toEqual({ ok: false, reason, httpStatus: status });
    }

    const thrown = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    }) as unknown as typeof fetch;
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: thrown }))
      .resolves.toEqual({ ok: false, reason: "network", errorDetail: "getaddrinfo ENOTFOUND" });
  });

  it("gives the log a short, bounded failure detail and never the raw body", async () => {
    // The JSON `error` field, bounded to one 160-character line.
    const long = capture(new Response(JSON.stringify({ error: `bad\nrequest ${"x".repeat(400)}` }), { status: 400 }));
    const longResult = await uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: long.fetchImpl });
    expect(longResult).toMatchObject({ ok: false, reason: "rejected", httpStatus: 400 });
    const detail = (longResult as { errorDetail?: string }).errorDetail ?? "";
    expect(detail.startsWith("bad request x")).toBe(true);
    expect(detail.length).toBe(160);

    // An HTML error page is never echoed: the status text stands in for it.
    const html = capture(new Response("<html><body>secret-ish page</body></html>", {
      status: 502,
      statusText: "Bad Gateway",
    }));
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: html.fetchImpl }))
      .resolves.toEqual({ ok: false, reason: "rejected", httpStatus: 502, errorDetail: "Bad Gateway" });

    // A timeout reads as `timeout`; a network error with a code reports the code.
    const aborted = vi.fn(async () => {
      throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    }) as unknown as typeof fetch;
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: aborted }))
      .resolves.toEqual({ ok: false, reason: "network", errorDetail: "timeout" });
    const coded = vi.fn(async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), { code: "ECONNREFUSED" });
    }) as unknown as typeof fetch;
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: coded }))
      .resolves.toEqual({ ok: false, reason: "network", errorDetail: "ECONNREFUSED" });
  });

  it("tells the two 429s apart, because they are two different sentences", async () => {
    // The route answers a per-caller 429 and a fleet-wide 429 with distinct
    // bodies on purpose. Reading them as one would tell a user "you've sent
    // several today" when the truth is that ADE stopped taking reports from
    // everyone — advice that cannot help them.
    const perCaller = capture(new Response(JSON.stringify({ error: "rate limited" }), { status: 429 }));
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: perCaller.fetchImpl }))
      .resolves.toEqual({ ok: false, reason: "rate_limited", httpStatus: 429, errorDetail: "rate limited" });

    const fleet = capture(
      new Response(JSON.stringify({ error: "daily diagnostics budget exhausted" }), { status: 429 }),
    );
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: fleet.fetchImpl }))
      .resolves.toEqual({
        ok: false,
        reason: "unavailable",
        httpStatus: 429,
        errorDetail: "daily diagnostics budget exhausted",
      });

    // An EMPTY body falls back to the caller-scoped reading: the conservative
    // one, since it only ever asks the user to wait.
    const unreadable = capture(new Response(null, { status: 429 }));
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: unreadable.fetchImpl }))
      .resolves.toEqual({ ok: false, reason: "rate_limited", httpStatus: 429 });
  });

  it("falls back to the caller's own limit when the 429 body throws instead of arriving", async () => {
    // `new Response(null, …)` above is an empty body, not an unreadable one:
    // its `text()` resolves to "" and never enters the catch. A stream that
    // aborts mid-read does, and it has to reach the same conservative answer
    // rather than an exception on a screen that is already showing a failure.
    const rejectingBody = {
      status: 429,
      ok: false,
      text: async () => {
        throw new Error("aborted");
      },
    } as unknown as Response;
    const { fetchImpl } = capture(rejectingBody);

    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl }))
      .resolves.toEqual({ ok: false, reason: "rate_limited", httpStatus: 429 });

    // A body that stalls instead: the upload's deadline still ends the read
    // (as a real fetch's body aborts with its signal), so the caller's one
    // upload slot is never held forever.
    vi.useFakeTimers();
    try {
      const stalling = (async (_input: RequestInfo | URL, init?: RequestInit) => ({
        status: 429,
        ok: false,
        text: () => new Promise<string>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      }) as unknown as Response) as unknown as typeof fetch;
      let result: unknown = null;
      void uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl: stalling, timeoutMs: 5_000 })
        .then((value) => { result = value; });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(result).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(result).toEqual({ ok: false, reason: "rate_limited", httpStatus: 429 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats an unusable success body as a failure rather than inventing a reference", async () => {
    const { fetchImpl } = capture(new Response("not json", { status: 200 }));
    await expect(uploadDiagnosticReport({ report: REPORT, baseUrl: BASE_URL, fetchImpl }))
      .resolves.toEqual({ ok: false, reason: "rejected" });

    const noId = capture(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(uploadDiagnosticReport({
      report: REPORT,
      baseUrl: BASE_URL,
      fetchImpl: noId.fetchImpl,
    })).resolves.toEqual({ ok: false, reason: "rejected" });
  });

  it("normalizes the base URL", () => {
    expect(diagnosticsUploadUrl("https://x.dev")).toBe("https://x.dev/diagnostics/upload");
    expect(diagnosticsUploadUrl("https://x.dev///")).toBe("https://x.dev/diagnostics/upload");
    expect(diagnosticsUploadUrl("  https://x.dev  ")).toBe("https://x.dev/diagnostics/upload");
  });
});
