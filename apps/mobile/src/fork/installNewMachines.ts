/** Fork: runs `newMachines.ts` for the life of the app. */
import { connectLinkedEnvironment } from "@t3tools/client-runtime/linked-thread";
import { Persistence } from "@t3tools/client-runtime/platform";
import {
  createRuntimeCommand,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { environmentCatalog } from "../connection/catalog";
import { connectPairingUrl, reachesEnvironment } from "../connection/onboarding";
import { connectionAtomRuntime } from "../connection/runtime";
import { buildPairingUrl } from "../features/connection/pairing";
import { appAtomRegistry } from "../state/atom-registry";
import { peerLinkEnvironment } from "../state/peerLinks";
import { connectedEnvironmentIdsAtom } from "../state/presentation";
import { foregroundReturnsAtom } from "../state/threads";
import { createNewMachineConnector } from "./newMachines";

// Nobody asked for this, so a machine that cannot be added now is not reported.
const quiet = { reportFailure: false, reportDefect: false } as const;
/** A request over a connection that just dropped otherwise waits until that machine is back. */
const ANSWER_TIMEOUT_MS = 20_000;

async function inTime<A>(ask: (signal: AbortSignal) => Promise<A>): Promise<A> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
  try {
    return await ask(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const listRemovedMachines = createRuntimeCommand(connectionAtomRuntime, {
  label: "mobile:fork:list-removed-machines",
  execute: (_: void) =>
    Persistence.ConnectionTargetStore.pipe(Effect.flatMap((store) => store.listRemoved)),
});

export function installNewMachines(): () => void {
  const connector = createNewMachineConnector({
    connected: () => appAtomRegistry.get(connectedEnvironmentIdsAtom),
    linkedTo: async (environmentId) => {
      const names = await inTime((signal) =>
        executeAtomQuery(appAtomRegistry, peerLinkEnvironment.names({ environmentId, input: {} }), {
          ...quiet,
          refresh: true,
          signal,
        }),
      );
      return names._tag === "Success" ? names.value.links : [];
    },
    isNew: async (environmentId) => {
      const removed = await runAtomCommand(appAtomRegistry, listRemovedMachines, undefined, quiet);
      const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
      return (
        removed._tag === "Success" &&
        !removed.value.includes(environmentId) &&
        catalog.isReady &&
        !catalog.entries.has(environmentId)
      );
    },
    connect: async (via, { environmentId, label }, isWanted) => {
      let away = false;
      const outcome = await connectLinkedEnvironment({
        label,
        requestPairing: async () => {
          const pairing = await inTime((signal) =>
            runAtomCommand(
              appAtomRegistry,
              peerLinkEnvironment.pairClient,
              { environmentId: via, input: { environmentId } },
              { ...quiet, signal },
            ),
          );
          if (pairing._tag !== "Success") return null;
          if (pairing.value.type === "credential") return pairing.value;
          away = pairing.value.reason === "unreachable";
          // Its addresses only fill in the form of a pairing by hand.
          return null;
        },
        reaches: async (host) => {
          const reached = await runAtomCommand(
            appAtomRegistry,
            reachesEnvironment,
            { host, environmentId },
            quiet,
          );
          return reached._tag === "Success" && reached.value;
        },
        pair: async ({ host, pairingCode }) => {
          if (!(await isWanted())) return false;
          const paired = await runAtomCommand(
            appAtomRegistry,
            connectPairingUrl,
            {
              pairingUrl: buildPairingUrl(host, pairingCode),
              expectedEnvironmentId: environmentId,
            },
            quiet,
          );
          return paired._tag === "Success";
        },
      });
      if (outcome.type === "connected") return "connected";
      return away || outcome.type === "unreachable" ? "unreachable" : "refused";
    },
  });
  const unsubscribes = [
    appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, () => void connector.update(), {
      immediate: true,
    }),
    appAtomRegistry.subscribe(foregroundReturnsAtom, () => void connector.visit()),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
