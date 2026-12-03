import { useState } from "react";
import { ArrowClockwise, BookOpen, BracketsCurly, CaretDown, FileText, GitBranch, GitCommit, MagnifyingGlass, Package, Plus, Storefront, Trash } from "@phosphor-icons/react";
import { OFFICIAL_MARKETPLACE, type MarketplaceBrowse, type MarketplaceInputSource } from "../../../../shared/marketplace";
import { confirmDialog, Dialog } from "../../ui/dialog";
import { itemType } from "./MarketplaceBrowse";
import MarketplaceMarkdown from "./MarketplaceMarkdown";
import { sourceKey } from "./useMarketplaceCatalogs";

function shortRef(source: MarketplaceInputSource) {
  return (source.ref || "HEAD").replace(/^refs\/(tags|heads)\//, "");
}

function SourceManifest({ snapshot, review }: { snapshot: MarketplaceBrowse; review: (id: string) => void }) {
  const { catalog, docs } = snapshot;
  const document = docs?.manifest;
  const kinds = new Set(catalog.items.map((item) => item.type));
  let raw = document?.text ?? "";
  if (raw && !document?.truncated) {
    try { raw = JSON.stringify(JSON.parse(raw), null, 2); } catch { /* Preserve the original bytes if the representation is incomplete. */ }
  }
  return <div className="ade-source-manifest">
    <header><div><BracketsCurly size={19} /><strong>{document?.path.split("/").at(-1) ?? "Discovered skills"}</strong></div>
      <span>{catalog.items.length} {catalog.items.length === 1 ? "item" : "items"} · {kinds.size} {kinds.size === 1 ? "type" : "types"}</span></header>
    <ul>{catalog.items.map((item) => {
      const meta = itemType(item.type);
      const Icon = meta?.icon ?? Package;
      const title = item.title || item.id.replaceAll("-", " ").replace(/^./, (s) => s.toUpperCase());
      return <li key={item.id}><button className="ade-manifest-review" type="button" disabled={!item.supported} aria-label={`Review ${title}`} onClick={() => review(item.id)}>
        <span className="ade-marketplace-mark" data-type={item.type}><Icon size={18} weight="duotone" /></span>
        <span className="ade-source-manifest-item"><strong>{title}</strong><code>{item.path || "SKILL.md"}</code></span>
        <span>{meta?.label ?? item.type}{item.supported ? " ›" : " · unavailable"}</span></button>
      </li>;
    })}</ul>
    {document && <details className="ade-source-code"><summary><BracketsCurly size={14} /> View manifest JSON <CaretDown size={12} /></summary>
      <pre tabIndex={0}>{raw}</pre>{document.truncated && <p>Only the first 32 KB can be shown.</p>}</details>}
  </div>;
}

export default function MarketplaceSourceManager({ sources, results, onClose, add, remove, refresh, canAdd, review }: {
  sources: MarketplaceInputSource[]; results: Record<string, { catalog?: MarketplaceBrowse; error?: string }>;
  review: (source: MarketplaceInputSource, id: string, commit: string) => void;
  onClose: () => void; add: () => void; remove: (entry: MarketplaceInputSource) => void;
  refresh: (entry: MarketplaceInputSource) => void; canAdd: boolean;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(sourceKey(sources[0]));
  const [openTab, setTab] = useState<"readme" | "manifest" | null>(null);
  const visible = sources.filter((s) => [s.url, s.ref, s.folder, results[sourceKey(s)]?.catalog?.catalog.name].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const source = visible.find((s) => sourceKey(s) === selected) ?? visible[0];
  const result = source && results[sourceKey(source)];
  const snapshot = result?.catalog;
  const readme = snapshot?.docs?.readme;
  const tab = openTab ?? (readme ? "readme" : "manifest");
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title="Manage marketplaces" icon={<Storefront size={18} />}
    width="min(940px, 95vw)" height="min(640px, 87vh)" bodyPadding={false} bodyStyle={{ flex: 1, minHeight: 0, display: "flex" }}>
    <div className="ade-marketplace-source-manager">
      <aside className="ade-source-rail">
        <label className="ade-ca-search"><MagnifyingGlass size={15} /><input type="search" aria-label="Search marketplaces" placeholder="Find a marketplace" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <nav aria-label="Marketplace sources">{visible.map((s) => <button type="button" key={sourceKey(s)} aria-pressed={s === source} onClick={() => { setSelected(sourceKey(s)); setTab(null); }}>
          <GitBranch size={18} /><span><strong>{results[sourceKey(s)]?.catalog?.catalog.name ?? s.url.split("/").at(-1)}</strong>
            <small title={s.url}>{s.url.replace(/^https:\/\/(?:github\.com\/)?/, "")}</small>{(s.ref || s.folder) && <small>{[shortRef(s), s.folder].filter(Boolean).join(" / ")}</small>}</span></button>)}</nav>
        <button className="ade-modern-btn ade-source-add" type="button" onClick={add} disabled={!canAdd}><Plus size={14} /> Add Git source</button>
      </aside>
      <section className="ade-source-detail" aria-label="Marketplace details" key={source ? sourceKey(source) : ""}>{!source ? <p>No matching marketplaces.</p> : <>
        <header className="ade-source-header"><div className="ade-source-headline"><span className="ade-source-symbol"><Storefront size={24} weight="duotone" /></span>
          <div><small className="ade-source-origin">{source.url === OFFICIAL_MARKETPLACE && source === sources[0] ? "Official" : "Unverified"} · {source.url.replace(/^https:\/\/(?:github\.com\/)?/, "")}</small>
            <h3>{snapshot?.catalog.name ?? source.url.split("/").at(-1)}</h3></div>
          <button className="kit-card-head-action" type="button" aria-label="Refresh selected marketplace" title="Refresh" onClick={() => refresh(source)}><ArrowClockwise size={16} /></button>
          {source !== sources[0] && <button className="kit-card-head-action" type="button" aria-label="Remove selected marketplace" title="Remove source" onClick={async () => {
            if (await confirmDialog({ title: "Remove marketplace?", message: source.url, confirmLabel: "Remove", destructive: true })) remove(source);
          }}><Trash size={16} /></button>}
        </div><p>{snapshot?.catalog.description}</p>
        <details className="ade-source-revision"><summary><GitBranch size={13} />{shortRef(source)}{snapshot && <><GitCommit size={14} /><code>{snapshot.commit.slice(0, 9)}</code></>}<CaretDown size={12} /></summary>
          <dl className="ade-marketplace-details">{[["Repository", source.url], ["Revision", snapshot?.commit], ["Folder", source.folder]].map(([key, value]) => value ? <div key={key}><dt>{key}</dt><dd>{value}</dd></div> : null)}</dl>
        </details></header>
        {snapshot ? <><div className="ade-source-tabs" aria-label="Repository documents">{(["readme", "manifest"] as const).map((id) => {
          const Icon = id === "readme" ? BookOpen : BracketsCurly;
          return <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={15} />{id === "readme" ? "README" : "Manifest"}</button>;
        })}</div>
          <div className="ade-source-document" key={tab} tabIndex={0}>{tab === "manifest" ? <SourceManifest snapshot={snapshot} review={(id) => review(source, id, snapshot.commit)} /> : readme ?
            <><div className="ade-source-file"><FileText size={13} />{readme.path}</div><div className="ade-marketplace-reading"><MarketplaceMarkdown text={readme.text} /></div>{readme.truncated && <p>README exceeds the preview limit.</p>}</> : <p>No README in this catalog folder.</p>}</div></>
          : <p role="status">{result?.error || "Reading catalog…"} {result?.error && <button className="ade-modern-btn" onClick={() => refresh(source)}>Retry</button>}</p>}
      </>}</section>
    </div>
  </Dialog>;
}
