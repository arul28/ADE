/**
 * Real app icons for connected apps. Every curated app and Mac app has its art
 * in the bundle, drawn to the tile's edges, so an icon shows offline and needs
 * no request. Only an app from the live catalogue loads its logo from Composio.
 */
import { useState } from "react";
import { composioLogoUrl } from "../../../../shared/composioConnections";
import type { MacAppId } from "../../../../shared/types/macAppsIntegration";
import "./appIcons.css";

const ART = import.meta.glob<string>("../../../assets/app-icons/*.{webp,svg}", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
});

function artUrl(file: string): string | undefined {
  return ART[`../../../assets/app-icons/${file}`];
}

function Tile({ src, size }: { src: string; size: number }) {
  return (
    <span className="ade-app-icon" style={{ width: size, height: size }} aria-hidden>
      <img src={src} alt="" width={size} height={size} draggable={false} />
    </span>
  );
}

/** One letter on a plain tile, for an app whose art is missing or fails. */
function Monogram({ name, size }: { name: string; size: number }) {
  return (
    <span
      className="ade-app-icon"
      data-remote="true"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      aria-hidden
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

export function MacAppIcon({ id, size = 40 }: { id: MacAppId; size?: number }) {
  const bundled = artUrl(`mac-${id}.svg`);
  const [failedId, setFailedId] = useState<MacAppId | null>(null);
  // An empty src asks the page for itself, so a missing file shows a letter.
  if (!bundled || failedId === id) return <Monogram name={id} size={size} />;
  return (
    <span className="ade-app-icon" style={{ width: size, height: size }} aria-hidden>
      <img
        src={bundled}
        alt=""
        width={size}
        height={size}
        draggable={false}
        onError={() => setFailedId(id)}
      />
    </span>
  );
}

export function ComposioAppIcon({ slug, name, size = 40 }: { slug: string; name: string; size?: number }) {
  const bundled = artUrl(`${slug.trim().toLowerCase()}.webp`);
  const [failedSlug, setFailedSlug] = useState<string | null>(null);
  if (bundled) return <Tile src={bundled} size={size} />;
  return (
    <span className="ade-app-icon" data-remote="true" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden>
      {failedSlug === slug
        ? name.trim().charAt(0).toUpperCase()
        : <img src={composioLogoUrl(slug)} alt="" loading="lazy" draggable={false} onError={() => setFailedSlug(slug)} />}
    </span>
  );
}
