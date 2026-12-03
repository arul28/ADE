import { ResetAdeButton } from "../app/ResetAdeDialog";
import { ModernRow, ModernRows, ModernSection } from "./primitives";
import { BRAND } from "../../../shared/brand";

/**
 * The hard reset, as a setting. Its own section at the very bottom of General,
 * away from About, so it is never mistaken for a routine control. It is also
 * how to remove DAEX's data before deleting the app: a Mac or Linux install
 * has no uninstaller, and the Windows one deletes the data only when asked.
 *
 * The About section is `machine: "local"`, and so is this one: the reset runs
 * in the main process of the machine you are looking at. A remote machine's
 * page drops the section and says why, because the button would otherwise
 * reset this computer instead. The dialog itself carries the warnings, the
 * lane-rescue choices and the typed confirmation.
 */
export function ResetAdeSection() {
  return (
    <ModernSection group={`Reset or uninstall ${BRAND.NAME}`} anchor="reset-ade" title={`Reset or uninstall ${BRAND.NAME}`}>
      <ModernRows>
        <ModernRow
          title={`Remove everything ${BRAND.NAME} put on this computer`}
          hint={`Includes ${BRAND.NAME}'s data, saved secrets and lanes in every project, then reopens ${BRAND.NAME} as a new install. Your code and repositories stay. Uninstalling ${BRAND.NAME}? Do this first: deleting the app alone leaves your data here.`}
          control={<ResetAdeButton label={`Reset ${BRAND.NAME}…`} className="ade-modern-btn ade-modern-btn-danger" />}
        />
      </ModernRows>
    </ModernSection>
  );
}
