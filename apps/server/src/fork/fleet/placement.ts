/**
 * Fork: where an Auto `delegate_task` child or a launched thread runs, decided on the hub (FORK.md "Auto placement").
 * Each placement is reserved at once and counts against its machine until that machine publishes
 * a snapshot listing it; heartbeats are 10 s apart, so a burst would otherwise share one winner.
 */
import { rankMachines, type MachineFacts } from "@t3tools/shared/machineChoice";

import { STALE_AFTER_MS } from "./config.ts";
import {
  FLEET_SNAPSHOT_CAPABILITY,
  type FleetEnvironmentEntry,
  type FleetSnapshot,
} from "./model.ts";

export interface PlaceRequest {
  /** The same key always gets the same machine while its reservation lasts. */
  readonly key: string;
  readonly repoKey: string;
  /** The provider instance the child runs on, or else any instance of `driver`. */
  readonly providerInstanceId?: string | undefined;
  readonly driver?: string | undefined;
  /** Only these machines: a thread launch reaches a machine over its environment link. */
  readonly among?: ReadonlyArray<string> | undefined;
}

export type PlaceAnswer =
  | {
      readonly ok: true;
      readonly environmentId: string;
      readonly label: string;
      /** The instance admitted there, which the child must run on (a driver may have several). */
      readonly providerInstanceId?: string | undefined;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /** Machines could take it, but all are under pressure. */
      readonly underPressure?: boolean | undefined;
    };

interface Reservation {
  readonly environmentId: string;
  readonly at: number;
  /** The machine's snapshot lists it: its own load counts the child from here on. */
  readonly confirmed: boolean;
}

export const EVERY_MACHINE_UNDER_PRESSURE =
  "Every machine is under pressure (T3's memory or CPU grade is not none, or its IO grade is severe). Wait and try again, or run the work one task at a time.";

/** The requested provider's instance that the repository's project here has enabled. */
const admittedInstance = (snapshot: FleetSnapshot, request: PlaceRequest) =>
  snapshot.eligibility?.repositories
    .find((repository) => repository.repoKey === request.repoKey)
    ?.providers.find((provider) =>
      request.providerInstanceId !== undefined
        ? provider.instanceId === request.providerInstanceId
        : request.driver === undefined || provider.driver === request.driver,
    )?.instanceId;

/** Could ever take this child, pressure aside. */
const canTake = (entry: FleetEnvironmentEntry, request: PlaceRequest, now: number) => {
  const { snapshot } = entry;
  return (
    now - entry.receivedAt <= STALE_AFTER_MS &&
    (request.among === undefined || request.among.includes(snapshot.environmentId)) &&
    snapshot.load !== undefined &&
    snapshot.eligibility !== undefined &&
    snapshot.eligibility.capabilities.includes(FLEET_SNAPSHOT_CAPABILITY) &&
    snapshot.eligibility.autoWeight > 0 &&
    admittedInstance(snapshot, request) !== undefined
  );
};

/** Elevated IO is allowed: CI alone causes it. */
const calm = (snapshot: FleetSnapshot) =>
  snapshot.load!.memory === "none" &&
  snapshot.load!.cpu === "none" &&
  snapshot.load!.io !== "severe";

export function makePlacer() {
  const reservations = new Map<string, Reservation>();

  const settle = (entries: ReadonlyArray<FleetEnvironmentEntry>, now: number) => {
    const byId = new Map(entries.map((entry) => [entry.snapshot.environmentId, entry]));
    for (const [key, reservation] of reservations) {
      const entry = byId.get(reservation.environmentId);
      const fresh = entry !== undefined && now - entry.receivedAt <= STALE_AFTER_MS;
      const load = fresh ? entry.snapshot.load : undefined;
      const listed = (load?.placements ?? []).includes(key);
      if (listed && entry!.receivedAt >= reservation.at) {
        if (!reservation.confirmed) reservations.set(key, { ...reservation, confirmed: true });
        continue;
      }
      // The key stays bound to its machine while that machine's fresh snapshot lists the child
      // (or the child still fetching its code), so a retry of the request finds it there.
      if (listed || (load?.starting ?? []).includes(key)) continue;
      // Confirmed and no longer listed: delivered. Never confirmed within the staleness window:
      // the start failed or the machine went quiet.
      if (reservation.confirmed || now - reservation.at > STALE_AFTER_MS) reservations.delete(key);
    }
  };

  const reservedOn = (environmentId: string) =>
    [...reservations.values()].filter(
      (reservation) => !reservation.confirmed && reservation.environmentId === environmentId,
    ).length;

  /** Synchronous, so concurrent requests on the hub reserve one after another. */
  const place = (
    entries: ReadonlyArray<FleetEnvironmentEntry>,
    request: PlaceRequest,
    now: number,
  ): PlaceAnswer => {
    settle(entries, now);
    // A machine whose fresh snapshot lists the child keeps it even if its reservation was dropped
    // while that machine was briefly stale.
    if (!reservations.has(request.key)) {
      const running = entries.find(
        (entry) =>
          now - entry.receivedAt <= STALE_AFTER_MS &&
          [
            ...(entry.snapshot.load?.placements ?? []),
            ...(entry.snapshot.load?.starting ?? []),
          ].includes(request.key),
      );
      if (running !== undefined) {
        reservations.set(request.key, {
          environmentId: running.snapshot.environmentId,
          at: running.receivedAt,
          confirmed: (running.snapshot.load?.placements ?? []).includes(request.key),
        });
      }
    }
    const known = reservations.get(request.key);
    const previous =
      known === undefined
        ? undefined
        : entries.find((entry) => entry.snapshot.environmentId === known.environmentId);
    if (previous !== undefined) {
      return {
        ok: true,
        environmentId: previous.snapshot.environmentId,
        label: previous.snapshot.label,
        providerInstanceId: admittedInstance(previous.snapshot, request),
        reason: "already placed",
      };
    }
    const able = entries.filter((entry) => canTake(entry, request, now));
    if (able.length === 0) {
      return {
        ok: false,
        reason: `No fresh fleet machine with Auto on has a project of ${request.repoKey} with the provider ${request.providerInstanceId ?? request.driver ?? ""}, on a server that carries the parent's code.`,
      };
    }
    const admitted = able.filter((entry) => calm(entry.snapshot));
    if (admitted.length === 0) {
      return { ok: false, reason: EVERY_MACHINE_UNDER_PRESSURE, underPressure: true };
    }
    const facts = admitted.map(({ snapshot }): MachineFacts => {
      const reserved = reservedOn(snapshot.environmentId);
      const load = snapshot.load!;
      return {
        environmentId: snapshot.environmentId,
        label: snapshot.label,
        totalMemoryBytes: load.totalMemoryBytes,
        availableMemoryBytes: load.availableMemoryBytes / (reserved + 1),
        busyCiJobs: load.busyCiJobs,
        runningThreadCount: load.runningAgents + reserved,
        freeDiskBytes: load.freeDiskBytes,
      };
    });
    const [winner] = rankMachines(facts);
    const chosen = admitted.find(
      (entry) => entry.snapshot.environmentId === winner!.environmentId,
    )!;
    reservations.set(request.key, {
      environmentId: winner!.environmentId,
      at: now,
      confirmed: false,
    });
    return {
      ok: true,
      environmentId: winner!.environmentId,
      label: winner!.label,
      providerInstanceId: admittedInstance(chosen.snapshot, request),
      reason: "placed",
    };
  };

  /** The parent could not start the child there after all. */
  const release = (key: string) => {
    reservations.delete(key);
  };

  return { place, release };
}
