// oxlint-disable effecttsgo/node-builtin-import -- persists fork records with Node built-ins outside the Effect runtime
/**
 * Fork: the child machine's record of each remote task it runs until the parent takes the
 * result, in `fork-remote-tasks.json` (keyed by the child thread id), so a restart or an
 * unreachable parent only delays delivery. An Auto child also waits here for the parent's code.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { RunId } from "@t3tools/contracts/baseSchemas";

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
  readonly result?: PendingResult;
}

const pendingPath = (userdataDir: string) => NodePath.join(userdataDir, "fork-remote-tasks.json");
const taskEndsPath = (userdataDir: string) =>
  NodePath.join(userdataDir, "fork-remote-task-results.json");

function readRecord<A>(path: string): Record<string, A> {
  try {
    return JSON.parse(NodeFS.readFileSync(path, "utf8")) as Record<string, A>;
  } catch {
    return {};
  }
}

function writeRecord(path: string, record: Record<string, unknown>) {
  NodeFS.writeFileSync(`${path}.tmp`, JSON.stringify(record), { mode: 0o600 });
  NodeFS.renameSync(`${path}.tmp`, path);
}

export const readPending = (userdataDir: string) =>
  readRecord<PendingDelivery>(pendingPath(userdataDir));

/** How a task ended. It outlives the delivery, since the parent can read the task again. */
export interface TaskEnd {
  readonly resultRunId?: RunId;
  /** The work the parent took with the result; what the child does later is not part of it. */
  readonly work?: PendingResult;
  /** Messages still held for the child no longer keep the task open. */
  readonly cancelled?: boolean;
}

export const taskEndOf = (userdataDir: string, threadId: string): TaskEnd =>
  readRecord<TaskEnd>(taskEndsPath(userdataDir))[threadId] ?? {};

/** Keeps the 1,000 tasks that changed last. */
export function updateTaskEnd(userdataDir: string, threadId: string, changes: TaskEnd) {
  const { [threadId]: current, ...others } = readRecord<TaskEnd>(taskEndsPath(userdataDir));
  writeRecord(
    taskEndsPath(userdataDir),
    Object.fromEntries([
      ...Object.entries(others).slice(-999),
      [threadId, { ...current, ...changes }],
    ]),
  );
}

export function updatePending(
  userdataDir: string,
  update: (pending: Record<string, PendingDelivery>) => void,
) {
  const pending = readPending(userdataDir);
  update(pending);
  writeRecord(pendingPath(userdataDir), pending);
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
