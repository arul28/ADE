import { useMemo, useState } from "react";
import MarketplaceMarkdown from "./MarketplaceMarkdown";
import { Code, Eye, FileText } from "@phosphor-icons/react";
import { harnessBodyLabel, importHarnessPreset, presetSourceLabel, presetSubagentLabel } from "../../../../shared/harnessPresets";
import type { MarketplaceReview } from "../../../../shared/marketplace";
import { parseAdeThemeFile, resolveTheme } from "../../../../shared/theme";
import { ThemePreview } from "../ThemePreview";
import { ProviderLogo } from "../../shared/ProviderLogos";

type Item = MarketplaceReview["item"];
const RICH_TEXT_LIMIT = 24_000;

function ReadingPreview({ item }: { item: Item }) {
  const skill = item.item.type === "skill";
  const body = skill ? item.content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") : item.content;
  const excerpt = body.trim().slice(0, RICH_TEXT_LIMIT);
  return <div className="ade-marketplace-reading" tabIndex={0} aria-label={skill ? "Skill instructions" : "Prompt text"}>
    {skill ? <MarketplaceMarkdown text={excerpt} /> : <div className="ade-marketplace-prompt">{excerpt.split(/(\{\{[^{}\n]{1,80}\}\})/g).map((part, index) =>
      part.startsWith("{{") && part.endsWith("}}") ? <mark key={index}>{part}</mark> : part)}</div>}
    {body.trim().length > RICH_TEXT_LIMIT && <p className="ade-marketplace-status">Open Source to read the complete file.</p>}
  </div>;
}

function VisualPreview({ item }: { item: Item }) {
  if (item.item.type === "theme") {
    const parsed = parseAdeThemeFile(item.content);
    if (!parsed.ok) return <p>{parsed.error}</p>;
    const theme = parsed.theme;
    const { palette } = resolveTheme(theme);
    return <figure className="ade-marketplace-theme">
      <ThemePreview theme={theme} height={164} />
      <figcaption>{theme.baseMode === "dark" ? "Dark" : "Light"} theme{theme.author && ` · ${theme.author}`}</figcaption>
      <dl className="ade-marketplace-swatches">{([["Background", palette.bg], ["Surface", palette.surface], ["Text", palette.fg], ["Accent", palette.accent]]).map(([name, color]) =>
        <div key={name}><i aria-hidden style={{ backgroundColor: color }} /><dt>{name}</dt><dd>{color}</dd></div>)}</dl>
    </figure>;
  }
  if (item.item.type === "custom-provider") {
    const { preset } = importHarnessPreset(item.content);
    return <div className="ade-marketplace-preset kit-card">
      <div className="ade-marketplace-preset-title"><ProviderLogo family={preset.harness} size={30} /><strong>{harnessBodyLabel(preset.harness)}</strong></div>
      <dl className="ade-marketplace-details">{[["Model", preset.model], ["Uses", presetSourceLabel(preset.source)], ["Reasoning", preset.reasoningEffort ?? "Default"], ["Subagents", presetSubagentLabel(preset)]].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </div>;
  }
  return <ReadingPreview item={item} />;
}

export default function MarketplaceItemPreview({ item, file, readFile, busy }: {
  item: Item; file: { name: string; text: string } | null; readFile: (path: string) => void; busy: boolean;
}) {
  const [source, setSource] = useState(false);
  const visual = useMemo(() => <VisualPreview item={item} />, [item]);
  const primary = item.item.type === "skill" ? "SKILL.md" : item.item.path.split("/").at(-1);
  return <section className="ade-marketplace-preview">
    <div className="ade-marketplace-preview-tools">
      <div className="ade-ca-tabs" aria-label="Review content">
        <button type="button" className="ade-ca-tab" onClick={() => setSource(false)} aria-pressed={!source} data-picked={!source}><Eye size={14} /> Preview</button>
        <button type="button" className="ade-ca-tab" onClick={() => setSource(true)} aria-pressed={source} data-picked={source}><Code size={14} /> Source</button>
      </div>
      <span className="ade-marketplace-status">{item.files.length} {item.files.length === 1 ? "file" : "files"} · {(item.files.reduce((sum, entry) => sum + entry.bytes, 0) / 1024).toFixed(1)} KB</span>
    </div>
    {source ? <div className="ade-marketplace-source-view">
      <label><FileText size={16} /><select aria-label="Source file" value={file?.name ?? primary} disabled={busy} onChange={(event) => readFile(event.target.value)}>
        {item.files.map((entry) => <option key={entry.path} value={entry.path}>{entry.path}{entry.executableInSource ? " · executable in source" : ""}</option>)}
      </select></label>
      <pre className="ade-marketplace-content" tabIndex={0} aria-label={file?.name ?? primary}>{file?.text ?? item.content}</pre>
    </div> : visual}
    {item.files.some((entry) => entry.executableInSource) && <p className="ade-marketplace-status">Includes files marked executable in Git. Installation saves them as ordinary files.</p>}
  </section>;
}
