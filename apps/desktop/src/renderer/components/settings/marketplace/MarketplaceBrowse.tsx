import { useState, type ReactNode } from "react";
import { BookOpen, ChatText, MagnifyingGlass, Palette, Plugs, Storefront } from "@phosphor-icons/react";
import type { MarketplaceBrowse, MarketplaceInputSource } from "../../../../shared/marketplace";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { IntegrationHero } from "../integrations/IntegrationChrome";
import type { IntegrationHeroBrand } from "../integrations/integrationBrand";
import { PROVIDER_STARTERS, providerStarterFile } from "./providerStarters";
import { sourceKey } from "./useMarketplaceCatalogs";
import "../integrations/connectApps.css";

export const ITEM_TYPES = {
  skill: { label: "Skill", icon: BookOpen, effect: "Adds instructions and reference files. Repository, personal folder, and bundled skills keep priority over a library skill of the same name." },
  prompt: { label: "Prompt", icon: ChatText, effect: "Saves text you can open in an editable chat draft." },
  theme: { label: "Theme", icon: Palette, effect: "Saves a theme you can apply in Appearance." },
  "custom-provider": { label: "Custom provider", icon: Plugs, effect: "Saves a provider template in your library. Configure it to review its harness, model, reasoning settings and sign-in before saving a separate custom provider to your account." },
} satisfies Record<string, { label: string; icon: typeof BookOpen; effect: string }>;

export function itemType(type: string) {
  return Object.hasOwn(ITEM_TYPES, type) ? ITEM_TYPES[type as keyof typeof ITEM_TYPES] : undefined;
}

const brand: IntegrationHeroBrand = {
  label: "Marketplace",
  tagline: "Skills, prompts, themes and custom providers for your projects.",
  accent: "#65d1bd",
  banner: { background: "#173e42" },
  logo: { kind: "solid", face: "#d0fff0", side: "#237260", size: 66, mark: (size) => <Storefront size={size} weight="duotone" /> },
};

export function MarketplaceHero({ manage, sourceCount }: { manage: () => void; sourceCount: number }) {
  return <IntegrationHero brand={brand} anchor="marketplace-library" group="marketplace"
    art={<img src="./scenes/signin/mountain-vista.webp" alt="" className="ade-ig-hero-art ade-marketplace-hero-art" />}
    status={{ tone: "neutral", label: `${sourceCount} Git ${sourceCount === 1 ? "source" : "sources"}` }}
    panel={<button type="button" className="ade-modern-btn" onClick={manage}>Manage marketplaces</button>} />;
}

function CatalogItem({ title, description, mark, action, onClick }: {
  title: string; description: string; mark: ReactNode; action: string; onClick?: () => void;
}) {
  return <button type="button" className="ade-ca-row" disabled={!onClick} onClick={onClick}>
    {mark}<span className="ade-ca-row-text"><span className="ade-ca-row-name">{title}</span>
      <span className="ade-ca-row-desc" title={description}>{description}</span></span>
    <span className="ade-ca-row-connect">{action}</span>
  </button>;
}

export function BrowseItems({ sources, results, refresh, preview, configure, busy }: {
  sources: MarketplaceInputSource[];
  results: Record<string, { catalog?: MarketplaceBrowse; error?: string }>;
  refresh: (source: MarketplaceInputSource) => void;
  preview: (source: MarketplaceInputSource, id: string) => void;
  configure: (file: string) => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const search = query.toLocaleLowerCase().trim();
  const matches = (type: string, name: string) => (!kind || type === kind) && (!search || name.toLocaleLowerCase().includes(search));
  const groups = sources.map((source) => {
    const result = results[sourceKey(source)];
    const catalog = result?.catalog;
    const items = catalog?.catalog.items.filter((item) => matches(item.type,
      [item.id, item.id.replaceAll("-", " "), itemType(item.type)?.label ?? item.type, catalog.catalog.name, source.url].join(" "))) ?? [];
    return { source, result, catalog, items };
  });
  const starters = PROVIDER_STARTERS.filter((item) => matches("custom-provider", `${item.name} ${item.model} custom provider`));
  return <div className="ade-ig-home ade-ca-home">
    <label className="ade-ca-search"><MagnifyingGlass size={16} aria-hidden />
      <input type="search" aria-label="Search Marketplace" placeholder="Search Marketplace" value={query} onChange={(e) => setQuery(e.target.value)} />
    </label>
    <div className="ade-marketplace-kinds" aria-label="Item types">
      {[["", "All"], ["skill", "Skills"], ["prompt", "Prompts"], ["theme", "Themes"], ["custom-provider", "Custom providers"]].map(([id, label]) =>
        <button type="button" className="ade-ca-tab" data-picked={kind === id} aria-pressed={kind === id} key={id} onClick={() => setKind(id)}>{label}</button>)}
    </div>
    {groups.map(({ source, result, catalog, items }) => {
      if (!catalog) return <div key={sourceKey(source)} className="ade-marketplace-source-status" role="status">
        {result?.error ? <>Couldn’t load {source.url}. <button className="ade-modern-btn" title={result.error} onClick={() => refresh(source)}>Retry</button></> : <>Reading {source.url}…</>}
      </div>;
      if (!items.length) return null;
      return <section key={sourceKey(source)} className="ade-ca-group"><h3 className="ade-ca-group-label">{catalog.catalog.name} <small title={source.url}>{catalog.source.publisher ?? source.url}</small></h3>
        <div className="ade-ca-grid">{items.map((item) => {
          const meta = itemType(item.type);
          const Icon = meta?.icon ?? BookOpen;
          return <CatalogItem key={item.id} title={item.id.replaceAll("-", " ")} description={`${meta?.label ?? item.type} · ${catalog.catalog.name}`}
            mark={<span className="ade-ca-mark ade-marketplace-mark" data-type={item.type}><Icon size={22} weight="duotone" /></span>}
            action={item.supported ? "Review" : "Unavailable"} onClick={item.supported && !busy ? () => preview(catalog.source, item.id) : undefined} />;
        })}</div>
      </section>;
    })}
    {starters.length > 0 && <section className="ade-ca-group"><h3 className="ade-ca-group-label">Built-in custom providers</h3>
      <div className="ade-ca-grid">{starters.map((starter) =>
        <CatalogItem key={starter.name} title={starter.name} description={starter.model}
          mark={<span className="ade-ca-mark ade-marketplace-mark" data-type="custom-provider"><ProviderLogo family={starter.family} size={24} /></span>}
          action="Configure" onClick={() => configure(providerStarterFile(starter))} />)}</div>
    </section>}
    {!starters.length && groups.every(({ result, items }) => result && !items.length) && <p className="ade-ca-empty">No matching items in the available catalogs.</p>}
  </div>;
}
