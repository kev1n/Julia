/**
 * Fork: the server keeps a cataloged thread's stage in step with its runs. A run starting moves
 * it to Doing; a run ending moves it where its reply's closing line says, to Waiting on you with
 * the asks or to Done, and without that line to Waiting on you. An ask stays until the user writes.
 * Urgency and importance stay the agent's. See FORK.md "Thread triage".
 */
import { CommandId, type RunId } from "@t3tools/contracts/baseSchemas";
import {
  IDLE_COMPACTION_TEXT,
  idleCompactionOf,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { type ThreadTriageStage } from "@t3tools/contracts/threadTriage";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as KeepAwake from "../../background/KeepAwake.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import { closingNeeds, type ThreadNeed } from "@t3tools/shared/closingLine";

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

/**
 * Whether this run event starts or ends the run. A run sends many updates while it is live, so
 * only its first live one starts it: an agent that catalogs Done mid-run is not moved back. Only
 * a run that went live ends: a queued run cancelled before it started never did.
 */
export function runEdge(
  run: Pick<OrchestrationV2Run, "id" | "status" | "startedAt">,
  started: Set<RunId>,
) {
  if (STARTED_STATUSES.has(run.status)) {
    if (started.has(run.id)) return null;
    started.add(run.id);
    return "start" satisfies RunEdge;
  }
  if (run.status === "queued" || run.status === "waiting") return null;
  const wasLive = started.delete(run.id) || run.startedAt !== null;
  return wasLive && ENDED_STATUSES.has(run.status) ? ("end" satisfies RunEdge) : null;
}

export type StageMove = {
  readonly from: ReadonlyArray<ThreadTriageStage>;
  readonly to: ThreadTriageStage;
  readonly needs?: ReadonlyArray<ThreadNeed>;
};

const START_MOVES_FROM: ReadonlyArray<ThreadTriageStage> = ["waiting_on_user", "done", "waiting"];

/**
 * What a run's start or end does to the stage and the asks, or null to leave both. `closing`: what the
 * ended run's reply asks, null when it does not say. `answered`: the user wrote since the thread asked.
 * `keepsNotes`: the run completed in a thread with notes, which hold the asks, so a reply need not say.
 */
export function autoStageMove(
  shell: OrchestrationV2ThreadShell,
  edge: RunEdge,
  closing: ReadonlyArray<ThreadNeed> | null = null,
  answered = false,
  keepsNotes = false,
): StageMove | null {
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
  const { stage } = triage;
  if (edge === "end" && shell.activityRunStatus != null) {
    // The next run is already live, and its end decides the stage. This one only adds what it asks.
    return closing?.length && !answered ? { from: [stage], to: stage, needs: closing } : null;
  }
  const before = triage.needs ?? [];
  // An ask stays until the user writes or a reply says how things stand.
  const after = closing ?? (answered ? [] : before);
  let to = stage;
  if (edge === "start") {
    if (START_MOVES_FROM.includes(stage)) to = "doing";
  } else if (after.length > 0) {
    // The answer is needed whatever the stage, and while work the run left is still running.
    to = "waiting_on_user";
  } else if (
    // Any other stage is the agent's choice, and work the run left running holds the thread in
    // Doing as it does in the sidebar.
    stage === "doing" &&
    !backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) &&
    !monitorHoldsWakeCompletion(shell)
  ) {
    to = closing === null && !keepsNotes ? "waiting_on_user" : "done";
  }
  const replaces = after !== before && after.length + before.length > 0;
  if (to === stage && !replaces) return null;
  return { from: [stage], to, ...(replaces && { needs: after }) };
}

/** An ask that only a reply has joins those in the notes, which the reply need not repeat. */
const allAsks = (noted: ReadonlyArray<ThreadNeed> = [], said: ReadonlyArray<ThreadNeed>) => [
  ...noted,
  ...said.filter(({ text }) => !noted.some((ask) => ask.text === text)),
];

/** What the completed run's last reply asks of the user; null when it does not say. */
const readNeeds = Effect.fn("fork.threadTriage.readNeeds")(function* (
  projectId: OrchestrationV2ThreadShell["projectId"],
  run: OrchestrationV2Run,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads.getProjectThreadRecords(
    { projectId, threadId: run.threadId },
    ["messages", "turnItems"],
    {
      messageRoles: ["assistant"],
      messageRunIds: [run.id],
      turnItemRunId: run.id,
      turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
    },
  );
  return closingNeeds(subagentResultForRun({ ...records, providerTurns: [] }, run).text);
});

/**
 * A row of `orchestration_v2_projection_messages` that the user typed: on the web, desktop or phone,
 * not `/compact` and not the notice Resume sends.
 */
const isTypedPrompt = (sql: SqlClient.SqlClient) => sql`(
  role = 'user'
  AND json_extract(payload_json, '$.createdBy') = 'user'
  AND json_extract(payload_json, '$.creationSource') IN ('web', 'mobile')
  AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
  AND json_extract(payload_json, '$.notification') IS NULL
  AND trim(json_extract(payload_json, '$.text')) NOT LIKE ${`${IDLE_COMPACTION_TEXT}%`}
)`;

/** Whether the user typed the run's own prompt or, given a time, any in the thread since then. */
const userTyped = Effect.fn("fork.threadTriage.userTyped")(function* (
  run: OrchestrationV2Run,
  since: DateTime.Utc | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const written =
    since === null
      ? sql`message_id = ${run.userMessageId}`
      : sql`thread_id = ${run.threadId} AND created_at >= ${DateTime.formatIso(since)}`;
  const typed = yield* sql`
    SELECT 1 FROM orchestration_v2_projection_messages
    WHERE ${written} AND ${isTypedPrompt(sql)}
    LIMIT 1
  `;
  return typed.length > 0;
});

export const applyAutoTriage = Effect.fn("fork.threadTriage.autoStage")(function* (
  run: OrchestrationV2Run,
  edge: RunEdge,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(run.threadId);
  if (shell?.triage == null) return;
  // An ended run is updated again, as when a task it delegated reports. Once a later run has
  // ended, what its reply says is past.
  if (
    edge === "end" &&
    run.completedAt != null &&
    shell.latestRunCompletedAt != null &&
    DateTime.isGreaterThan(shell.latestRunCompletedAt, run.completedAt)
  ) {
    return;
  }
  const { thread } = yield* threads.getProjectThreadRecords(
    { projectId: shell.projectId, threadId: run.threadId },
    [],
  );
  const notes = thread.notes ?? null;
  const completed = edge === "end" && run.status === "completed";
  const said = completed ? yield* readNeeds(shell.projectId, run) : null;
  // Notes hold the asks until they are rewritten. A reply only adds what the run left out of them.
  const wroteNotes =
    notes !== null &&
    run.startedAt !== null &&
    Date.parse(notes.writtenAt) >= DateTime.toEpochMillis(run.startedAt);
  const closing =
    notes === null ? said : wroteNotes || !said?.length ? null : allAsks(shell.triage.needs, said);
  // What this run asks dates from its end. An ask that was open before is older than its start.
  const since = edge === "start" ? null : closing?.length ? run.completedAt : run.startedAt;
  const answered =
    (closing?.length || notes === null) && (closing ?? shell.triage.needs)?.length
      ? yield* userTyped(run, since)
      : false;
  const move = autoStageMove(shell, edge, closing, answered, completed && notes !== null);
  if (move === null) return;
  // T3's own idle compaction is no work of the agent's, starting or ending.
  const { messages } = yield* threads.getProjectThreadRecords(
    { projectId: shell.projectId, threadId: run.threadId },
    ["messages"],
    { messageIds: [run.userMessageId] },
  );
  if (messages.some((message) => idleCompactionOf(message) !== undefined)) return;
  // A fixed id per run and edge: a replayed event is answered by the first dispatch's receipt.
  yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`fork:triage-auto:${run.threadId}:${run.id}:${edge}`),
    threadId: run.threadId,
    triageStageMove: move,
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
    // One stream in event order, so a run's end is applied before the next run's start.
    const started = new Set<RunId>();
    yield* forkParked(
      orchestrator.streamDomainEvents.pipe(
        // A failed subscription resubscribes, as KeepAwake's does.
        Stream.tapCause((cause) =>
          Effect.logWarning("fork.thread-triage.auto-stage-stream-failed", { cause }),
        ),
        Stream.retry(KeepAwake.backoff),
        Stream.filter(isRunEvent),
        Stream.runForEach((event) => {
          const edge = runEdge(event.payload, started);
          return edge === null
            ? Effect.void
            : applyAutoTriage(event.payload, edge).pipe(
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
