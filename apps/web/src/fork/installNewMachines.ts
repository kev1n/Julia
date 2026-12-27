/** Fork: a machine linked to the others joins the desktop app by itself (client-runtime newMachines.ts). */
import { startNewMachines } from "@t3tools/client-runtime/new-machines";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { environmentCatalog } from "../connection/catalog";
import { connectPairing, reachesEnvironment } from "../connection/onboarding";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { peerLinkEnvironment } from "../state/peerLinks";
import { environmentSummaries } from "../state/presentation";

export const installNewMachines = (): (() => void) =>
  startNewMachines({
    registry: appAtomRegistry,
    runtime: connectionAtomRuntime,
    catalog: environmentCatalog,
    connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
    peerLinks: peerLinkEnvironment,
    reachesEnvironment,
    pair: (input, options) => runAtomCommand(appAtomRegistry, connectPairing, input, options),
    onReturn: (listener) => {
      window.addEventListener("focus", listener);
      return () => window.removeEventListener("focus", listener);
    },
  });
