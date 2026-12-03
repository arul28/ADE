import { useState, type ReactNode } from "react";
import { BookOpen, ChatText, GearSix, MagnifyingGlass, Palette, Path, Plugs, Storefront } from "@phosphor-icons/react";
import { OFFICIAL_MARKETPLACE, type MarketplaceBrowse, type MarketplaceInputSource } from "../../../../shared/marketplace";
import { BRAND } from "../../../../shared/brand";
import { Dialog } from "../../ui/dialog";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { IntegrationHero } from "../integrations/IntegrationChrome";
import type { IntegrationHeroBrand } from "../integrations/integrationBrand";
import { PROVIDER_STARTERS, providerStarterFile } from "./providerStarters";
import { sourceKey } from "./useMarketplaceCatalogs";
import "../integrations/connectApps.css";

export const ITEM_TYPES = {
  skill: { label: "Skill", icon: BookOpen, effect: "Adds instructions and reference files. Repository, personal folder, and bundled skills keep priority over a library skill of the same name." },
  path: { label: "Path", icon: Path, effect: `Saves a Path: steps with checks that ${BRAND.NAME} enforces once a chat starts it. Its script checks run their commands in the chat's lane, so read every script before you install it.` },
  prompt: { label: "Prompt", icon: ChatText, effect: "Saves text you can open in an editable chat draft." },
  theme: { label: "Theme", icon: Palette, effect: "Saves a theme you can apply in Appearance." },
  "custom-provider": { label: "Custom provider", icon: Plugs, effect: "Saves a provider template in your library. Configure it to review its harness, model, reasoning settings and sign-in before saving a separate custom provider to your account." },
} satisfies Record<string, { label: string; icon: typeof BookOpen; effect: string }>;

export function itemType(type: string) {
  return Object.hasOwn(ITEM_TYPES, type) ? ITEM_TYPES[type as keyof typeof ITEM_TYPES] : undefined;
}

const brand: IntegrationHeroBrand = {
  label: "Marketplace",
  tagline: "Skills, Paths, prompts, themes and custom providers for your projects.",
  accent: "#65d1bd",
  banner: { background: "#173e42" },
  logo: { kind: "solid", face: "#d0fff0", side: "#237260", size: 66, mark: (size) => <Storefront size={size} weight="duotone" /> },
};

export function MarketplaceHero({ manage, sourceCount }: { manage: () => void; sourceCount: number }) {
  return <IntegrationHero className="ade-marketplace-hero" brand={brand} anchor="marketplace-library" group="marketplace"
    art={<img src="./scenes/signin/mountain-vista.webp" alt="" className="ade-ig-hero-art ade-marketplace-hero-art" />}
    status={{ tone: "neutral", label: `${sourceCount} Git ${sourceCount === 1 ? "source" : "sources"}` }}
    panel={<button type="button" className="ade-modern-btn ade-marketplace-manage" onClick={manage}><GearSix size={13} /> Manage marketplaces</button>} />;
}

function CatalogItem({ title, description, mark, detail, onReview, onInstall, busy }: {
  title: string; description: string; mark: ReactNode; detail: string; onReview: () => void; onInstall?: () => void; busy: boolean;
}) {
  return <article className="kit-card ade-marketplace-item">
    <button type="button" className="ade-marketplace-item-open" title={description} onClick={onReview} disabled={busy} aria-label={`Review ${title}`}>
      {mark}<span className="ade-marketplace-item-text"><strong>{title}</strong><span>{description}</span></span>
    </button>
    <div className="ade-marketplace-item-footer">
      <span className="ade-marketplace-item-detail" title={detail}>{detail}</span>
      <button type="button" className="kit-card-head-action" onClick={onReview} disabled={busy}>Review</button>
      <button type="button" className="ade-modern-btn" onClick={onInstall} disabled={busy || !onInstall}>Quick install</button>
    </div>
  </article>;
}

export function BrowseItems({ sources, results, refresh, preview, configure, busy }: {
  sources: MarketplaceInputSource[];
  results: Record<string, { catalog?: MarketplaceBrowse; error?: string }>;
  refresh: (source: MarketplaceInputSource) => void;
  preview: (source: MarketplaceInputSource, id: string, quick: boolean) => void;
  configure: (file: string) => void;
  busy: boolean;
}) {
  const [unavailable, setUnavailable] = useState<{ name: string; type: string; path: string; url: string; commit: string } | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const search = query.toLocaleLowerCase().trim();
  const matches = (type: string, name: string) => (!kind || type === kind) && (!search || name.toLocaleLowerCase().includes(search));
  const groups = sources.map((source) => {
    const result = results[sourceKey(source)];
    const catalog = result?.catalog;
    const items = catalog?.catalog.items.filter((item) => matches(item.type,
      [item.title, item.description, item.id, item.id.replaceAll("-", " "), itemType(item.type)?.label ?? item.type, catalog.catalog.name, source.url].join(" "))) ?? [];
    return { source, result, catalog, items };
  });
  const starters = PROVIDER_STARTERS.filter((item) => matches("custom-provider", `${item.name} ${item.model} custom provider`));
  return <div className="ade-ig-home ade-ca-home">
    <label className="ade-ca-search"><MagnifyingGlass size={16} aria-hidden />
      <input type="search" aria-label="Search Marketplace" placeholder="Search Marketplace" value={query} onChange={(e) => setQuery(e.target.value)} />
    </label>
    <div className="ade-marketplace-kinds" aria-label="Item types">
      {[["", "All"], ["skill", "Skills"], ["path", "Paths"], ["prompt", "Prompts"], ["theme", "Themes"], ["custom-provider", "Custom providers"]].map(([id, label]) =>
        <button type="button" className="ade-ca-tab" data-picked={kind === id} aria-pressed={kind === id} key={id} onClick={() => setKind(id)}>{label}</button>)}
    </div>
    {groups.map(({ source, result, catalog, items }) => {
      if (!catalog) return <div key={sourceKey(source)} className="ade-marketplace-source-status" role="status">
        {result?.error ? <>Couldn’t load {source.url}. <button className="ade-modern-btn" title={result.error} onClick={() => refresh(source)}>Retry</button></> : <>Reading {source.url}…</>}
      </div>;
      if (!items.length) return null;
      return <section key={sourceKey(source)} className="ade-ca-group"><h3 className="ade-ca-group-label">{catalog.catalog.name}</h3>
        <p className="ade-marketplace-byline" title={source.url}>{source.url === OFFICIAL_MARKETPLACE ? "Official catalog" : "Unverified source"} · {catalog.source.publisher ?? source.url} · {catalog.commit.slice(0, 9)}</p>
        <div className="ade-ca-grid">{items.map((item) => {
          const meta = itemType(item.type);
          const Icon = meta?.icon ?? BookOpen;
          const title = item.title || item.id.replaceAll("-", " ").replace(/^./, (initial) => initial.toUpperCase());
          return <CatalogItem key={item.id} title={title} description={item.description || `${meta?.label ?? item.type} published in ${catalog.catalog.name}.`}
            mark={<span className="ade-ca-mark ade-marketplace-mark" data-type={item.type}><Icon size={22} weight="duotone" /></span>}
            detail={`${meta?.label ?? item.type} · ${item.path}`} busy={busy}
            onReview={() => {
              if (item.supported) preview(catalog.source, item.id, false);
              else setUnavailable({ name: title, type: item.type, path: item.path, url: source.url, commit: catalog.commit });
            }} onInstall={item.supported ? () => preview(catalog.source, item.id, true) : undefined} />;
        })}</div>
      </section>;
    })}
    {starters.length > 0 && <section className="ade-ca-group"><h3 className="ade-ca-group-label">From {BRAND.NAME}</h3>
      <p className="ade-marketplace-byline">Built-in custom providers</p>
      <div className="ade-ca-grid">{starters.map((starter) =>
        <CatalogItem key={starter.name} title={starter.name} description={`Use ${starter.modelLabel} with your ${starter.provider === "codex" ? "ChatGPT" : "Claude"} sign-in.`}
          mark={<span className="ade-ca-mark ade-marketplace-mark" data-type="custom-provider"><ProviderLogo family={starter.harness} size={22} /><span className="ade-marketplace-model-mark"><ProviderLogo family={starter.family} size={15} /></span></span>}
          detail="Built-in custom provider" busy={busy} onReview={() => configure(providerStarterFile(starter))} onInstall={() => configure(providerStarterFile(starter))} />)}</div>
    </section>}
    <Dialog open={!!unavailable} onOpenChange={(open) => { if (!open) setUnavailable(null); }} title={unavailable?.name ?? "Catalog item"}>
      {unavailable && <><p>This version can list {unavailable.type} items. File preview and installation are unavailable for this kind.</p>
        <dl className="ade-marketplace-details">{[["Source", unavailable.url], ["Revision", unavailable.commit], ["Path", unavailable.path]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></>}
    </Dialog>
    {!starters.length && groups.every(({ result, items }) => result && !items.length) && <p className="ade-ca-empty">No matching items in the available catalogs.</p>}
  </div>;
}
