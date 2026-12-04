import { useEffect, useState } from "react";
import type { UsageProvider } from "../../../shared/types";

type ToolLogosModule = typeof import("../terminals/ToolLogos");
let cachedToolLogos: ToolLogosModule | null = null;
let toolLogosPromise: Promise<ToolLogosModule> | null = null;

function loadToolLogos(): Promise<ToolLogosModule> {
  if (cachedToolLogos) return Promise.resolve(cachedToolLogos);
  if (!toolLogosPromise) {
    toolLogosPromise = import("../terminals/ToolLogos").then((mod) => {
      cachedToolLogos = mod;
      return mod;
    });
  }
  return toolLogosPromise;
}

/**
 * Lazy provider logo for usage rings so TopBar and Home do not eagerly pull
 * `ToolLogos.tsx` -> `ProviderLogos.tsx` (240 KB) on initial workspace boot.
 */
export function LazyUsageProviderLogo({ provider, size = 14 }: { provider: UsageProvider; size?: number }) {
  const [mod, setMod] = useState<ToolLogosModule | null>(() => cachedToolLogos);
  useEffect(() => {
    if (mod) return undefined;
    let cancelled = false;
    void loadToolLogos().then((loaded) => {
      if (!cancelled) setMod(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [mod]);
  if (!mod) return null;
  const Logo = mod.usageProviderLogo(provider);
  return <Logo size={size} />;
}
