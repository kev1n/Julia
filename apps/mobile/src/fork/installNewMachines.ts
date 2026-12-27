/** Fork: a machine linked to the others joins the phone app by itself (client-runtime newMachines.ts). */
import { startNewMachines } from "@t3tools/client-runtime/new-machines";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { environmentCatalog } from "../connection/catalog";
import { connectPairingUrl, reachesEnvironment } from "../connection/onboarding";
import { connectionAtomRuntime } from "../connection/runtime";
import { buildPairingUrl } from "../features/connection/pairing";
import { appAtomRegistry } from "../state/atom-registry";
import { peerLinkEnvironment } from "../state/peerLinks";
import { connectedEnvironmentIdsAtom } from "../state/presentation";
import { foregroundReturnsAtom } from "../state/threads";

export const installNewMachines = (): (() => void) =>
  startNewMachines({
    registry: appAtomRegistry,
    runtime: connectionAtomRuntime,
    catalog: environmentCatalog,
    connectedEnvironmentIdsAtom,
    peerLinks: peerLinkEnvironment,
    reachesEnvironment,
    pair: ({ host, pairingCode, expectedEnvironmentId }, options) =>
      runAtomCommand(
        appAtomRegistry,
        connectPairingUrl,
        { pairingUrl: buildPairingUrl(host, pairingCode), expectedEnvironmentId },
        options,
      ),
    onReturn: (listener) => appAtomRegistry.subscribe(foregroundReturnsAtom, listener),
  });
