/**
 * Fork: a machine that one of this app's machines links to joins the app by itself, as a tap on
 * "Connect to interact" would add it. A machine the user removed from this app stays removed.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkName } from "@t3tools/contracts/peerLink";

export interface NewMachinePorts {
  readonly connected: () => ReadonlyArray<EnvironmentId>;
  /** The machines `via` links to; none when it does not answer in time. */
  readonly linkedTo: (via: EnvironmentId) => Promise<ReadonlyArray<PeerLinkName>>;
  /** Whether this app lacks the machine and the user did not remove it. */
  readonly isNew: (environmentId: EnvironmentId) => Promise<boolean>;
  /** `isWanted` is asked again just before pairing, since finding a way there takes a while. */
  readonly connect: (
    via: EnvironmentId,
    machine: PeerLinkName,
    isWanted: () => Promise<boolean>,
  ) => Promise<"connected" | "unreachable" | "refused">;
}

export function createNewMachineConnector(ports: NewMachinePorts) {
  const asked = new Set<EnvironmentId>();
  // Every link to a machine that is off fails the same slow way, so one try per visit is enough.
  const unreachable = new Set<EnvironmentId>();
  let running = false;

  /** One pass at a time; each step reads what is connected then, so a pass takes in changes. */
  const update = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const via = ports.connected().find((id) => !asked.has(id));
        if (via === undefined) return;
        asked.add(via);
        for (const machine of await ports.linkedTo(via)) {
          const { environmentId } = machine;
          const isWanted = () => ports.isNew(environmentId);
          if (unreachable.has(environmentId) || !(await isWanted())) continue;
          const outcome = await ports.connect(via, machine, isWanted);
          if (outcome === "unreachable") unreachable.add(environmentId);
        }
      }
    } finally {
      running = false;
    }
  };

  return {
    update,
    /** The app came to the front: links may have been made meanwhile, so ask every machine again. */
    visit: () => {
      asked.clear();
      unreachable.clear();
      return update();
    },
  };
}
