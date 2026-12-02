import { useEffect, useMemo, useState } from "react";
import { Stop } from "@phosphor-icons/react";
import type { AgentChatRemoteWorkUse } from "../../../shared/types/chat";
import type { ChatTerminalSession } from "../../../shared/types/sessions";
import { listRemoteWorkShells, useRemoteWorkPinResolver } from "../../lib/remoteWorkPins";
import { showToast } from "../app/toast/toastStore";
import { cn } from "../ui/cn";
import { MENU_ITEM_CLASS, MENU_LABEL_CLASS } from "../ui/paneMenuTokens";
import { MachinePlatformLogo } from "../remoteTargets/MachineIdentity";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/**
 * One machine a chat runs commands on (`ade shell start --machine`), as the
 * menu of its header mark lists it (`SessionToolUseMarks`): the machine, then
 * each command there with Stop.
 */
export function RemoteWorkMachine({ use, active }: { use: AgentChatRemoteWorkUse; active: boolean }) {
  const resolvePin = useRemoteWorkPinResolver(active);
  const pin = useMemo(() => resolvePin(use), [resolvePin, use]);
  const pinKey = pin === "unreachable" ? null : pin.key;
  const [shells, setShells] = useState<ChatTerminalSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const terminalKey = use.terminalIds.join(",");
  const [readNonce, setReadNonce] = useState(0);
  useEffect(() => {
    if (!active || pin === "unreachable") return;
    let cancelled = false;
    void listRemoteWorkShells(use, pin)
      .then((rows) => {
        if (cancelled) return;
        setShells(rows);
        setError(null);
      })
      .catch((reason: unknown) => { if (!cancelled) setError(plainErrorText(reason, `${BRAND.NAME} couldn't read the commands.`)); });
    return () => { cancelled = true; };
    // Keyed on the pin's key and the terminal ids, not the objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, pinKey, terminalKey, readNonce]);

  const stop = (terminalId: string) => {
    if (pin === "unreachable") return;
    void window.ade.terminal.signal({ terminalId, signal: "SIGINT" }, pin)
      // Read the list again rather than assume it stopped: a command may handle SIGINT.
      // Wait a moment first, so a command that does stop has time to exit.
      .then(() => { window.setTimeout(() => setReadNonce((value) => value + 1), 750); })
      .catch((reason: unknown) => showToast({
        tone: "error",
        title: `Couldn't stop the command on ${use.machineName}`,
        message: plainErrorText(reason, `${BRAND.NAME} couldn't stop the command.`, use.machineName),
      }));
  };

  const note = (text: string) => <div className="px-2 pb-1.5 text-muted-fg/70">{text}</div>;
  return (
    <div>
      <div className={cn(MENU_LABEL_CLASS, "flex items-center gap-1.5")}>
        <MachinePlatformLogo platform={use.machinePlatform} size={11} weight="bold" fallback />
        <span>{use.machineName}</span>
      </div>
      {pin === "unreachable" ? note(`This window is not connected to ${use.machineName}.`)
        : error ? note(error)
        : shells === null ? note("Loading…")
        : shells.length === 0 ? note("No commands there now.")
        : shells.map((shell) => (
          <div key={shell.terminalId} className={cn(MENU_ITEM_CLASS, "cursor-default")}>
            <span className="min-w-0 flex-1 truncate font-mono" title={shell.title}>{shell.title}</span>
            {shell.status === "running" ? (
              <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-fg/[0.08]" onClick={() => stop(shell.terminalId)}>
                <Stop size={10} weight="fill" /> Stop
              </button>
            ) : (
              <span className="shrink-0 text-muted-fg/70">{shell.exitCode == null ? "ended" : `exit ${shell.exitCode}`}</span>
            )}
          </div>
        ))}
    </div>
  );
}
