import { useEffect, useState } from "react";
import { importHarnessPreset } from "../../../../shared/harnessPresets";
import type { AiSettingsStatus } from "../../../../shared/types";
import { getAiStatusCached } from "../../../lib/aiDiscoveryCache";
import { saveHarnessPresetsToAccount } from "../../../lib/harnessPresetAccountSync";
import { showToast } from "../../app/toast/toastStore";
import { useSettingsReadPin } from "../ProjectCopyScope";
import { CustomProviderDialog } from "../harnesses/CustomProviderDialog";
import { useHarnessPresets } from "../harnesses/useHarnessPresets";
import { useHarnessReach } from "../harnesses/useHarnessReach";

/** Opens only on Configure. The account writer and the editor also power Settings > Providers. */
export default function MarketplaceProviderEditor({ file, onClose }: { file: string; onClose: () => void }) {
  const pin = useSettingsReadPin();
  const reach = useHarnessReach({ enabled: true, pin });
  const { createPreset } = useHarnessPresets();
  const [status, setStatus] = useState<AiSettingsStatus | null>(null);
  const [imported] = useState(() => importHarnessPreset(file));
  useEffect(() => {
    let active = true;
    void getAiStatusCached({ projectRoot: pin?.rootPath ?? null, pin }).then((value) => {
      if (active) setStatus(value);
    }).catch(() => {});
    return () => { active = false; };
  }, [pin?.key]);
  const sources = reach.catalog?.sources.map((entry) => entry.source) ?? [];
  const { missing } = importHarnessPreset(file, {
    credentialIds: sources.flatMap((s) => s.kind === "key" ? [s.credentialId] : []),
    accountInstanceIds: reach.accounts.map((a) => a.instanceId),
    proxyAvailable: reach.proxyAvailable,
    subscriptionProviders: [...reach.accounts.filter((a) => a.signedIn && !a.loginBroken).map((a) => a.provider),
      ...sources.flatMap((s) => s.kind === "subscription" ? [s.provider] : [])],
    openCodeProviderIds: sources.flatMap((s) => s.kind === "opencode" ? [s.providerId] : []),
  });
  return <CustomProviderDialog open initialDraft={imported.preset} missing={reach.loading ? [] : missing}
    status={status} reach={reach} onClose={onClose}
    onRetryAccountSync={async () => (await saveHarnessPresetsToAccount()).message}
    onSave={async (draft) => {
      const { preset, accountError } = await createPreset(draft);
      if (!preset) return "Check the custom provider settings.";
      if (accountError) return accountError;
      showToast({ tone: "success", title: `Saved ${preset.name}` });
      onClose();
      return null;
    }} />;
}
