// oxlint-disable effecttsgo/global-date -- stamps fork records with wall-clock time
/** Fork: the hub's merge, pure so it can be tested without servers. */
import type { FleetCoverage, FleetEnvironmentEntry, FleetSnapshot, FleetThread } from "./model.ts";

export type MergeOutcome =
  | { readonly accepted: true; readonly entry: FleetEnvironmentEntry }
  | { readonly accepted: false; readonly reason: string };

/**
 * Merges one environment's snapshot: older or repeated snapshots of an incarnation are ignored; a
 * complete snapshot replaces the environment's records, an incomplete one only adds and updates.
 */
export function mergeSnapshot(
  previous: FleetEnvironmentEntry | undefined,
  next: FleetSnapshot,
  now: number,
): MergeOutcome {
  if (
    previous !== undefined &&
    previous.snapshot.incarnation === next.incarnation &&
    next.seq <= previous.snapshot.seq
  ) {
    return { accepted: false, reason: "out-of-order snapshot" };
  }
  if (next.complete || previous === undefined) {
    return { accepted: true, entry: { snapshot: next, receivedAt: now } };
  }
  const threads = new Map(previous.snapshot.threads.map((thread) => [thread.threadId, thread]));
  for (const thread of next.threads) threads.set(thread.threadId, thread);
  return {
    accepted: true,
    entry: { snapshot: { ...next, threads: [...threads.values()] }, receivedAt: now },
  };
}

/** Stale when the heartbeat is older than `staleAfterMs`; records are kept, never dropped. */
export function coverageOf(
  entries: ReadonlyArray<FleetEnvironmentEntry>,
  now: number,
  staleAfterMs: number,
): ReadonlyArray<FleetCoverage> {
  return entries.map(({ snapshot, receivedAt }) => ({
    environmentId: snapshot.environmentId,
    label: snapshot.label,
    status: now - receivedAt > staleAfterMs ? "stale" : "fresh",
    heartbeatAt: new Date(receivedAt).toISOString(),
    threadCount: snapshot.threads.length,
  }));
}

export const isActive = (thread: FleetThread) =>
  thread.lifecycle === "running" || thread.lifecycle === "idle";
