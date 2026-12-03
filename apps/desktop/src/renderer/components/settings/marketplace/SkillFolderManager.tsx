import { useEffect, useState } from "react";
import { ArrowRight, BookOpen, CaretRight, FileText, FolderOpen, MagnifyingGlass, Trash } from "@phosphor-icons/react";
import type { MarketplaceBridge, SkillFolderChange, SkillFolderDetails, SkillFolderEntry, SkillFolderLibrary, SkillFolderReview, SkillFolderScope } from "../../../../shared/marketplace";
import { Dialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernSection } from "../primitives";
import { showToast } from "../../app/toast/toastStore";
import MarketplaceMarkdown from "./MarketplaceMarkdown";

const scopeName = { project: "Repository", global: "Global", library: "Marketplace" } as const;
function message(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Couldn’t read the skill.";
}
function childPath(root: string, name: string) { return root + (root.includes("\\") ? "\\" : "/") + name; }

function SkillDetail({ entry, library, request, close, changed }: {
  entry: SkillFolderEntry; library: SkillFolderLibrary; request: MarketplaceBridge; close: () => void; changed: (scope: SkillFolderEntry["scope"]) => void;
}) {
  const [details, setDetails] = useState<SkillFolderDetails | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const destinations = (["global", "project"] as const).filter((scope) => {
    const root = library[scope];
    return root && childPath(root, entry.name) !== entry.location;
  });
  const [destination, setDestination] = useState<SkillFolderScope>(() =>
    destinations.find((s) => s !== entry.scope) ?? destinations[0] ?? "global");
  const targetRoot = library[destination];
  const target = targetRoot ? childPath(targetRoot, entry.name) : null;
  const occupied = library.entries.some((s) => s.location === target);
  const destLabel = destination === "global" ? "global skills" : "repository skills";
  const [proposal, setProposal] = useState<{ change: SkillFolderChange; review: SkillFolderReview } | null>(null);
  useEffect(() => {
    let active = true;
    void request({ action: "skillDetails", id: entry.id, context: library.context }).then((result) => {
      if (active && result.action === "skillDetails") setDetails(result.details);
    }, (cause) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [entry.id, library.context, request, retry]);

  async function prepare(operation: SkillFolderChange["operation"]) {
    if (busy) return;
    setBusy(true); setError("");
    const change: SkillFolderChange = { id: entry.id, context: library.context, operation, ...(operation !== "delete" && { destination }) };
    try {
      const result = await request({ action: "reviewSkillFolder", ...change });
      if (result.action === "reviewSkillFolder") setProposal({ change, review: result.review });
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function apply() {
    if (!proposal || busy) return;
    setBusy(true); setError("");
    try {
      await request({ action: "changeSkillFolder", ...proposal.change, digest: proposal.review.digest });
      const verb = proposal.change.operation;
      showToast({ tone: "success", title: verb === "delete" ? `${entry.name} moved to Trash` : `${entry.name} ${verb === "copy" ? "copied" : "moved"} to ${destLabel}` });
      changed(verb === "delete" ? entry.scope : destination);
    } catch (cause) { setError(message(cause)); setProposal(null); } finally { setBusy(false); }
  }
  const op = proposal?.change.operation;
  const action = op === "delete" ? "Move to Trash" : `${op === "copy" ? "Copy" : "Move"} to ${destLabel}`;
  return <Dialog open size="lg" title={entry.name} icon={<BookOpen size={18} weight="duotone" />} onOpenChange={(open) => { if (!open && !busy) close(); }}
    dismissible={!busy} actions={proposal ? [{ label: busy ? "Working…" : action, disabled: busy, onClick: () => void apply() },
      { label: "Back", disabled: busy, onClick: () => setProposal(null) }] : []}>
    <div className="ade-skill-detail">
      {error && <Banner layout="inline" model={{ id: "skill-detail-error", tone: "error", title: error,
        ...(!details && { actions: [{ label: "Retry", onClick: () => { setError(""); setRetry((v) => v + 1); } }] }) }} />}
      {!details && !error && <p role="status">Reading skill…</p>}
      {details && <>{!proposal && details.description && <p className="ade-skill-description">{details.description}</p>}
        {proposal && <h3>{op === "delete" ? "Delete this skill folder?" : op === "move" ? "Review this move" : "Review this copy"}</h3>}
        <dl className="ade-skill-paths"><div><dt>Current folder</dt><dd><strong>{entry.origin ?? scopeName[entry.scope]}</strong><code>{entry.location}</code></dd></div>
          {proposal && <div><dt>Destination</dt><dd><strong>{op === "delete" ? "System Trash" : scopeName[destination]}</strong><code>{proposal.review.to}</code></dd></div>}</dl>
        {proposal && <p>{op === "delete" ? "The entire folder and its reference files go to this computer’s Trash." : op === "copy" ? "The original stays in its current folder. Changes to either copy are independent." :
          entry.scope === "library" ? "The files move to the chosen folder and this Marketplace pin is removed." : "The files are copied to the destination, then the original folder goes to Trash."}</p>}
        {!proposal && <details className="ade-skill-disclosure" open={details.instructions.length <= 500}><summary><BookOpen size={15} /> Skill instructions</summary>
          <div className="ade-marketplace-reading"><MarketplaceMarkdown text={details.instructions.slice(0, 24_000)} /></div>
          {details.instructions.length > 24_000 && <p>Open SKILL.md in the current folder to read the complete instructions.</p>}</details>}
        <details className="ade-skill-disclosure"><summary><FileText size={15} />{details.files.length} {details.files.length === 1 ? "file" : "files"} <small>{(details.bytes / 1024).toFixed(1)} KB</small></summary>
          <ul>{details.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul></details>
        {!proposal && <>{destinations.length > 0 && <section className="ade-skill-transfer">
          <label>Destination<select value={destination} onChange={(e) => setDestination(e.target.value as SkillFolderScope)} disabled={busy}>
            {destinations.map((scope) => <option key={scope} value={scope}>{scopeName[scope]} skills</option>)}</select></label>
          <code>{target}</code>
          <p>{occupied ? "A skill folder already exists at this destination." : "Copy keeps the original. Move removes it from its current location."}</p>
          <div className="ade-marketplace-actions"><button type="button" className="ade-modern-btn" disabled={occupied || busy} onClick={() => void prepare("copy")}>Copy to {destLabel}</button>
            <button type="button" className="ade-modern-btn" disabled={occupied || busy} onClick={() => void prepare("move")}>Move to {destLabel} <ArrowRight size={13} /></button></div>
        </section>}
        {entry.scope !== "library" && <button className="ade-skill-delete" type="button" disabled={busy} onClick={() => void prepare("delete")}><Trash size={14} /> Delete skill…</button>}
        </>}
      </>}
    </div>
  </Dialog>;
}

export default function SkillFolderManager({ request, onChanged }: { request: MarketplaceBridge; onChanged: () => void }) {
  const [library, setLibrary] = useState<SkillFolderLibrary | null>(null);
  const [filter, setFilter] = useState<SkillFolderEntry["scope"]>("project");
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<SkillFolderEntry | null>(null);
  useEffect(() => {
    let active = true;
    void request({ action: "skillFolders" }).then((result) => {
      if (!active || result.action !== "skillFolders") return;
      setLibrary(result.library); setError("");
      if (!result.library.project) setFilter((scope) => scope === "project" ? "global" : scope);
    }, (cause) => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [request, version]);
  const shown = library?.entries.filter((item) => item.scope === filter && [item.name, item.location].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <ModernSection group="marketplace-skill-folders" title="Skill folders" hint="Read instructions, copy or move skills between folders, and remove skills from this computer.">
    <div className="ade-marketplace-preview-tools"><div className="ade-ca-tabs">{(["project", "global", "library"] as const).map((scope) =>
      <button type="button" key={scope} className="ade-ca-tab" disabled={scope === "project" && !!library && !library.project} aria-pressed={filter === scope} data-picked={filter === scope} onClick={() => setFilter(scope)}>{scopeName[scope]}</button>)}</div>
      <label className="ade-ca-search"><MagnifyingGlass size={14} /><input type="search" aria-label="Find a skill" placeholder="Find a skill" value={query} onChange={(e) => setQuery(e.target.value)} /></label></div>
    {error && <Banner layout="inline" model={{ id: "skill-folders-error", tone: "error", title: error, actions: [{ label: "Retry", onClick: () => setVersion((v) => v + 1) }] }} />}
    {!library && !error && <p role="status">Reading skill folders…</p>}
    <ul className="ade-skill-list">{shown?.map((entry) => <li key={entry.id}><button type="button" onClick={() => setSelection(entry)} aria-label={`Manage ${entry.name}`}>
      <FolderOpen size={20} weight="duotone" /><span><strong>{entry.name}</strong><small>{entry.origin ?? entry.location.split(/[\\/]/).slice(-3,-1).join("/")}</small></span><CaretRight size={15} /></button></li>)}</ul>
    {shown?.length === 0 && !error && <p>{query ? "No matching skills." : "No skills in this location."}</p>}
    {selection && library && <SkillDetail entry={selection} library={library} request={request} close={() => setSelection(null)} changed={(scope) => {
      setSelection(null); setFilter(scope); setVersion((v) => v + 1); onChanged();
    }} />}
  </ModernSection>;
}
