// oxlint-disable effecttsgo/node-builtin-import -- persists fork records with Node built-ins outside the Effect runtime
/**
 * Fork: the child machine's record of each remote task it runs until the parent takes the
 * result, in `fork-remote-tasks.json` (keyed by the child thread id), so a restart or an
 * unreachable parent only delays delivery. An Auto child also waits here for the parent's code.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  ModelSelection,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
} from "@t3tools/contracts";

import type { PeerSource } from "./peer.ts";

/** What an Auto child starts from: the parent's code, packed and held there under `snapshotId`. */
export interface PendingStart {
  readonly snapshotId: string;
  readonly sha: string;
  readonly projectId: string;
  readonly title: string;
  readonly text: string;
  readonly commandId: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/** The child's work, fixed once the task ended. */
export interface PendingResult {
  /** The repository the result ref is held in. */
  readonly repo: string;
  readonly branch: string | null;
  readonly head: string;
  /** A commit on top of `head` with the child's uncommitted work; null when there was none. */
  readonly snapshotHead: string | null;
}

export interface PendingDelivery {
  readonly source: PeerSource;
  readonly createdAt: number;
  /** The hub's Auto placement key, published in this machine's load until delivery. */
  readonly placementKey?: string;
  /** Present until the child's thread is launched. */
  readonly start?: PendingStart;
  /** Why the child could not start; delivered to the parent as a failed task. */
  readonly startError?: string;
  /** The run the task ended with; set once, so later turns of the child do not change its result. */
  readonly resultRunId?: RunId;
  readonly result?: PendingResult;
}

const pendingPath = (userdataDir: string) => NodePath.join(userdataDir, "fork-remote-tasks.json");

export function readPending(userdataDir: string): Record<string, PendingDelivery> {
  try {
    return JSON.parse(NodeFS.readFileSync(pendingPath(userdataDir), "utf8")) as Record<
      string,
      PendingDelivery
    >;
  } catch {
    return {};
  }
}

function writePending(userdataDir: string, pending: Record<string, PendingDelivery>) {
  const path = pendingPath(userdataDir);
  NodeFS.writeFileSync(`${path}.tmp`, JSON.stringify(pending), { mode: 0o600 });
  NodeFS.renameSync(`${path}.tmp`, path);
}

export function updatePending(
  userdataDir: string,
  update: (pending: Record<string, PendingDelivery>) => void,
) {
  const pending = readPending(userdataDir);
  update(pending);
  writePending(userdataDir, pending);
}

/**
 * The Auto placement keys of the tasks this machine still holds, for its published load. A child
 * still fetching code is `starting`, not launched: the hub keeps counting its reservation until
 * the child's own run shows in this machine's load.
 */
export const pendingPlacements = (userdataDir: string) => {
  const launched: string[] = [];
  const starting: string[] = [];
  for (const entry of Object.values(readPending(userdataDir))) {
    if (entry.placementKey === undefined) continue;
    (entry.start === undefined ? launched : starting).push(entry.placementKey);
  }
  return { launched, starting };
};
