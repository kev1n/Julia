/** Fork: runs `newMachines.ts` over an app's own connections, for the life of the app. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectLinkedEnvironment } from "./linkedThread.ts";
import { createNewMachineConnector } from "./newMachines.ts";
import * as Persistence from "./platform/persistence.ts";
import type { createEnvironmentCatalogAtoms } from "./state/connections.ts";
import type { createPeerLinkEnvironmentAtoms } from "./state/peerLinks.ts";
import {
  type AtomCommand,
  type AtomCommandOptions,
  type AtomCommandResult,
  createRuntimeCommand,
  executeAtomQuery,
  runAtomCommand,
} from "./state/runtime.ts";

// Nobody asked for this, so a machine that cannot be added now is not reported.
const quiet = { reportFailure: false, reportDefect: false } as const;
/** A request over a connection that just dropped otherwise waits until that machine is back. */
const ANSWER_TIMEOUT_MS = 20_000;

async function inTime<A>(ask: (signal: AbortSignal) => Promise<A>): Promise<A> {
  const controller = new AbortController();
  // oxlint-disable-next-line effecttsgo/global-timers -- a plain promise time limit, outside an Effect runtime.
  const timer = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
  try {
    return await ask(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export function startNewMachines<R, E, ReachE>(app: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly runtime: Atom.AtomRuntime<Persistence.ConnectionTargetStore | R, E>;
  readonly catalog: Pick<ReturnType<typeof createEnvironmentCatalogAtoms>, "catalogValueAtom">;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly peerLinks: Pick<
    ReturnType<typeof createPeerLinkEnvironmentAtoms>,
    "names" | "pairClient"
  >;
  readonly reachesEnvironment: AtomCommand<
    { readonly host: string; readonly environmentId: EnvironmentId },
    boolean,
    ReachE
  >;
  /** Pairs with the machine at `host` and saves it, only if it is `expectedEnvironmentId`. */
  readonly pair: (
    input: {
      readonly host: string;
      readonly pairingCode: string;
      readonly expectedEnvironmentId: EnvironmentId;
    },
    options: AtomCommandOptions,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  /** Calls back each time the user returns to the app. */
  readonly onReturn: (listener: () => void) => () => void;
}): () => void {
  const { registry, peerLinks } = app;
  const listRemovedMachines = createRuntimeCommand(app.runtime, {
    label: "fork:list-removed-machines",
    execute: (_: void) =>
      Persistence.ConnectionTargetStore.pipe(Effect.flatMap((store) => store.listRemoved)),
  });
  const connector = createNewMachineConnector({
    connected: () => registry.get(app.connectedEnvironmentIdsAtom),
    linkedTo: async (environmentId) => {
      const names = await inTime((signal) =>
        executeAtomQuery(registry, peerLinks.names({ environmentId, input: {} }), {
          ...quiet,
          refresh: true,
          signal,
        }),
      );
      return names._tag === "Success" ? names.value.links : [];
    },
    isNew: async (environmentId) => {
      const lacks = () => {
        const catalog = registry.get(app.catalog.catalogValueAtom);
        return catalog.isReady && !catalog.entries.has(environmentId);
      };
      // First, since the removals are read from disk and nearly every linked machine is saved.
      if (!lacks()) return false;
      const removed = await runAtomCommand(registry, listRemovedMachines, undefined, quiet);
      return removed._tag === "Success" && !removed.value.includes(environmentId) && lacks();
    },
    connect: async (via, { environmentId, label }, isWanted) => {
      let away = false;
      const outcome = await connectLinkedEnvironment({
        label,
        requestPairing: async () => {
          const pairing = await inTime((signal) =>
            runAtomCommand(
              registry,
              peerLinks.pairClient,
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
            registry,
            app.reachesEnvironment,
            { host, environmentId },
            quiet,
          );
          return reached._tag === "Success" && reached.value;
        },
        pair: async ({ host, pairingCode }) => {
          if (!(await isWanted())) return false;
          const paired = await app.pair(
            { host, pairingCode, expectedEnvironmentId: environmentId },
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
    registry.subscribe(app.connectedEnvironmentIdsAtom, () => void connector.update(), {
      immediate: true,
    }),
    app.onReturn(() => void connector.visit()),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
