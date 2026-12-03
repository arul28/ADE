import { useEffect, useState } from "react";
import { FolderOpen, MagnifyingGlass } from "@phosphor-icons/react";
import type { MarketplaceBridge, SkillFolderChange, SkillFolderEntry, SkillFolderLibrary, SkillFolderReview } from "../../../../shared/marketplace";
import { Dialog } from "../../ui/dialog";
import { Banner } from "../../ui/notice";
import { ModernRow, ModernRows, ModernSection, SettingsSectionAction } from "../primitives";
import { showToast } from "../../app/toast/toastStore";

export default function SkillFolderManager({ request, onChanged }: { request: MarketplaceBridge; onChanged: () => void }) {
  const [library, setLibrary] = useState<SkillFolderLibrary | null>(null);
  const [filter, setFilter] = useState<"project" | "global" | "library">("project");
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<SkillFolderEntry | null>(null);
  const [proposal, setProposal] = useState<{ change: SkillFolderChange; review: SkillFolderReview } | null>(null);
  useEffect(() => {
    let active = true;
    void request({ action: "skillFolders" }).then((value) => {
      if (!active || value.action !== "skillFolders") return;
      setLibrary(value.library);
      if (!value.library.project) setFilter("global");
    }, (err) => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [request, version]);

  function close() { if (!busy) { setSelection(null); setProposal(null); setError(""); } }
  async function prepare(operation: SkillFolderChange["operation"], destination?: SkillFolderChange["destination"]) {
    if (!library || !selection || busy) return;
    setBusy(true); setError(""); setProposal(null);
    const change = { context: library.context, id: selection.id, operation, destination };
    try {
      const value = await request({ action: "reviewSkillFolder", ...change });
      if (value.action === "reviewSkillFolder") setProposal({ change, review: value.review });
    } catch (cause) { setError(String(cause)); } finally { setBusy(false); }
  }
  async function apply() {
    if (!proposal || busy) return;
    setBusy(true); setError("");
    try {
      await request({ action: "changeSkillFolder", ...proposal.change, digest: proposal.review.digest });
      setSelection(null); setProposal(null); setVersion((v) => v + 1); onChanged();
      showToast({ tone: "success", title: proposal.change.operation === "delete" ? "Skill moved to Trash" : proposal.change.operation === "move" ? "Skill moved" : "Skill copied" });
    } catch (cause) { setError(String(cause)); setProposal(null); setVersion((v) => v + 1); } finally { setBusy(false); }
  }
  const notice = error && <Banner layout="inline" model={{ id: "marketplace-skill-error", tone: "error", title: error, actions: [{ label: "Retry", onClick: () => { setError(""); setVersion((v) => v + 1); } }] }} />;
  const shown = library?.entries.filter((item) => item.scope === filter && [item.name, item.location].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <ModernSection group="marketplace-skill-folders" title="Skill folders" hint="Manage SKILL.md directories and their reference files on this computer.">
    <div className="ade-marketplace-preview-tools"><div className="ade-ca-tabs">{(["project", "global", "library"] as const).map((scope) =>
      <button type="button" key={scope} className="ade-ca-tab" disabled={scope === "project" && !!library && !library.project} aria-pressed={filter === scope} data-picked={filter === scope} onClick={() => setFilter(scope)}>
        {{ project: "Repository", global: "Global", library: "Marketplace" }[scope]}</button>)}</div>
      <label className="ade-ca-search"><MagnifyingGlass size={14} /><input type="search" aria-label="Find a skill" placeholder="Find a skill" value={query} onChange={(e) => setQuery(e.target.value)} /></label></div>
    {!selection && notice}
    {!library && !error && <p role="status">Reading skill folders…</p>}
    <ModernRows>{shown?.map((entry) => <ModernRow key={entry.id} title={entry.name} hint={entry.origin ? `${entry.origin} · ${entry.location}` : entry.location} icon={<FolderOpen size={16} />}
      control={<SettingsSectionAction label="Manage" onClick={() => { setSelection(entry); setProposal(null); setError(""); }} />} />)}
      {shown?.length === 0 && <ModernRow title={query ? "No matching skills" : "No skills in this location"} />}</ModernRows>
    <Dialog open={!!selection} onOpenChange={(open) => { if (!open) close(); }} title={selection?.name ?? "Manage skill"}
      actions={proposal ? [{ label: busy ? "Working…" : proposal.change.operation === "delete" ? "Move to Trash" : proposal.change.operation === "copy" ? "Copy skill" : "Move skill", disabled: busy, onClick: () => void apply() }] : []}>
      {selection && library && <div className="ade-marketplace-dialog">
        <p className="ade-marketplace-status">{selection.location}</p>
        {notice}
        {proposal ? <><p>{proposal.change.operation === "delete" ? "The entire skill folder will move to this computer’s Trash." : `Destination: ${proposal.review.to}`}</p>
          {proposal.change.operation === "move" && <p>{selection.scope === "library" ? "The selected Marketplace pin will be uninstalled after its files are copied." : "The original goes to Trash after the copy succeeds."}</p>}
          <details><summary>{proposal.review.files.length} files · {proposal.review.bytes.toLocaleString()} bytes</summary>
            <ul>{proposal.review.files.map((f) => <li key={f}>{f}</li>)}</ul></details>
          <SettingsSectionAction label="Change action" onClick={() => setProposal(null)} /></> : <>
          {(["global", "project"] as const).map((scope) => {
            const target = scope === "global" ? library.global : library.project;
            if (!target || selection.location === target + (target.includes("\\") ? "\\" : "/") + selection.name) return null;
            const label = scope === "global" ? "Global skills" : "Repository skills";
            return <ModernRow key={scope} title={label} hint={target} control={<div className="ade-marketplace-actions">
              <SettingsSectionAction label="Copy here" onClick={() => void prepare("copy", scope)} />
              <SettingsSectionAction label="Move here" onClick={() => void prepare("move", scope)} /></div>} />;
          })}
          {selection.scope !== "library" && <SettingsSectionAction label="Delete skill…" onClick={() => void prepare("delete")} />}
          {selection.scope === "library" && <p className="ade-marketplace-status">A copy in a skills folder can be edited independently. Manage the installed pin in Library.</p>}
        </>}
      </div>}
    </Dialog>
  </ModernSection>;
}
