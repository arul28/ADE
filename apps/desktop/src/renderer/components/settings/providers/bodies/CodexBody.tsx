/**
 * Codex settings extras: installed plugins (`plugin/list`, 0.156) and loaded
 * hooks (`hooks/list`, 0.172) from a live app-server runtime on the page's
 * machine. List-only — no marketplace, install, trust or toggle.
 */
import { ArrowsClockwise } from "@phosphor-icons/react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { COLORS, SANS_FONT, SECTION_LABEL_STYLE, outlineButton } from "../../../lanes/laneDesignTokens";
import { Banner } from "../../../ui/notice";
import type { AgentChatCodexHook, AgentChatCodexPlugin } from "../../../../../shared/types";
import type { ProvidersViewContext } from "../types";
import { useSettingsReadPin } from "../../ProjectCopyScope";
import { extractError } from "../../../../lib/format";
import { requirePin } from "../../../../state/repositoryScope";
import { BRAND } from "../../../../../shared/brand";

function originLabel(origin: AgentChatCodexPlugin["origin"]): string {
  switch (origin) {
    case "bundled":
      return "bundled";
    case "local":
      return "local";
    case "remote":
      return "installed remote";
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}

export function CodexBody(_props: { ctx: ProvidersViewContext }) {
  // A page about This computer has no scope pin; read through its own copy.
  const pin = useSettingsReadPin();
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const pinKey = pin?.key ?? null;
  const [plugins, setPlugins] = useState<AgentChatCodexPlugin[] | null>(null);
  const [hooks, setHooks] = useState<AgentChatCodexHook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadPlugins = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const target = requirePin(pinRef.current);
      const [nextPlugins, nextHooks] = await Promise.all([
        window.ade.agentChat.listCodexPlugins({}, target),
        // An older brain without the action shows no hooks rather than failing the page.
        window.ade.agentChat.listCodexHooks?.({}, target).catch(() => []) ?? Promise.resolve([]),
      ]);
      setPlugins(nextPlugins);
      setHooks(nextHooks);
    } catch (err: unknown) {
      setPlugins(null);
      setHooks(null);
      setError(extractError(err));
    } finally {
      setRefreshing(false);
    }
    // `pinKey` carries the pin's identity; a rebuilt pin is the same machine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={SECTION_LABEL_STYLE}>Plugins</div>
        <button
          type="button"
          style={outlineButton({ height: 26, padding: "0 10px", fontSize: 12 })}
          disabled={refreshing}
          onClick={() => { void loadPlugins(); }}
        >
          <ArrowsClockwise size={11} weight="bold" /> {refreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>
      <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.5 }}>
        Installed Codex plugins from a live Codex chat. {BRAND.NAME} lists them; it does not install or toggle them.
      </div>
      {error ? (
        <Banner
          layout="inline"
          model={{
            id: "codex-plugins-error",
            tone: "error",
            title: error,
            report: { surface: "codex_plugins_list" },
          }}
        />
      ) : plugins == null ? (
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>Loading…</div>
      ) : plugins.length === 0 ? (
        <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted }}>
          Open a Codex chat to see installed plugins.
        </div>
      ) : (
        <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }}>
          {plugins.map((plugin) => (
            <li
              key={plugin.id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                fontSize: 12,
                fontFamily: SANS_FONT,
                color: COLORS.textPrimary,
              }}
            >
              <span>{plugin.name}</span>
              <span style={{ color: COLORS.textMuted }}>
                {plugin.enabled ? "on" : "off"} · {originLabel(plugin.origin)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hooks && hooks.length > 0 ? (
        <>
          <div style={{ ...SECTION_LABEL_STYLE, marginTop: 8 }}>Hooks</div>
          <div style={{ fontSize: 11, fontFamily: SANS_FONT, color: COLORS.textMuted, lineHeight: 1.5 }}>
            Hooks Codex loaded for that chat. {BRAND.NAME} lists them; trust or change them in Codex.
          </div>
          <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }}>
            {hooks.map((hook) => (
              <li
                key={hook.key}
                title={hook.sourcePath}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  fontSize: 12,
                  fontFamily: SANS_FONT,
                  color: COLORS.textPrimary,
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {hook.eventName}{hook.matcher ? ` (${hook.matcher})` : ""}{hook.detail ? ` · ${hook.detail}` : ""}
                </span>
                <span style={{ color: COLORS.textMuted, flexShrink: 0 }}>
                  {hook.enabled ? "on" : "off"} · {hook.source} · {hook.trustStatus}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
