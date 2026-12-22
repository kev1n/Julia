/**
 * Fork: when a run ends on a user's own top-level thread that its agent never
 * cataloged, the server asks the agent once to call `t3_thread_triage`.
 * See FORK.md "Thread triage".
 */
import {
  CommandId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as KeepAwake from "../../background/KeepAwake.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";

export const TRIAGE_NUDGE_TEXT =
  "Catalog this thread now with `t3_thread_triage` (urgency, importance, stage).";

/** Not archived, deleted, settled (or about to be) or snoozed: a message wakes nothing parked. */
export const isOpenThread = (thread: OrchestrationV2AppThread) =>
  thread.archivedAt === null &&
  thread.deletedAt === null &&
  thread.settledOverride !== "settled" &&
  thread.settleAfterRunId == null &&
  thread.snoozedUntil == null;

/**
 * Only a thread the user started in the app, listed on its own, still open and
 * never asked before. A thread a scheduled task started (its first message
 * came from the task) or a run a scheduled task sent is left alone, as is a
 * settled or snoozed thread.
 */
export function needsTriageNudge(
  thread: OrchestrationV2AppThread,
  messages: {
    readonly first: Pick<OrchestrationV2ConversationMessage, "scheduledTaskId"> | undefined;
    readonly completed: Pick<OrchestrationV2ConversationMessage, "scheduledTaskId"> | undefined;
  },
): boolean {
  return (
    thread.lineage.parentThreadId === null &&
    thread.createdBy === "user" &&
    (thread.creationSource === "web" || thread.creationSource === "mobile") &&
    thread.delegatedFrom === undefined &&
    thread.linkOrigin === undefined &&
    thread.workflowRun === undefined &&
    isOpenThread(thread) &&
    thread.triage == null &&
    thread.triageNudgedAt == null &&
    messages.first?.scheduledTaskId === undefined &&
    messages.completed?.scheduledTaskId === undefined
  );
}

type RunUpdate = Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>;

export const nudge = Effect.fn("fork.threadTriage.nudge")(function* (event: RunUpdate) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadId = event.payload.threadId;
  const shell = yield* threads.getThreadShell(threadId);
  if (shell === null || shell.triage != null) return;
  const input = { projectId: shell.projectId, threadId };
  // The thread alone rules most runs out before its messages are read.
  const { thread } = yield* threads.getProjectThreadRecords(input, []);
  const unread = { first: undefined, completed: undefined };
  if (!needsTriageNudge(thread, unread)) return;
  const { messages } = yield* threads.getProjectThreadRecords(input, ["messages"], {
    messageRoles: ["user"],
  });
  const first = messages.reduce<(typeof messages)[number] | undefined>(
    (earliest, message) =>
      earliest === undefined ||
      DateTime.toEpochMillis(message.createdAt) < DateTime.toEpochMillis(earliest.createdAt)
        ? message
        : earliest,
    undefined,
  );
  const completed = messages.find((message) => message.id === event.payload.userMessageId);
  if (!needsTriageNudge(thread, { first, completed })) return;
  // Recorded first, under a fixed command id, so the thread is asked at most once.
  yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`fork:triage-nudge:${threadId}:asked`),
    threadId,
    triageNudgedAt: DateTime.formatIso(yield* DateTime.now),
  });
  yield* threads.sendToThread({
    projectId: thread.projectId,
    commandId: CommandId.make(`fork:triage-nudge:${threadId}`),
    threadId,
    messageId: MessageId.make(`fork:triage-nudge:${threadId}`),
    text: TRIAGE_NUDGE_TEXT,
    attachments: [],
    mode: "queue",
    createdBy: "user",
    creationSource: "server",
  });
});

/** Runs `ask` after each run that completes; `name` marks its log lines. */
export const afterCompletedRuns = <E, R>(
  name: string,
  ask: (event: RunUpdate) => Effect.Effect<void, E, R>,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* forkParked(
        orchestrator.streamDomainEvents.pipe(
          // A failed subscription resubscribes, as KeepAwake's does.
          Stream.tapCause((cause) =>
            Effect.logWarning(`fork.thread-triage.${name}-stream-failed`, { cause }),
          ),
          Stream.retry(KeepAwake.backoff),
          Stream.runForEach((event) =>
            event.type === "run.updated" && event.payload.status === "completed"
              ? ask(event).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(`fork.thread-triage.${name}-failed`, { cause }),
                  ),
                )
              : Effect.void,
          ),
          Effect.ignore,
        ),
      );
    }),
  );

export const layer = afterCompletedRuns("nudge", nudge);
