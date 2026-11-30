/**
 * OpenCode's own page, reparented.
 *
 * OpenCode is one provider on the grid but ~40 model sources behind it, so its
 * detail page carries the sub-provider catalog (`OpenCodeSignIn`, first on the
 * page: it is how a person signs OpenCode in), the local model servers, and
 * the advanced custom-provider escape hatch (`OpenCodeBody`). Sub-providers
 * open in a dialog: they are inside OpenCode, not peers of it.
 */
import React from "react";
import { ArrowsClockwise, CheckCircle, Cpu } from "@phosphor-icons/react";
import {
  COLORS,
  MONO_FONT,
  SANS_FONT,
  SECTION_LABEL_STYLE,
  outlineButton,
  primaryButton,
} from "../../../lanes/laneDesignTokens";
import { ProviderLogo } from "../../../shared/ProviderLogos";
import {
  getLocalModelIdTail,
  getLocalProviderDefaultEndpoint,
  getModelById,
  LOCAL_PROVIDER_LABELS,
  parseLocalProviderFromModelId,
} from "../../../../../shared/modelRegistry";
import {
  isOpenCodeHouseProvider,
  OPENCODE_HOUSE_PROVIDER_IDS,
  type OpenCodeHouseProviderId,
} from "../../../../../shared/opencodeProviders";
import {
  ProviderGrid,
  ProviderSearchField,
  ProviderTile,
  ProviderTileBadge,
} from "../../providerSectionPrimitives";
import type { OpenCodeProviderDetail } from "../../OpenCodeProviderDetailModal";
import { OpenCodeCustomProvidersPanel } from "../keys/OpenCodeCustomProvidersPanel";
import type { ProvidersViewContext } from "../types";
import { ProjectConfigNote } from "../ProjectConfigNote";
import { BRAND } from "../../../../../shared/brand";

function formatLocalModelLabel(modelId: string): string {
  const descriptor = getModelById(modelId);
  if (descriptor) return descriptor.displayName;
  const provider = parseLocalProviderFromModelId(modelId);
  if (provider) {
    const tail = getLocalModelIdTail(modelId, provider);
    const brand = LOCAL_PROVIDER_LABELS[provider];
    return tail.length ? `${tail} (${brand})` : String(modelId ?? "").trim();
  }
  return String(modelId ?? "").trim();
}

function OpenCodeProviderCard({
  provider,
  onOpen,
}: {
  provider: OpenCodeProviderDetail;
  onOpen: () => void;
}) {
  const badge = provider.connected
    ? "Connected"
    : provider.hasKey
      ? "Key"
      : provider.methods.some((m) => m.type === "oauth")
        ? "OAuth"
        : "Add";
  // A connected tile says so in its footer: a chip beside the name leaves a
  // narrow card no room for names like "DeepSeek" or "OpenCode Zen".
  return (
    <ProviderTile
      id={provider.id}
      name={provider.name}
      ariaLabel={provider.connected || provider.hasKey ? `Open ${provider.name}` : `Connect ${provider.name}`}
      badge={provider.connected ? null : <ProviderTileBadge>{badge}</ProviderTileBadge>}
      onOpen={onOpen}
      footer={<TileStatusLine connected={provider.connected} modelCount={provider.modelCount} />}
    />
  );
}

function TileStatusLine({ connected, modelCount }: { connected: boolean; modelCount?: number }) {
  const models = typeof modelCount === "number"
    ? modelCount === 0 ? "No models" : `${modelCount} model${modelCount === 1 ? "" : "s"}`
    : null;
  if (!connected && !models) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
      {connected ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: COLORS.success }}>
          <CheckCircle size={11} weight="fill" /> Connected
        </span>
      ) : null}
      {connected && models ? <span>·</span> : null}
      {models ? <span>{models}</span> : null}
    </div>
  );
}

/** OpenCode's own services are pinned above the catalog instead of found by search. */
const OPENCODE_HOUSE_BLURB: Record<OpenCodeHouseProviderId, string> = {
  opencode: "Free models now. Sign in with your opencode.ai account for the paid ones.",
  "opencode-go": "$10/month subscription for open coding models. Comes with your opencode.ai sign-in.",
};

function OpenCodeHouseCard({
  id,
  provider,
  onOpen,
}: {
  id: OpenCodeHouseProviderId;
  provider: OpenCodeProviderDetail;
  onOpen: () => void;
}) {
  const signedIn = provider.signedIn === true || provider.hasKey;
  // Zen serves free models to anyone, so "connected" alone is not a sign-in.
  const connected = id === "opencode" ? signedIn : provider.connected;
  const badge = connected
    ? null
    : <ProviderTileBadge>{id === "opencode" ? (provider.connected ? "Free" : "Sign in") : provider.hasKey ? "Key" : "Sign in"}</ProviderTileBadge>;
  return (
    <ProviderTile
      id={provider.id}
      name={provider.name}
      ariaLabel={`Open ${provider.name}`}
      badge={badge}
      onOpen={onOpen}
      footer={(
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textSecondary, lineHeight: 1.4 }}>
            {OPENCODE_HOUSE_BLURB[id]}
          </div>
          <TileStatusLine connected={connected} modelCount={provider.modelCount} />
        </div>
      )}
    />
  );
}

function LocalModelServers({ ctx }: { ctx: ProvidersViewContext }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={SECTION_LABEL_STYLE}>Local Model Servers</div>
        <button
          type="button"
          style={outlineButton({ height: 26, padding: "0 10px", fontSize: 12 })}
          disabled={ctx.loading}
          onClick={() => void ctx.actions.refreshStatus({ force: true, refreshOpenCodeInventory: true })}
        >
          <ArrowsClockwise size={11} weight="bold" /> {ctx.loading ? "Checking..." : "Refresh"}
        </button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: 8 }}>
        {ctx.localRuntimes.map((entry) => {
          const isEditing = ctx.editingLocalProvider === entry.provider;
          const isSaving = ctx.savingLocalProvider === entry.provider;
          const draft = ctx.localProviderDrafts[entry.provider];
          const hasReadyRuntime = entry.runtimeAvailable || (entry.detected && entry.hasModels);
          const needsModelLoad = !hasReadyRuntime && !entry.hasModels && (entry.health === "reachable" || entry.health === "reachable_no_models");
          const tone = hasReadyRuntime
            ? { color: COLORS.success, label: entry.hasModels ? "Ready" : "Connected" }
            : needsModelLoad
              ? { color: COLORS.warning, label: "Load a model" }
              // A local server that simply is not running is not "blocked":
              // start it and refresh. Blocked is kept for a real refusal.
              : entry.health === "unreachable"
                ? { color: COLORS.textMuted, label: "Not running" }
                : entry.blocker
                  ? { color: COLORS.warning, label: "Blocked" }
                  : { color: COLORS.warning, label: "Not detected" };
          const loadedModels = entry.modelIds.slice(0, 4);
          const extraModelCount = Math.max(0, entry.modelIds.length - loadedModels.length);
          const message = entry.blocker
            ? entry.blocker
            : entry.detected
              ? entry.hasModels
                ? `${entry.label} is reachable at ${entry.endpoint}. ${BRAND.NAME} can use ${entry.modelIds.length} loaded model${entry.modelIds.length === 1 ? "" : "s"} from this runtime${entry.health ? ` (${entry.health})` : ""}.`
                : `${entry.label} responded, but no loaded models were reported yet. Load a model in ${entry.label} and refresh.`
              : `${entry.label} was not detected. Start it, load at least one model, then refresh so ${BRAND.NAME} can discover its OpenAI-compatible server.`;

          return (
            <div
              key={entry.provider}
              style={{ border: `1px solid ${COLORS.border}`, borderLeft: `3px solid ${tone.color}`, background: COLORS.recessedBg, padding: 12, display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <ProviderLogo family={entry.provider} size={20} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontFamily: SANS_FONT, fontWeight: 700, color: COLORS.textPrimary }}>{entry.label}</div>
                    <div style={{ fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.35 }}>{entry.description}</div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 4, color: tone.color }}>
                  <span style={{ fontSize: 11, fontFamily: SANS_FONT }}>{tone.label}</span>
                </div>
              </div>

              <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.55, overflowWrap: "break-word", wordBreak: "break-word" }}>{message}</div>

              <code style={{ display: "block", width: "100%", boxSizing: "border-box", minWidth: 0, fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textSecondary, background: "color-mix(in srgb, var(--color-muted-fg) 12%, transparent)", border: `1px solid ${COLORS.border}`, padding: "6px 8px", overflowWrap: "anywhere", wordBreak: "break-all" }}>
                {draft?.endpoint?.trim() || entry.endpoint}
              </code>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {loadedModels.length > 0 ? (
                  <>
                    {loadedModels.map((modelId) => (
                      <span key={modelId} style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 8px", border: `1px solid ${COLORS.border}`, background: "color-mix(in srgb, var(--color-muted-fg) 10%, transparent)", fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textPrimary }} title={modelId}>
                        <Cpu size={11} />
                        {formatLocalModelLabel(modelId)}
                      </span>
                    ))}
                    {extraModelCount > 0 ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 8px", border: `1px solid ${COLORS.border}`, background: "color-mix(in srgb, var(--color-muted-fg) 10%, transparent)", fontSize: 10, fontFamily: MONO_FONT, color: COLORS.textMuted }}>
                        +{extraModelCount} more
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span style={{ fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}>No loaded models reported yet.</span>
                )}
              </div>

              {isEditing && draft ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4, borderTop: `1px solid ${COLORS.border}` }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: COLORS.textSecondary }}>
                    <input type="checkbox" checked={draft.enabled} onChange={(event) => ctx.actions.updateLocalProviderDraft(entry.provider, { enabled: event.target.checked })} />
                    Enable {entry.label}
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
                    <span>Endpoint</span>
                    <input value={draft.endpoint} onChange={(event) => ctx.actions.updateLocalProviderDraft(entry.provider, { endpoint: event.target.value })} placeholder={getLocalProviderDefaultEndpoint(entry.provider)} style={{ width: "100%", border: `1px solid ${COLORS.border}`, background: COLORS.cardBgSolid, color: COLORS.textPrimary, padding: "8px 10px", fontSize: 11, fontFamily: MONO_FONT }} />
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: COLORS.textSecondary }}>
                    <input type="checkbox" checked={draft.autoDetect} onChange={(event) => ctx.actions.updateLocalProviderDraft(entry.provider, { autoDetect: event.target.checked })} />
                    Fall back to the default detected endpoint
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
                    <span>Preferred model</span>
                    <select value={draft.preferredModelId} onChange={(event) => ctx.actions.updateLocalProviderDraft(entry.provider, { preferredModelId: event.target.value })} style={{ width: "100%", border: `1px solid ${COLORS.border}`, background: COLORS.cardBgSolid, color: COLORS.textPrimary, padding: "8px 10px", fontSize: 11, fontFamily: MONO_FONT }}>
                      <option value="">Require explicit selection</option>
                      {entry.modelIds.map((modelId) => (
                        <option key={modelId} value={modelId}>{formatLocalModelLabel(modelId)}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {isEditing ? (
                  <>
                    <button type="button" style={primaryButton()} disabled={isSaving} onClick={() => void ctx.actions.saveLocalProvider(entry.provider)}>{isSaving ? "Saving..." : "Save"}</button>
                    <button type="button" style={outlineButton()} disabled={isSaving} onClick={ctx.actions.cancelEditingLocalRuntime}>Cancel</button>
                  </>
                ) : (
                  <>
                    {ctx.projectConfigEditable ? (
                      <button type="button" style={outlineButton({ height: 28 })} onClick={() => ctx.actions.beginEditingLocalRuntime(entry.provider)}>Edit</button>
                    ) : null}
                    <button type="button" style={outlineButton({ height: 28 })} disabled={ctx.loading} onClick={() => void ctx.actions.refreshStatus({ force: true })}>Test</button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AdvancedOpenCode({ ctx }: { ctx: ProvidersViewContext }) {
  if (!ctx.projectConfigEditable) {
    return (
      <ProjectConfigNote
        machineName={ctx.machineName}
        sentence="Local model servers, custom providers and model slugs are saved per project."
      />
    );
  }
  return (
    <details style={{ border: `1px solid ${COLORS.border}`, background: COLORS.cardBg }}>
      <summary style={{ cursor: "pointer", padding: "10px 12px", fontSize: 11, fontFamily: SANS_FONT, fontWeight: 600, color: COLORS.textSecondary, listStyle: "none" }}>
        Advanced — custom providers &amp; model slugs
      </summary>
      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 18, borderTop: `1px solid ${COLORS.border}` }}>
        {/* Was a six-field form with two Save buttons that both lit up when
            either was touched, and no way to see or change what it had already
            written. The provider list below is readable and editable; adding
            one opens the same key sheet every other provider page uses. */}
        <OpenCodeCustomProvidersPanel ctx={ctx} />

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={SECTION_LABEL_STYLE}>Custom model slugs</div>
          <div style={{ fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.45 }}>
            Model ids OpenCode should offer that its catalog does not list. Comma separated, written as provider/model.
          </div>
          <input aria-label="Custom model slugs" value={ctx.customModelSlugs} onChange={(e) => ctx.actions.setCustomModelSlugs(e.target.value)} placeholder="provider/model-a, provider/model-b" style={{ background: COLORS.cardBg, border: `1px solid ${COLORS.border}`, padding: "8px 10px", fontSize: 11, fontFamily: MONO_FONT, color: COLORS.textPrimary, outline: "none" }} />
          <div>
            <button type="button" style={primaryButton()} disabled={ctx.savingAdvanced} onClick={() => void ctx.actions.saveCustomModelSlugs()}>{ctx.savingAdvanced ? "Saving…" : "Save model slugs"}</button>
          </div>
        </div>
      </div>
    </details>
  );
}

/** OpenCode's own settings: local model servers and the advanced ones. Its sign-in is `OpenCodeSignIn`. */
export function OpenCodeBody({ ctx }: { ctx: ProvidersViewContext }) {
  if (ctx.status === null || ctx.status.opencodeBinaryInstalled === false) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <LocalModelServers ctx={ctx} />
      <AdvancedOpenCode ctx={ctx} />
    </div>
  );
}

/**
 * OpenCode's sign-in: the model providers inside it, each signed in or given a
 * key in its own dialog. First on the page, under the banner.
 */
export function OpenCodeSignIn({ ctx }: { ctx: ProvidersViewContext }) {
  const statusKnown = ctx.status !== null;
  const statusLoadFailed = !statusKnown && !ctx.loading && ctx.statusLoadError !== null;
  const installed = ctx.status?.opencodeBinaryInstalled !== false;
  const providersStale = ctx.status?.opencodeProvidersStale === true;

  if (!statusKnown && statusLoadFailed) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {/* The status line in the left rail already says what went wrong. */}
        <button
          type="button"
          aria-label="Re-check OpenCode"
          style={{ ...outlineButton(), alignSelf: "flex-start" }}
          disabled={ctx.loading}
          onClick={() => void ctx.actions.refreshStatus({ force: true, refreshOpenCodeInventory: true })}
        >
          <ArrowsClockwise size={12} weight="bold" /> {ctx.loading ? "Checking..." : "Re-check OpenCode"}
        </button>
      </div>
    );
  }

  if (!statusKnown) {
    return (
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
        Checking OpenCode and its provider catalog…
      </div>
    );
  }

  if (!installed) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.55 }}>
          OpenCode powers every subscription, API key, and local model below. {BRAND.NAME} runs its own pinned
          copy, never one you installed; download it under Status below, then re-check.
        </div>
        <div>
          <button
            type="button"
            style={outlineButton()}
            disabled={ctx.loading}
            onClick={() => void ctx.actions.refreshStatus({ force: true, refreshOpenCodeInventory: true })}
          >
            <ArrowsClockwise size={12} weight="bold" /> {ctx.loading ? "Checking..." : "Re-check"}
          </button>
        </div>
      </div>
    );
  }

  const houseRows = OPENCODE_HOUSE_PROVIDER_IDS.flatMap((id) => (
    ctx.openCodeCatalog.filter((row) => row.id === id).map((row) => ({ id, row }))
  ));
  const connectedRows = ctx.connectedOpenCodeProviders.filter((row) => !isOpenCodeHouseProvider(row.id));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 12, flexWrap: "wrap" }}>
        {providersStale ? (
          <span style={{ fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textDim, fontStyle: "italic", marginRight: "auto" }}>
            Updating provider catalog…
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => void ctx.actions.refreshCatalog()}
          disabled={ctx.refreshingCatalog}
          title="Refresh the models.dev catalog"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "transparent", border: "none", cursor: "pointer", fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}
        >
          <ArrowsClockwise size={11} weight="bold" />
          {ctx.refreshingCatalog ? "syncing…" : "catalog · refresh"}
        </button>
      </div>

      {houseRows.length ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={SECTION_LABEL_STYLE}>OpenCode</div>
          <ProviderGrid>
            {houseRows.map(({ id, row }) => (
              <OpenCodeHouseCard key={id} id={id} provider={row} onOpen={() => ctx.actions.openOpenCodeProviderDetail(id)} />
            ))}
          </ProviderGrid>
        </div>
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={SECTION_LABEL_STYLE}>Connected</div>
        {connectedRows.length === 0 ? (
          <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textDim }}>
            No other providers connected yet. Pick one below to sign in or add a key.
          </div>
        ) : (
          <ProviderGrid>
            {connectedRows.map((row) => (
              <OpenCodeProviderCard key={row.id} provider={row} onOpen={() => ctx.actions.openOpenCodeProviderDetail(row.id)} />
            ))}
          </ProviderGrid>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={SECTION_LABEL_STYLE}>All providers · {ctx.openCodeCatalog.length}</div>
          <ProviderSearchField
            label="Search all OpenCode providers"
            value={ctx.providerSearch}
            onChange={ctx.actions.setProviderSearch}
          />
        </div>

        {!ctx.providerSearch.trim() ? (
          <>
            <div style={{ fontSize: 10, fontFamily: SANS_FONT, color: COLORS.textMuted }}>Popular</div>
            <ProviderGrid>
              {ctx.popularOpenCodeProviders.filter((row) => !isOpenCodeHouseProvider(row.id)).map((row) => (
                <OpenCodeProviderCard key={row.id} provider={row} onOpen={() => ctx.actions.openOpenCodeProviderDetail(row.id)} />
              ))}
            </ProviderGrid>
          </>
        ) : ctx.searchableOpenCodeProviders.length === 0 ? (
          <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textDim }}>
            No providers match your search.
          </div>
        ) : (
          <ProviderGrid>
            {ctx.searchableOpenCodeProviders.map((row) => (
              <OpenCodeProviderCard key={row.id} provider={row} onOpen={() => ctx.actions.openOpenCodeProviderDetail(row.id)} />
            ))}
          </ProviderGrid>
        )}
      </div>
    </div>
  );
}
