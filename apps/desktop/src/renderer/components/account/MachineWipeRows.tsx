import { MachineAvatar, machineFormFactor, machinePlatform } from "../remoteTargets/MachineIdentity";
import type { AdeAccountMachineWipe } from "../../../shared/types/account";
import { machineWipeStatusLine } from "../../../shared/machineWipe";

/**
 * Computers this account signed out and wiped. They are off the roster; each
 * row is the account server's word on how far its wipe got
 * (`apps/account-directory/src/machineWipes.ts`).
 */
export function MachineWipeRows({ wipes }: { wipes: readonly AdeAccountMachineWipe[] }) {
  return (
    <>
      {wipes.map((wipe) => (
        <div key={`wipe:${wipe.machineKey}`} className="ade-acct-machine" data-machine-wipe={wipe.state}>
          <div className="ade-acct-machine-row">
            <span className="ade-acct-caret-spacer" />
            <span className="ade-acct-glyph" aria-hidden>
              <MachineAvatar
                colorKey={wipe.machineKey}
                name={wipe.name ?? "Computer"}
                platform={machinePlatform(null)}
                formFactor={machineFormFactor({ name: wipe.name ?? "Computer" })}
                size={32}
                dimmed
              />
            </span>
            <div className="ade-acct-machine-body">
              <div className="ade-acct-machine-title">
                <span className="ade-acct-machine-name">{wipe.name ?? "Unnamed computer"}</span>
                <span className="kit-tag" data-tone={wipe.state === "wiped" ? "ok" : undefined}>
                  {wipe.state === "wiped" ? "Wiped" : wipe.state === "delivered" ? "Wiping" : "Wipe pending"}
                </span>
              </div>
              <div className="ade-acct-machine-status">{machineWipeStatusLine(wipe)}</div>
            </div>
          </div>
        </div>
      ))}
    </>
  );
}
