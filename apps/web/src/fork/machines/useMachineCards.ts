/**
 * Fork: live host resources for every paired environment while the
 * Machines view is open and the window is visible. Idle clients never poll
 * hosts (the rule upstream's `useLoadBalancedEnvironment` states); the server
 * caches its snapshot for 5 seconds, which is the poll interval.
 */
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useEffect, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { environmentPresentations } from "../../state/presentation";
import { behindBy, MACHINES_POLL_MS, machineCard, type MachineSource } from "./machineCards";

// The newest snapshot time seen per environment, so a machine that drops while
// the view is closed still shows when it was last seen.
const lastSeenByEnvironment = new Map<EnvironmentId, number>();

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document visibility so polling stops in hidden tabs
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

export function useMachineCards(selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null) {
  const registry = useContext(RegistryContext);
  const visible = usePageVisible();
  const machinesAtom = Atom.make((get) => {
    const presentations = get(environmentPresentations.presentationsAtom);
    const versions = [...presentations.values()].map(
      ({ serverConfig }) => serverConfig?.environment.serverVersion,
    );
    return [...presentations]
      .filter(([id]) => selectedEnvironmentIds === null || selectedEnvironmentIds.has(id))
      .map(([environmentId, presentation]) => {
        const result = get(serverEnvironment.hostResources({ environmentId, input: {} }));
        return {
          environmentId,
          label: presentation.entry.target.label,
          kind: resolveEnvironmentMachineKind(presentation.serverConfig),
          connected: presentation.connection.phase === "connected",
          resources: Option.getOrNull(AsyncResult.value(result)),
          failed: result._tag === "Failure",
          behindMs: behindBy(presentation.serverConfig?.environment.serverVersion, versions),
        };
      });
  });
  const machines = useAtomValue(machinesAtom);
  const [now, setNow] = useState(() => Date.now());
  const connectedIds = machines
    .filter((machine) => machine.connected)
    .map((machine) => machine.environmentId)
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls each connected machine's host resources while the page is visible
  useEffect(() => {
    if (!visible) return;
    const ids = connectedIds ? (connectedIds.split(",") as EnvironmentId[]) : [];
    const timer = setInterval(() => {
      for (const environmentId of ids) {
        registry.refresh(serverEnvironment.hostResources({ environmentId, input: {} }));
      }
      setNow(Date.now());
    }, MACHINES_POLL_MS);
    return () => clearInterval(timer);
  }, [visible, connectedIds, registry]);
  return {
    now,
    cards: machines.map((machine) => ({ ...machine, card: rememberedCard(machine) })),
  };
}

function rememberedCard(machine: MachineSource & { readonly environmentId: EnvironmentId }) {
  const sampledAt = machine.resources?.sampledAt;
  if (
    sampledAt !== undefined &&
    sampledAt > (lastSeenByEnvironment.get(machine.environmentId) ?? -1)
  ) {
    lastSeenByEnvironment.set(machine.environmentId, sampledAt);
  }
  return machineCard(machine, lastSeenByEnvironment.get(machine.environmentId) ?? null);
}
