import { Banner } from "../ui/notice";
import { useReconnectingForeignMachines } from "../../state/crossMachineLanes";
import { updatedAgoLabel } from "../../state/laneMachineRouting";

/**
 * One quiet line per other machine of the project that is being redialled:
 * the same "Reconnecting to X…" notice the Work list shows for the tab's own
 * machine, with how old its rows are. Its rows stay on screen as it last sent
 * them; the line goes when it is back or given up as offline. The age is
 * worked out when this renders (a connection snapshot or a read); nothing ticks.
 */
export function ReconnectingMachineNotices() {
  const machines = useReconnectingForeignMachines();
  if (machines.length === 0) return null;
  return (
    <>
      {machines.map((machine) => (
        <Banner
          key={machine.machineId}
          layout="inline"
          style={{ margin: "6px 8px 0" }}
          model={{
            id: `work-machine-reconnecting:${machine.machineId}`,
            tone: "info",
            title: `Reconnecting to ${machine.machineName}…`,
            detail: `${updatedAgoLabel(machine.updatedAtMs)}. These are the chats it last sent.`,
            dismiss: false,
          }}
        />
      ))}
    </>
  );
}
