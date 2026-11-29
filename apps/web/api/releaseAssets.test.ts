import assert from "node:assert/strict";
import { test } from "vitest";

import {
  APP_TARGETS,
  BRAIN_TARGETS,
  FALLBACK_CACHE_CONTROL,
  INSTALL_SCRIPTS,
  REDIRECT_CACHE_CONTROL,
  RELEASES_LATEST_PAGE,
  SCRIPT_CACHE_CONTROL,
  parseDownloadRequest,
  resolveBrainRedirect,
  resolveStableRedirect,
  resolveVersionedRedirect,
  selectAssetUrl,
  stableAssetUrl,
  type VercelRes,
} from "./releaseAssets.js";
import deviceHandler from "./device.js";
import downloadHandler from "./download.js";
import installHandler from "./install.js";

const DOWNLOAD_PREFIX = "https://github.com/arul28/DAEX/releases/download/v1.2.52";

/** Mirrors the real v1.2.52 asset list, blockmaps and zips included. */
function releasePayload() {
  return {
    assets: [
      "ADE-1.2.52-arm64.dmg",
      "ADE-1.2.52-arm64.zip",
      "ADE-1.2.52-win-x64.exe",
      "ADE-1.2.52-win-x64.exe.blockmap",
      "ADE-1.2.52-x64.dmg",
      "ADE-1.2.52-x64.zip",
      "ADE-1.2.52-linux-x64.AppImage",
      "ADE-1.2.52-linux-arm64.AppImage",
      "ADE-1.2.52-linux-x64.deb",
      "ADE-1.2.52-linux-arm64.deb",
      "ade-darwin-arm64",
      "ade-win32-x64.exe",
      "install.ps1",
      "install.sh",
      "latest-mac.yml",
      "SHA256SUMS",
    ].map((name) => ({ name, browser_download_url: `${DOWNLOAD_PREFIX}/${name}` })),
  };
}

test("selectAssetUrl picks the one asset matching each installer suffix", () => {
  const { assets } = releasePayload();
  assert.equal(
    selectAssetUrl(assets, APP_TARGETS["mac-arm64"]!.suffix),
    `${DOWNLOAD_PREFIX}/ADE-1.2.52-arm64.dmg`,
  );
  assert.equal(
    selectAssetUrl(assets, APP_TARGETS["mac-x64"]!.suffix),
    `${DOWNLOAD_PREFIX}/ADE-1.2.52-x64.dmg`,
  );
  assert.equal(
    selectAssetUrl(assets, APP_TARGETS.windows!.suffix),
    `${DOWNLOAD_PREFIX}/ADE-1.2.52-win-x64.exe`,
  );
});

test("selectAssetUrl never returns a blockmap, zip, or cross-arch asset", () => {
  const { assets } = releasePayload();
  for (const target of Object.values(APP_TARGETS)) {
    const url = selectAssetUrl(assets, target.suffix);
    assert.ok(url, `expected a match for ${target.suffix}`);
    assert.doesNotMatch(url!, /\.blockmap$/);
    assert.doesNotMatch(url!, /\.zip$/);
  }
  // The Apple Silicon DMG must not satisfy the Intel suffix, which is the one
  // way a suffix match could silently ship the wrong binary.
  assert.doesNotMatch("ADE-1.2.52-arm64.dmg", /-x64\.dmg$/);
});

test("selectAssetUrl rejects malformed payloads and off-repo URLs", () => {
  assert.equal(selectAssetUrl(undefined, "-arm64.dmg"), null);
  assert.equal(selectAssetUrl(null, "-arm64.dmg"), null);
  assert.equal(selectAssetUrl({ not: "an array" }, "-arm64.dmg"), null);
  assert.equal(selectAssetUrl([null, 7, "nope"], "-arm64.dmg"), null);
  assert.equal(selectAssetUrl([{ name: "ADE-9-arm64.dmg" }], "-arm64.dmg"), null);
  assert.equal(
    selectAssetUrl(
      [{ name: "ADE-9-arm64.dmg", browser_download_url: "https://evil.example/ADE-9-arm64.dmg" }],
      "-arm64.dmg",
    ),
    null,
  );
});

test("parseDownloadRequest maps every rewrite the site can produce", () => {
  assert.deepEqual(parseDownloadRequest({ kind: "app", slug: "mac-arm64" }), {
    kind: "app",
    slug: "mac-arm64",
    target: APP_TARGETS["mac-arm64"],
  });
  assert.deepEqual(parseDownloadRequest({ kind: "brain", target: "linux-x64" }), {
    kind: "brain",
    target: "linux-x64",
    asset: "daex-linux-x64",
    legacyAsset: "ade-linux-x64",
    platform: "linux",
    arch: "x64",
  });
  assert.deepEqual(parseDownloadRequest({ kind: "script", script: "ps1" }), {
    kind: "script",
    script: "ps1",
    asset: "install.ps1",
    platform: "windows",
  });
});

test("parseDownloadRequest returns null for unknown or missing selectors", () => {
  assert.equal(parseDownloadRequest({}), null);
  assert.equal(parseDownloadRequest({ kind: "app" }), null);
  assert.equal(parseDownloadRequest({ kind: "app", slug: "mac-riscv" }), null);
  assert.equal(parseDownloadRequest({ kind: "brain", target: "solaris-sparc" }), null);
  assert.equal(parseDownloadRequest({ kind: "script", script: "bat" }), null);
  assert.equal(parseDownloadRequest({ kind: "elsewhere", slug: "mac-arm64" }), null);
  // Prototype keys must not resolve to Object.prototype members.
  assert.equal(parseDownloadRequest({ kind: "app", slug: "constructor" }), null);
  assert.equal(parseDownloadRequest({ kind: "brain", target: "__proto__" }), null);
});

test("all five brain targets and both install scripts are stable-named", () => {
  assert.deepEqual(Object.keys(BRAIN_TARGETS).sort(), [
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-x64",
  ]);
  for (const { legacyAsset } of Object.values(BRAIN_TARGETS)) {
    assert.equal(
      stableAssetUrl(legacyAsset),
      `https://github.com/arul28/DAEX/releases/latest/download/${legacyAsset}`,
    );
  }
  assert.equal(INSTALL_SCRIPTS.sh!.asset, "install.sh");
  assert.equal(INSTALL_SCRIPTS.ps1!.asset, "install.ps1");
});

test("resolveStableRedirect never touches the network", () => {
  const redirect = resolveStableRedirect("ade-linux-arm64", REDIRECT_CACHE_CONTROL);
  assert.equal(
    redirect.location,
    "https://github.com/arul28/DAEX/releases/latest/download/ade-linux-arm64",
  );
  assert.equal(redirect.resolved, true);
  assert.equal(redirect.cacheControl, REDIRECT_CACHE_CONTROL);
});

test("resolveBrainRedirect prefers the DAEX name and falls back to the old one", async () => {
  const brain = BRAIN_TARGETS["darwin-arm64"]!;
  const withDaex = releasePayload();
  withDaex.assets.push({ name: "daex-darwin-arm64", browser_download_url: `${DOWNLOAD_PREFIX}/daex-darwin-arm64` });
  const cases: Array<[string, () => Promise<unknown>, string, string]> = [
    ["a release with both names", async () => withDaex, `${DOWNLOAD_PREFIX}/daex-darwin-arm64`, REDIRECT_CACHE_CONTROL],
    ["a release before the DAEX names", async () => releasePayload(), `${DOWNLOAD_PREFIX}/ade-darwin-arm64`, REDIRECT_CACHE_CONTROL],
    ["an API failure", async () => { throw new Error("rate limited"); }, stableAssetUrl("ade-darwin-arm64"), FALLBACK_CACHE_CONTROL],
    ["a release with neither", async () => ({ assets: [] }), stableAssetUrl("ade-darwin-arm64"), FALLBACK_CACHE_CONTROL],
  ];
  for (const [label, fetchRelease, location, cacheControl] of cases) {
    const redirect = await resolveBrainRedirect(brain, fetchRelease);
    assert.equal(redirect.location, location, label);
    assert.equal(redirect.cacheControl, cacheControl, label);
  }
});

test("resolveVersionedRedirect resolves the installer from a live payload", async () => {
  const redirect = await resolveVersionedRedirect(APP_TARGETS.windows!, async () => releasePayload());
  assert.equal(redirect.location, `${DOWNLOAD_PREFIX}/ADE-1.2.52-win-x64.exe`);
  assert.equal(redirect.resolved, true);
  assert.equal(redirect.cacheControl, REDIRECT_CACHE_CONTROL);
});

test("resolveVersionedRedirect falls back to the releases page, uncached", async () => {
  const cases: Array<() => Promise<unknown>> = [
    // API down / timed out.
    async () => {
      throw new Error("boom");
    },
    // API reachable but the release has no matching asset (e.g. a Windows-less
    // release when ADE_WINDOWS_PUBLIC_RELEASE_ENABLED is off).
    async () => ({ assets: [{ name: "ADE-1.2.52-arm64.dmg", browser_download_url: `${DOWNLOAD_PREFIX}/ADE-1.2.52-arm64.dmg` }] }),
    // Garbage bodies.
    async () => null,
    async () => "not json",
    async () => ({}),
  ];
  for (const fetchRelease of cases) {
    const redirect = await resolveVersionedRedirect(APP_TARGETS.windows!, fetchRelease);
    assert.equal(redirect.location, RELEASES_LATEST_PAGE);
    assert.equal(redirect.resolved, false);
    assert.equal(redirect.cacheControl, FALLBACK_CACHE_CONTROL);
  }
});





type CapturedResponse = {
  res: VercelRes;
  headers: Record<string, string>;
  statusCode: number | null;
  body: string | undefined;
};

function captureResponse(): CapturedResponse {
  const captured: CapturedResponse = {
    headers: {},
    statusCode: null,
    body: undefined,
    res: undefined as unknown as VercelRes,
  };
  const res: VercelRes = {
    status(code) {
      captured.statusCode = code;
      return res;
    },
    setHeader(name, value) {
      captured.headers[name] = value;
    },
    end(body) {
      captured.body = body;
    },
  };
  captured.res = res;
  return captured;
}

/** Runs a handler with analytics configured and every capture POST counted. */
async function withCountedCaptures(
  run: () => Promise<void>,
): Promise<number> {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.ADE_POSTHOG_PROJECT_TOKEN;
  const originalHost = process.env.ADE_POSTHOG_HOST;
  let captures = 0;
  process.env.ADE_POSTHOG_PROJECT_TOKEN = "phc_abcdefgh12345678";
  delete process.env.ADE_POSTHOG_HOST;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    // The brain route reads the latest release from GitHub; that is not analytics.
    if (String(input).startsWith("https://api.github.com/")) {
      const name = "daex-linux-x64";
      return Response.json({ assets: [{ name, browser_download_url: `${DOWNLOAD_PREFIX}/${name}` }] });
    }
    captures += 1;
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.ADE_POSTHOG_PROJECT_TOKEN;
    else process.env.ADE_POSTHOG_PROJECT_TOKEN = originalToken;
    if (originalHost !== undefined) process.env.ADE_POSTHOG_HOST = originalHost;
  }
  return captures;
}

test("a write verb is refused before it can redirect or record a download", async () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const download = captureResponse();
    const install = captureResponse();
    const captures = await withCountedCaptures(async () => {
      await downloadHandler(
        { method, query: { kind: "brain", target: "linux-x64" }, headers: {} },
        download.res,
      );
      await installHandler({ method, query: { script: "sh" }, headers: {} }, install.res);
    });
    for (const answer of [download, install]) {
      assert.equal(answer.statusCode, 405);
      assert.equal(answer.headers.Allow, "GET, HEAD");
      assert.equal(answer.headers.Location, undefined);
      assert.equal(answer.headers["Cache-Control"], FALLBACK_CACHE_CONTROL);
    }
    assert.equal(captures, 0, `${method} must not reach analytics`);
  }
});

// docs/logging.md pins the public site to browser-only PostHog capture, so the
// redirect endpoints must never reach analytics for ANY method.
test("HEAD gets the same redirect as GET and neither reaches analytics", async () => {
  const headDownload = captureResponse();
  const getDownload = captureResponse();
  const headInstall = captureResponse();
  const getInstall = captureResponse();

  const headCaptures = await withCountedCaptures(async () => {
    await downloadHandler(
      { method: "HEAD", query: { kind: "brain", target: "linux-x64" }, headers: {} },
      headDownload.res,
    );
    await installHandler({ method: "HEAD", query: { script: "sh" }, headers: {} }, headInstall.res);
  });
  const getCaptures = await withCountedCaptures(async () => {
    await downloadHandler(
      { method: "GET", query: { kind: "brain", target: "linux-x64" }, headers: {} },
      getDownload.res,
    );
    await installHandler({ method: "GET", query: { script: "sh" }, headers: {} }, getInstall.res);
  });

  assert.equal(headCaptures, 0);
  assert.equal(getCaptures, 0);
  assert.deepEqual(headDownload.headers, getDownload.headers);
  assert.deepEqual(headInstall.headers, getInstall.headers);
  assert.equal(headDownload.statusCode, 302);
  assert.equal(headInstall.statusCode, 302);
  assert.equal(getDownload.headers.Location, `${DOWNLOAD_PREFIX}/daex-linux-x64`);
  assert.equal(getDownload.headers["Cache-Control"], REDIRECT_CACHE_CONTROL);
  assert.equal(getDownload.headers["Referrer-Policy"], "no-referrer");
  assert.equal(getInstall.headers.Location, stableAssetUrl("install.sh"));
  assert.equal(getInstall.headers["Cache-Control"], SCRIPT_CACHE_CONTROL);
});

// /device is the sign-in link `ade connect` prints and draws as a QR code. In a
// browser it must land on the account directory's own page and nowhere else,
// whatever the query says: it is a redirect that takes user input.
test("the sign-in link forwards a well-formed code to the account directory, and nothing else", async () => {
  const page = "https://ade-account-directory-production.arulsharma1028.workers.dev/device";
  const cases: Array<[string | string[] | undefined, string]> = [
    ["ABCD-EFGH", `${page}?user_code=ABCD-EFGH`],
    // What a person types: lower case, no dash, stray spaces.
    ["abcdefgh", `${page}?user_code=ABCD-EFGH`],
    [" wxyz-2345 ", `${page}?user_code=WXYZ-2345`],
    // No code, or not a code: the page that asks for one. Never an echo.
    [undefined, page],
    ["", page],
    // 0, 1, I and O are not in the code alphabet.
    ["ABCD-EFG0", page],
    ["IIII-OOOO", page],
    ["ABCD-EFGH&next=https://evil.example", page],
    ["https://evil.example/device", page],
    ["ABCD-EFGH\r\nSet-Cookie: x=1", page],
    [["ABCD-EFGH", "https://evil.example"], `${page}?user_code=ABCD-EFGH`],
  ];
  for (const [userCode, location] of cases) {
    const answer = captureResponse();
    const captures = await withCountedCaptures(async () => {
      await deviceHandler({ method: "GET", query: { user_code: userCode }, headers: {} }, answer.res);
    });
    assert.equal(answer.statusCode, 302, `status for ${JSON.stringify(userCode)}`);
    assert.equal(answer.headers.Location, location, `location for ${JSON.stringify(userCode)}`);
    // The code is single-use and short-lived, so the hop is never cached.
    assert.equal(answer.headers["Cache-Control"], FALLBACK_CACHE_CONTROL);
    assert.equal(captures, 0, "the redirect must not reach analytics");
  }

  const write = captureResponse();
  await deviceHandler({ method: "POST", query: { user_code: "ABCD-EFGH" }, headers: {} }, write.res);
  assert.equal(write.statusCode, 405);
  assert.equal(write.headers.Location, undefined);
});
