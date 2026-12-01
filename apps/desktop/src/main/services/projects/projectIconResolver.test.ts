import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  importProjectIconBytes,
  readProjectIconForUpload,
  removeProjectIconOverride,
  resolveProjectIcon,
  resolveProjectIconPath,
  setProjectIconOverride,
  setProjectIconOverrideFromSelection,
} from "./projectIconResolver";
import {
  PROJECT_ICON_TYPE_ERROR,
  REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES,
} from "../../../shared/projectIcons";
import {
  PROJECT_ICON_THUMBNAIL_MAX_DATA_URL_BYTES,
  resolveMobileProjectIconDataUrl,
} from "./projectIconThumbnail";

const OVER_ICON_LIMIT_BYTES = 10 * 1024 * 1024 + 1;
const PNG_DATA = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

function makeProjectRoot(): string {
  // Resolve through the *same* realpath the resolver uses
  // (`fs.realpathSync.native`). Both spellings collapse the macOS tmpdir
  // symlink (`/var` -> `/private/var`), but only the native one expands
  // Windows 8.3 short names, which `os.tmpdir()` reports whenever the account
  // name exceeds eight characters (`C:\Users\RUNNER~1\...`). The resolver
  // returns canonical realpaths for callers.
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ade-project-icon-")));
}

/**
 * Creates a directory link without requiring Windows Developer Mode or an
 * elevated test process. Junctions preserve the realpath/containment contract
 * exercised by these tests while remaining available to ordinary users.
 */
function linkProjectRoot(target: string, linkPath: string): void {
  fs.symlinkSync(
    process.platform === "win32" ? path.resolve(target) : target,
    linkPath,
    process.platform === "win32" ? "junction" : "dir",
  );
}

function writeFile(root: string, relativePath: string, contents: string | Buffer): string {
  const filePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
  return filePath;
}

describe("projectIconResolver", () => {
  it("prefers well-known favicon files", () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(root, "favicon.svg", "<svg>favicon</svg>");

    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("resolves icon hrefs from project source files", () => {
    const root = makeProjectRoot();
    writeFile(root, "index.html", '<link rel="icon" href="/brand/logo.svg">');
    const iconPath = writeFile(root, "public/brand/logo.svg", "<svg>brand</svg>");

    expect(resolveProjectIconPath(root)).toBe(iconPath);

    // `rel` is an unordered, whitespace-separated token list; any `icon` token
    // marks an icon link, wherever it sits in the list.
    const tokenListRoot = makeProjectRoot();
    writeFile(tokenListRoot, "index.html", '<link rel="icon shortcut" href="/brand/logo.svg">');
    const tokenListIconPath = writeFile(tokenListRoot, "public/brand/logo.svg", "<svg>brand</svg>");
    expect(resolveProjectIconPath(tokenListRoot)).toBe(tokenListIconPath);

    // The same token list in the `__root.tsx` head-config object form.
    const objectRoot = makeProjectRoot();
    writeFile(
      objectRoot,
      "app/routes/__root.tsx",
      'export const Route = { head: () => ({ links: [{ rel: "icon shortcut", href: "/brand/logo.svg" }] }) };',
    );
    const objectIconPath = writeFile(objectRoot, "public/brand/logo.svg", "<svg>brand</svg>");
    expect(resolveProjectIconPath(objectRoot)).toBe(objectIconPath);

    // The closing quote pairs with the opening one, so `icon's` has no `icon` token.
    const possessiveRoot = makeProjectRoot();
    writeFile(possessiveRoot, "index.html", '<link rel="icon\'s" href="/brand/logo.svg">');
    writeFile(possessiveRoot, "public/brand/logo.svg", "<svg>brand</svg>");
    expect(resolveProjectIconPath(possessiveRoot)).toBeNull();

    // A matched link whose href cannot be used (missing file, remote URL) must
    // not mask a later usable icon link in the same file.
    const maskedRoot = makeProjectRoot();
    writeFile(
      maskedRoot,
      "index.html",
      [
        '<link rel="icon shortcut" href="/brand/missing.png">',
        '<link rel="icon" href="https://cdn.example.com/icon.png">',
        '<link rel="shortcut icon" href="/brand/logo.svg">',
      ].join("\n"),
    );
    const maskedIconPath = writeFile(maskedRoot, "public/brand/logo.svg", "<svg>brand</svg>");
    expect(resolveProjectIconPath(maskedRoot)).toBe(maskedIconPath);

    // The same fallback across head-config link objects.
    const maskedObjectRoot = makeProjectRoot();
    writeFile(
      maskedObjectRoot,
      "app/routes/__root.tsx",
      'export const Route = { head: () => ({ links: [{ rel: "icon shortcut", href: "/brand/missing.png" }, { rel: "icon", href: "/brand/logo.svg" }] }) };',
    );
    const maskedObjectIconPath = writeFile(maskedObjectRoot, "public/brand/logo.svg", "<svg>brand</svg>");
    expect(resolveProjectIconPath(maskedObjectRoot)).toBe(maskedObjectIconPath);
  });

  it("detects nested app icons in monorepos", () => {
    const root = makeProjectRoot();
    writeFile(root, "favicon.svg", "<svg>docs</svg>");
    const iconPath = writeFile(root, "apps/web/app/icon.png", Buffer.from("png"));

    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("detects iOS app icons from asset catalogs", () => {
    const root = makeProjectRoot();
    writeFile(root, "apps/ios/ADE/Assets.xcassets/AppIcon.appiconset/Contents.json", JSON.stringify({
      images: [
        { filename: "Icon-App-20x20@2x.png", idiom: "iphone", size: "20x20", scale: "2x" },
        { filename: "Icon-App-1024x1024@1x.png", idiom: "ios-marketing", size: "1024x1024", scale: "1x" },
      ],
      info: { author: "xcode", version: 1 },
    }));
    writeFile(root, "apps/ios/ADE/Assets.xcassets/AppIcon.appiconset/Icon-App-20x20@2x.png", Buffer.from("small"));
    const iconPath = writeFile(root, "apps/ios/ADE/Assets.xcassets/AppIcon.appiconset/Icon-App-1024x1024@1x.png", Buffer.from("large"));

    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("detects iOS asset catalogs nested below an app folder", () => {
    const root = makeProjectRoot();
    writeFile(root, "apps/mobile/ios/MyApp/Assets.xcassets/AppIcon.appiconset/Contents.json", JSON.stringify({
      images: [{ filename: "AppIcon-1024.png", idiom: "ios-marketing", size: "1024x1024", scale: "1x" }],
      info: { author: "xcode", version: 1 },
    }));
    const iconPath = writeFile(root, "apps/mobile/ios/MyApp/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png", Buffer.from("large"));

    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("falls back to a renderable iOS brand image when the app icon is too large", () => {
    const root = makeProjectRoot();
    writeFile(root, "apps/ios/ADE/Assets.xcassets/AppIcon.appiconset/Contents.json", JSON.stringify({
      images: [{ filename: "icon.png", idiom: "universal", size: "1024x1024" }],
      info: { author: "xcode", version: 1 },
    }));
    writeFile(root, "apps/ios/ADE/Assets.xcassets/AppIcon.appiconset/icon.png", Buffer.alloc(OVER_ICON_LIMIT_BYTES));
    writeFile(root, "apps/ios/ADE/Assets.xcassets/BrandMark.imageset/Contents.json", JSON.stringify({
      images: [{ filename: "logo.png", idiom: "universal", scale: "1x" }],
      info: { author: "xcode", version: 1 },
    }));
    const brandPath = writeFile(root, "apps/ios/ADE/Assets.xcassets/BrandMark.imageset/logo.png", Buffer.from("brand"));

    expect(resolveProjectIconPath(root)).toBe(brandPath);
  });

  it("skips overlarge source-linked icons during auto-detection", () => {
    const root = makeProjectRoot();
    writeFile(root, "index.html", '<link rel="icon" href="/brand/logo.png">');
    writeFile(root, "public/brand/logo.png", Buffer.alloc(OVER_ICON_LIMIT_BYTES));

    expect(resolveProjectIconPath(root)).toBeNull();
  });

  it("uses a project icon override before auto-detection", () => {
    const root = makeProjectRoot();
    writeFile(root, "apps/web/app/icon.png", Buffer.from("auto"));
    const iconPath = writeFile(root, "brand/custom-logo.svg", "<svg>brand</svg>");
    writeFile(root, ".ade/local.yaml", "version: 1\nproject:\n  iconPath: brand/custom-logo.svg\n");

    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("persists selected icons as project-relative local config", () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(root, "assets/icon.svg", "<svg>brand</svg>");

    const icon = setProjectIconOverride(root, iconPath);

    expect(icon.sourcePath).toBe(iconPath);
    expect(fs.readFileSync(path.join(root, ".ade", "local.yaml"), "utf8")).toContain("iconPath: assets/icon.svg");
    expect(fs.statSync(path.join(root, ".ade", "local.yaml")).mode & 0o777).toBe(0o600);
  });

  it("persists a project-relative icon path when the root is spelled non-canonically", () => {
    const realRoot = makeProjectRoot();
    const iconPath = writeFile(realRoot, "assets/icon.svg", "<svg>brand</svg>");
    // A directory link reproduces, on every platform, the divergence a Windows
    // 8.3 short root creates: two spellings of one directory. Resolved icons
    // always come back in the canonical spelling, so a root left in the
    // caller's spelling makes `path.relative` emit a `..` traversal — and that
    // traversal is written into the local `.ade/local.yaml`.
    const linkRoot = path.join(path.dirname(realRoot), `link-${path.basename(realRoot)}`);
    linkProjectRoot(realRoot, linkRoot);
    expect(fs.realpathSync.native(linkRoot)).toBe(realRoot);

    const icon = setProjectIconOverride(linkRoot, path.join(linkRoot, "assets", "icon.svg"));

    expect(icon.sourcePath).toBe(iconPath);
    expect(fs.readFileSync(path.join(realRoot, ".ade", "local.yaml"), "utf8"))
      .toContain("iconPath: assets/icon.svg");
  });

  it("imports selected icons from outside the project root", () => {
    const root = makeProjectRoot();
    const outside = makeProjectRoot();
    const iconPath = writeFile(outside, "brand.png", Buffer.from("png"));

    const icon = setProjectIconOverrideFromSelection(root, iconPath);

    expect(icon.sourcePath).toContain(path.join(root, ".daex", "project-icons"));
    expect(fs.existsSync(icon.sourcePath ?? "")).toBe(true);
    expect(fs.readFileSync(path.join(root, ".ade", "local.yaml"), "utf8")).toMatch(/iconPath: \.daex\/project-icons\/brand-[a-f0-9]{12}\.png/);
  });

  it("rejects selected icons that are too large to render", () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(root, "assets/icon.png", Buffer.alloc(OVER_ICON_LIMIT_BYTES));

    expect(() => setProjectIconOverride(root, iconPath)).toThrow("Project icon must be 10 MB or smaller.");
  });

  it("can explicitly disable automatic icon detection", () => {
    const root = makeProjectRoot();
    writeFile(root, "apps/web/app/icon.png", Buffer.from("auto"));

    const icon = removeProjectIconOverride(root);

    expect(icon.sourcePath).toBeNull();
    expect(resolveProjectIconPath(root)).toBeNull();
    expect(fs.readFileSync(path.join(root, ".ade", "local.yaml"), "utf8")).toContain("iconPath: null");
  });

  it("does not resolve linked icons outside the project root", () => {
    const root = makeProjectRoot();
    writeFile(path.dirname(root), "outside.svg", "<svg>outside</svg>");
    writeFile(root, "index.html", '<link rel="icon" href="../outside.svg">');

    expect(resolveProjectIconPath(root)).toBeNull();
  });

  it("does not follow a symlinked icon directory outside the project root", () => {
    const root = makeProjectRoot();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ade-outside-")));
    fs.writeFileSync(path.join(outside, "favicon.svg"), "<svg>outside</svg>");
    // Symlink `<root>/public` -> `<outside>` so any `public/<icon>` candidate
    // would escape the project root if resolved lexically.
    linkProjectRoot(outside, path.join(root, "public"));

    expect(resolveProjectIconPath(root)).toBeNull();
  });

  it("returns a data URL for resolved icons", () => {
    const root = makeProjectRoot();
    writeFile(root, "favicon.svg", "<svg>favicon</svg>");

    const icon = resolveProjectIcon(root);

    expect(icon.mimeType).toBe("image/svg+xml");
    expect(icon.sourcePath).toContain("favicon.svg");
    expect(icon.dataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("reuses positive icon-path discovery until its source signature changes", () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(root, "icon.png", PNG_DATA);
    expect(resolveProjectIconPath(root)).toBe(iconPath);

    const readdirSpy = vi.spyOn(fs, "readdirSync");
    expect(resolveProjectIconPath(root)).toBe(iconPath);
    expect(readdirSpy).not.toHaveBeenCalled();

    fs.appendFileSync(iconPath, Buffer.from([0]));
    expect(resolveProjectIconPath(root)).toBe(iconPath);
    expect(readdirSpy).toHaveBeenCalled();
    readdirSpy.mockRestore();
  });

  it("finds an icon added to an existing folder on the next read", () => {
    const root = makeProjectRoot();
    writeFile(root, "public/robots.txt", "User-agent: *");
    expect(resolveProjectIconPath(root)).toBeNull();

    const iconPath = writeFile(root, "public/favicon.svg", "<svg>favicon</svg>");
    expect(resolveProjectIconPath(root)).toBe(iconPath);
  });

  it("uses an Electron nativeImage thumbnail for mobile when one can be decoded", () => {
    const root = makeProjectRoot();
    writeFile(root, "icon.png", PNG_DATA);
    const rasterizeWithSips = vi.fn();

    const dataUrl = resolveMobileProjectIconDataUrl(root, {
      nativeImage: {
        createFromPath: () => ({
          isEmpty: () => false,
          resize: () => ({
            toDataURL: () => "data:image/png;base64,native-thumbnail",
          }),
        }),
      },
      rasterizeWithSips,
    });

    expect(dataUrl).toBe("data:image/png;base64,native-thumbnail");
    expect(rasterizeWithSips).not.toHaveBeenCalled();
  });

  it("rasterizes SVG icons to a PNG data URL for mobile", () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(
      root,
      "favicon.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>',
    );
    const rasterizeWithSips = vi.fn((_sourcePath: string, outputPath: string) => {
      fs.writeFileSync(outputPath, PNG_DATA);
    });

    const dataUrl = resolveMobileProjectIconDataUrl(root, {
      nativeImage: {
        createFromPath: () => ({
          isEmpty: () => true,
          resize: () => ({
            toDataURL: () => "data:image/png;base64,unused",
          }),
        }),
      },
      rasterizeWithSips,
    });

    expect(dataUrl).toBe(`data:image/png;base64,${PNG_DATA.toString("base64")}`);
    expect(rasterizeWithSips).toHaveBeenCalledWith(iconPath, expect.stringMatching(/icon\.png$/), 64);
  });

  it("falls back to raw PNG data for mobile when thumbnailing is unavailable", () => {
    const root = makeProjectRoot();
    writeFile(root, "icon.png", PNG_DATA);

    const dataUrl = resolveMobileProjectIconDataUrl(root, {
      rasterizeWithSips: () => {
        throw new Error("sips unavailable");
      },
    });

    expect(dataUrl).toBe(`data:image/png;base64,${PNG_DATA.toString("base64")}`);
  });

  it("drops a thumbnail that exceeds the sync payload cap", () => {
    const root = makeProjectRoot();
    writeFile(root, "icon.png", PNG_DATA);

    const dataUrl = resolveMobileProjectIconDataUrl(root, {
      nativeImage: {
        createFromPath: () => ({
          isEmpty: () => false,
          resize: () => ({
            toDataURL: () =>
              `data:image/png;base64,${"a".repeat(PROJECT_ICON_THUMBNAIL_MAX_DATA_URL_BYTES)}`,
          }),
        }),
      },
    });

    expect(dataUrl).toBeNull();
  });

  it("keeps native and headless mobile thumbnail cache entries separate", () => {
    const root = makeProjectRoot();
    writeFile(
      root,
      "favicon.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32"/></svg>',
    );

    const headlessMiss = resolveMobileProjectIconDataUrl(root, {
      rasterizeWithSips: () => {
        throw new Error("sips unavailable");
      },
    });
    const nativeHit = resolveMobileProjectIconDataUrl(root, {
      nativeImage: {
        createFromPath: () => ({
          isEmpty: () => false,
          resize: () => ({
            toDataURL: () => "data:image/png;base64,native-after-headless",
          }),
        }),
      },
    });

    expect(headlessMiss).toBeNull();
    expect(nativeHit).toBe("data:image/png;base64,native-after-headless");
  });

  it("removes a replaced imported icon but never a project-shipped one", () => {
    const root = makeProjectRoot();
    const first = writeFile(makeProjectRoot(), "one.png", Buffer.from("one"));
    const second = writeFile(makeProjectRoot(), "two.png", Buffer.from("two"));

    const importedFirst = setProjectIconOverrideFromSelection(root, first);
    const firstImportPath = importedFirst.sourcePath!;
    const importedSecond = setProjectIconOverrideFromSelection(root, second);
    const secondImportPath = importedSecond.sourcePath!;

    // Replacing the override retires the previous import and keeps the new one.
    expect(fs.existsSync(firstImportPath)).toBe(false);
    expect(fs.existsSync(secondImportPath)).toBe(true);

    // A project-shipped icon is not ADE's to delete, on replace or on clear.
    const shipped = writeFile(root, "assets/shipped.svg", "<svg>shipped</svg>");
    setProjectIconOverride(root, shipped);
    removeProjectIconOverride(root);

    expect(fs.existsSync(shipped)).toBe(true);
    expect(fs.existsSync(secondImportPath)).toBe(false);
  });

  it("imports icon bytes under a sanitized name so a traversal cannot escape", () => {
    const root = makeProjectRoot();

    const icon = importProjectIconBytes(root, "..\\..\\evil.png", PNG_DATA);

    expect(icon.sourcePath).toContain(path.join(root, ".daex", "project-icons"));
    expect(icon.sourcePath).not.toContain("..");
  });

  it("reads a picked icon for upload with its mime type and base64 bytes", async () => {
    const root = makeProjectRoot();
    const iconPath = writeFile(root, "brand.png", PNG_DATA);

    const upload = await readProjectIconForUpload(iconPath);

    expect(upload.fileName).toBe("brand.png");
    expect(upload.mimeType).toBe("image/png");
    expect(upload.dataBase64).toBe(PNG_DATA.toString("base64"));
  });

  it("rejects uploads that are the wrong type, empty, or over the remote cap", async () => {
    const root = makeProjectRoot();
    const gif = writeFile(root, "brand.gif", Buffer.from("gif"));
    const empty = writeFile(root, "empty.png", Buffer.alloc(0));
    const oversized = writeFile(root, "big.png", Buffer.alloc(REMOTE_PROJECT_ICON_UPLOAD_MAX_BYTES + 1));

    await expect(readProjectIconForUpload(gif)).rejects.toThrow(PROJECT_ICON_TYPE_ERROR);
    await expect(readProjectIconForUpload(empty)).rejects.toThrow("empty");
    await expect(readProjectIconForUpload(oversized)).rejects.toThrow(/another machine/);
  });
});
