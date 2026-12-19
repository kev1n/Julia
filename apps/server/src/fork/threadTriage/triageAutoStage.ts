/**
 * Fork: the server keeps a cataloged thread's stage in step with its runs. A run starting moves
 * it to Doing; a run ending with nothing left running moves it to Waiting on you. Urgency and
 * importance stay the agent's. See FORK.md "Thread triage".
 */
import {
  CommandId,
  idleCompactionOf,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadTriage,
  type ThreadTriageStage,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";

export type RunEdge = "start" | "end";

const STARTED_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
]);
const ENDED_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);
const STAGES_A_RUN_STARTS = new Set<ThreadTriageStage>(["waiting_on_user", "done", "waiting"]);

/**
 * Whether this run event starts or ends the run. A run sends many updates while it is live, so
 * only its first live one starts it: an agent that catalogs Done mid-run is not moved back.
 */
export function runEdge(run: Pick<OrchestrationV2Run, "id" | "status">, started: Set<RunId>) {
  if (STARTED_STATUSES.has(run.status)) {
    if (started.has(run.id)) return null;
    started.add(run.id);
    return "start" satisfies RunEdge;
  }
  if (run.status === "queued" || run.status === "waiting") return null;
  started.delete(run.id);
  return ENDED_STATUSES.has(run.status) ? ("end" satisfies RunEdge) : null;
}

/** The catalog a run's start or end leaves on the thread, or null to leave it as it is. */
export function autoTriage(shell: OrchestrationV2ThreadShell, edge: RunEdge): ThreadTriage | null {
  const triage = shell.triage;
  if (
    triage == null ||
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    shell.settledOverride === "settled" ||
    shell.snoozedUntil != null
  ) {
    return null;
  }
  if (edge === "start") {
    return STAGES_A_RUN_STARTS.has(triage.stage) ? { ...triage, stage: "doing" } : null;
  }
  // Left alone when the agent cataloged another stage during the run, when the next run is
  // already live, or when the run left work running that holds the thread as the sidebar does.
  if (
    triage.stage !== "doing" ||
    shell.activityRunStatus != null ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
    monitorHoldsWakeCompletion(shell)
  ) {
    return null;
  }
  return { ...triage, stage: "waiting_on_user" };
}

export const applyAutoTriage = Effect.fn("fork.threadTriage.autoStage")(function* (
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "userMessageId">,
  edge: RunEdge,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(run.threadId);
  if (shell === null) return;
  const triage = autoTriage(shell, edge);
  if (triage === null) return;
  if (edge === "start") {
    // T3's own idle compaction is no work of the agent's.
    const { messages } = yield* threads.getProjectThreadRecords(
      { projectId: shell.projectId, threadId: run.threadId },
      ["messages"],
      { messageIds: [run.userMessageId] },
    );
    if (messages.some((message) => idleCompactionOf(message) !== undefined)) return;
  }
  // A fixed id per run and edge: a replayed event is answered by the first dispatch's receipt.
  yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`fork:triage-auto:${run.threadId}:${run.id}:${edge}`),
    threadId: run.threadId,
    triage,
  });
});

type RunEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "run.created" | "run.updated" }
>;
const isRunEvent = (event: OrchestrationV2DomainEvent): event is RunEvent =>
  event.type === "run.created" || event.type === "run.updated";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    // One stream in event order, so a run's end is applied before the next run's start.
    const started = new Set<RunId>();
    yield* forkParked(
      orchestrator.streamDomainEvents.pipe(
        Stream.filter(isRunEvent),
        Stream.runForEach((event) => {
          const edge = runEdge(event.payload, started);
          return edge === null
            ? Effect.void
            : applyAutoTriage(event.payload, edge).pipe(
                Effect.provideService(ThreadManagement.ThreadManagementService, threads),
                Effect.catchCause((cause) =>
                  Effect.logWarning("fork.thread-triage.auto-stage-failed", { cause }),
                ),
              );
        }),
        Effect.ignore,
      ),
    );
  }),
);
