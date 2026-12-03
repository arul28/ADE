import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { CaretDown, Check } from "@phosphor-icons/react";
import { DEVIN_CLOUD_PLATFORMS, DEVIN_CLOUD_VERSIONS } from "../../../shared/devinCloud";
import { ProviderLogo } from "../shared/ProviderLogos";
import { POPOVER_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { usePortalContainer } from "../ui/portalContainer";
import { Z_LAYERS } from "../ui/zLayers";
import { cn } from "../ui/cn";

/** What the chip reads: the model (unless it is plain "Devin") and the VM's system. */
export function devinCloudChipLabel(version: string, platform: string): string {
  const model = DEVIN_CLOUD_VERSIONS.find((option) => option.value === version)?.label ?? "Devin";
  const os = DEVIN_CLOUD_PLATFORMS.find((option) => option.value === platform)?.label ?? "Ubuntu";
  return model === "Devin" ? `Devin · ${os}` : `Devin · ${model} · ${os}`;
}

/**
 * Devin Cloud's launch choices in one chip on the composer's launch shelf: the
 * model Devin runs this session on, and the operating system of its VM. Folds
 * the two native selects the shelf used to carry into one quiet popover, the
 * way Cursor Cloud's choices live in its Advanced menu.
 */
export function DevinCloudMenu({
  version,
  onVersionChange,
  platform,
  onPlatformChange,
  disabled,
}: {
  version: string;
  onVersionChange: (version: string) => void;
  platform: string;
  onPlatformChange: (platform: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const portalContainer = usePortalContainer();
  const label = devinCloudChipLabel(version, platform);
  return (
    <Popover.Root open={open} onOpenChange={(next) => setOpen(next && !disabled)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-devin-cloud-menu
          aria-label={`Devin Cloud: ${label}. Change model or VM`}
          title="The model Devin Cloud runs on, and its VM"
          className={cn(
            "inline-flex h-7 min-w-0 shrink items-center gap-1.5 rounded-full border pl-1.5 pr-2 font-sans text-[11px] transition-colors",
            "disabled:cursor-not-allowed disabled:opacity-40",
            open
              ? "border-sky-300/35 bg-sky-400/[0.12] text-fg/90"
              : "border-fg/[0.07] bg-fg/[0.03] text-fg/75 hover:border-fg/[0.13] hover:bg-fg/[0.06] hover:text-fg/90",
          )}
        >
          <ProviderLogo family="devin" size={13} className="shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
          <CaretDown
            size={9}
            weight="bold"
            className={cn("shrink-0 text-muted-fg/60 transition-transform duration-150", open && "rotate-180")}
            aria-hidden
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={10}
          aria-label="Devin Cloud"
          className={cn(POPOVER_SURFACE_CLASS, "w-[288px] p-1.5 font-sans")}
          style={{ zIndex: Z_LAYERS.composerMenu }}
        >
          <div className="kit-eyebrow px-2 pb-1 pt-1">Model</div>
          <div role="radiogroup" aria-label="Devin Cloud model" className="flex max-h-[260px] flex-col overflow-y-auto">
            {DEVIN_CLOUD_VERSIONS.map((option) => {
              const selected = option.value === version;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    onVersionChange(option.value);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
                    "hover:bg-fg/[0.06] focus-visible:bg-fg/[0.06] focus-visible:outline-none",
                    selected && "bg-fg/[0.05]",
                  )}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-fg/90">
                      <span className="truncate font-medium">{option.label}</span>
                      {option.badge ? <span className="kit-tag shrink-0">{option.badge}</span> : null}
                    </span>
                    <span className="truncate text-[10.5px] text-muted-fg/65">{option.description}</span>
                  </span>
                  {selected ? <Check size={12} weight="bold" className="shrink-0 text-accent" /> : null}
                </button>
              );
            })}
          </div>
          <div className="my-1.5 border-t border-fg/[0.06]" />
          <div className="flex items-center gap-2 px-2 pb-1 pt-0.5">
            <span className="kit-eyebrow shrink-0">VM</span>
            <div className="kit-seg ml-auto" data-case="sentence" role="radiogroup" aria-label="Devin Cloud VM">
              {DEVIN_CLOUD_PLATFORMS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={option.value === platform}
                  onClick={() => onPlatformChange(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
