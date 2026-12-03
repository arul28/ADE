import { describe, expect, it } from "vitest";
import {
  buildRendererCspPolicy,
  isRendererFrameNavigationAllowed,
  shouldApplyRendererCsp,
} from "./rendererCsp";

describe("buildRendererCspPolicy", () => {
  it("allows packaged renderer fetches to local simulator stream URLs without blanket HTTPS", () => {
    const policy = buildRendererCspPolicy(false);

    expect(policy).toContain("connect-src 'self' file: app: http://localhost:* http://127.0.0.1:*");
    expect(policy).not.toContain("connect-src 'self' file: app: http://localhost:* http://127.0.0.1:* https:");
  });

  it("keeps dev websocket sources for Vite while allowing local fetches", () => {
    const policy = buildRendererCspPolicy(true);

    expect(policy).toContain("connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*");
    expect(policy).not.toContain("connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:* https:");
  });

  it("plays proof videos from the loopback media server in both modes, over http only", () => {
    for (const isDevMode of [false, true]) {
      const mediaSrc = buildRendererCspPolicy(isDevMode)
        .split("; ")
        .find((directive) => directive.startsWith("media-src "))!;
      const sources = mediaSrc.split(" ");
      expect(sources).toContain("http://127.0.0.1:*");
      expect(sources).not.toContain("https:");
      expect(sources).not.toContain("http:");
    }
  });

  it("plays a video attached to a pull request from GitHub's hosts, and from no other remote host", () => {
    for (const isDevMode of [false, true]) {
      const sources = buildRendererCspPolicy(isDevMode)
        .split("; ")
        .find((directive) => directive.startsWith("media-src "))!
        .split(" ");
      // An attachment redirects from github.com to the file; each hop is named.
      expect(sources).toEqual(expect.arrayContaining([
        "https://github.com/user-attachments/",
        "https://private-user-images.githubusercontent.com",
      ]));
      expect(sources.filter((source) => source.endsWith(".s3.amazonaws.com"))).toHaveLength(1);
      // Never every bucket, every GitHub page, or every site.
      const remote = sources.filter((source) => source.startsWith("https:"));
      expect(remote).not.toContain("https://*.s3.amazonaws.com");
      expect(remote).not.toContain("https://github.com");
      expect(remote).not.toContain("https:");
      expect(remote.every((source) => !source.includes("*"))).toBe(true);
    }
  });

  it("drops inline script permission from packaged renderer policy", () => {
    const policy = buildRendererCspPolicy(false);

    expect(policy).toContain("script-src 'self' file: app:");
    expect(policy).not.toContain("script-src 'self' file: app: 'unsafe-inline'");
  });

  it("keeps inline script permission only for Vite dev preambles", () => {
    const policy = buildRendererCspPolicy(true);

    expect(policy).toContain("script-src 'self' http://localhost:* http://127.0.0.1:* 'unsafe-inline'");
  });

  it("frames built-in browser content from local servers and about:blank in packaged builds", () => {
    const policy = buildRendererCspPolicy(false);

    expect(policy).toContain("frame-src 'self' file: app: http://localhost:* http://127.0.0.1:* ade-scene: blob: about: https://nomac.app");
  });

  it("frames agent-authored scenes over ade-scene:, and lets them in nowhere else", () => {
    const policy = buildRendererCspPolicy(false);
    const directives = Object.fromEntries(
      policy.split("; ").map((directive) => {
        const [name, ...tokens] = directive.split(/\s+/);
        return [name, tokens];
      }),
    ) as Record<string, string[]>;

    expect(directives["frame-src"]).toContain("ade-scene:");
    for (const name of ["default-src", "img-src", "media-src", "connect-src", "script-src", "style-src", "font-src"]) {
      expect(directives[name] ?? [], name).not.toContain("ade-scene:");
    }
  });

  it.each([false, true])("frames only the Cloud Mac viewer from outside -- no YouTube embed, no wildcard (dev: %s)", (isDevMode) => {
    const policy = buildRendererCspPolicy(isDevMode);
    const frameSrc = policy.split("; ").find((directive) => directive.startsWith("frame-src "));
    const frameTokens = frameSrc?.split(/\s+/).slice(1) ?? [];
    const externalFrameTokens = frameTokens.filter((token) => token.startsWith("https://"));

    expect(externalFrameTokens).toEqual(["https://nomac.app"]);
    expect(frameTokens).not.toContain("https:");
    // Framed, never fetched or run by DAEX's own document.
    for (const directive of policy.split("; ").filter((entry) => !entry.startsWith("frame-src "))) {
      expect(directive).not.toContain("nomac.app");
    }
  });

  it("allows the welcome video's YouTube thumbnail image", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://img.youtube.com");
  });

  it("allows CodeRabbit review assets without allowing arbitrary Google Cloud Storage images", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(policy).toContain("img-src");
    expect(imgTokens).toContain("https://storage.googleapis.com/coderabbit_public_assets/");
    expect(imgTokens).not.toContain("https://storage.googleapis.com");
  });

  it("allows Dependabot compatibility badges without allowing arbitrary GitHub app images", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://dependabot-badges.githubapp.com/badges/");
    expect(imgTokens).not.toContain("https://githubapp.com");
    expect(imgTokens).not.toContain("https://*.githubapp.com");
  });

  it("allows Cursor PR badge assets without allowing arbitrary Cursor images", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://cursor.com/assets/images/");
    expect(imgTokens).not.toContain("https://cursor.com");
  });

  it("allows Clerk-hosted account avatars", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://img.clerk.com");
    expect(imgTokens).toContain("https://images.clerk.dev");
  });

  it("allows Clerk avatar uploads only under the images.clerk.dev GCS path prefix", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://storage.googleapis.com/images.clerk.dev/");
    // Never the bare Google Cloud Storage host.
    expect(imgTokens).not.toContain("https://storage.googleapis.com");
    expect(imgTokens).not.toContain("https://storage.googleapis.com/");
  });

  it("allows Composio app logos without allowing arbitrary Composio images", () => {
    const policy = buildRendererCspPolicy(false);
    const imgSrc = policy.split("; ").find((directive) => directive.startsWith("img-src "));
    const imgTokens = imgSrc?.split(/\s+/).slice(1) ?? [];

    expect(imgTokens).toContain("https://logos.composio.dev");
    expect(imgTokens).not.toContain("https://composio.dev");
    expect(imgTokens).not.toContain("https://*.composio.dev");
  });
});

describe("shouldApplyRendererCsp", () => {
  it("applies the renderer policy to packaged ADE documents", () => {
    expect(
      shouldApplyRendererCsp(
        { url: "file:///Applications/ADE/index.html", resourceType: "mainFrame" },
        { isDevMode: false },
      ),
    ).toBe(true);
    expect(
      shouldApplyRendererCsp(
        { url: "app://ade/index.html", resourceType: "mainFrame" },
        { isDevMode: false },
      ),
    ).toBe(true);
  });

  it("applies the renderer policy only to the active Vite origin in dev", () => {
    const options = { isDevMode: true, devServerUrl: "http://localhost:5173" };

    expect(
      shouldApplyRendererCsp(
        { url: "http://localhost:5173/work", resourceType: "mainFrame" },
        options,
      ),
    ).toBe(true);
    expect(
      shouldApplyRendererCsp(
        { url: "http://localhost:5174/work", resourceType: "mainFrame" },
        options,
      ),
    ).toBe(false);
  });

  it("does not overwrite external subframe CSP headers", () => {
    expect(
      shouldApplyRendererCsp(
        {
          url: "https://www.youtube-nocookie.com/embed/64E0pViEiB8",
          resourceType: "subFrame",
        },
        { isDevMode: false },
      ),
    ).toBe(false);
  });

  it("does not apply without an explicit main-frame resource type", () => {
    expect(
      shouldApplyRendererCsp(
        { url: "file:///Applications/ADE/index.html" },
        { isDevMode: false },
      ),
    ).toBe(false);
  });
});

/**
 * `will-frame-navigate` is the second door on the same allowlist the CSP is
 * the first door on, so the thing worth pinning is that it is not NARROWER:
 * the handler first shipped without `file:`/`app:`, which in a packaged build
 * is every renderer-framed local document preview going blank.
 */
describe("isRendererFrameNavigationAllowed", () => {
  const options = {
    rendererUrl: "file:///Applications/ADE.app/renderer/index.html",
    devServerUrl: "http://localhost:5173",
  };

  it("allows every scheme the CSP's frame-src names, in both modes", () => {
    const packagedFrameSrc = buildRendererCspPolicy(false)
      .split("; ")
      .find((directive) => directive.startsWith("frame-src "));
    // Guards the list below against the CSP quietly gaining a source.
    expect(packagedFrameSrc).toBe(
      "frame-src 'self' file: app: http://localhost:* http://127.0.0.1:* ade-scene: blob: about: https://nomac.app",
    );

    for (const url of [
      options.rendererUrl,
      "file:///Applications/ADE.app/Contents/Resources/spec-preview.html",
      // The same door on Windows: a packaged spec preview is a drive-letter
      // file URL, and a scheme check has to let it through unchanged.
      "file:///C:/Users/ada/AppData/Local/ADE/resources/spec-preview.html",
      "app://ade/spec.html",
      "ade-scene:scene-1",
      "blob:file:///abcd",
      "about:blank",
      "about:srcdoc",
      "https://nomac.app/mac/view/session-1?token=abc",
    ]) {
      for (const devServerUrl of [options.devServerUrl, null]) {
        expect([
          url,
          devServerUrl,
          isRendererFrameNavigationAllowed(url, { rendererUrl: options.rendererUrl, devServerUrl }),
        ]).toEqual([url, devServerUrl, true]);
      }
    }
  });

  it("still refuses the exfiltration navigation the door exists for", () => {
    for (const url of [
      "https://elsewhere.example/?secret=1",
      "http://elsewhere.example/?secret=1",
      "http://localhost.evil.example/",
      // The viewer's origin exactly, by parsed origin: no prefix lookalike, no
      // plain http, no other port, no subdomain.
      "https://nomac.app.evil.example/mac/view/1",
      "https://nomac.app@evil.example/",
      "http://nomac.app/mac/view/1",
      "https://nomac.app:8443/mac/view/1",
      "https://evil.nomac.app/mac/view/1",
      "data:text/html,<script>fetch(1)</script>",
      "",
    ]) {
      expect([url, isRendererFrameNavigationAllowed(url, options)]).toEqual([url, false]);
    }
  });

  /**
   * `frame-src` carries `http://localhost:*` in BOTH modes because the local
   * sources are one shared string, but nothing in a packaged renderer frames
   * an http URL. This door is deliberately tighter than the header: without a
   * dev server, a scene cannot navigate itself at whatever local server the
   * user happens to be running.
   */
  it("allows local http frames only while a dev server is configured", () => {
    for (const url of [
      "http://localhost:5173/work",
      "http://localhost:7654/stream",
      "http://127.0.0.1:7654/stream",
    ]) {
      expect([url, isRendererFrameNavigationAllowed(url, options)]).toEqual([url, true]);
      expect([
        url,
        isRendererFrameNavigationAllowed(url, {
          rendererUrl: options.rendererUrl,
          devServerUrl: null,
        }),
      ]).toEqual([url, false]);
    }

    expect(
      isRendererFrameNavigationAllowed("https://vite.example/work", {
        rendererUrl: options.rendererUrl,
        devServerUrl: null,
      }),
    ).toBe(false);
  });
});
