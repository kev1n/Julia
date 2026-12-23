/**
 * Fork: on a crew thread's machine, tells its captain each time a run ends with no next one live.
 * It compares the thread's runs with `crewReportedAt` rather than trusting the event that woke it,
 * so a run that ended while the server was down is reported too.
 */
import {
  CommandId,
  type CrewJob,
  idleCompactionOf,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { subagentResultForRun } from "@t3tools/provider-core/server/subagentProjection";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isClaudeOnly } from "../claudeOnly.ts";
import { closingNeeds } from "../threadTriage/closingLine.ts";
import { applyAutoTriage, runEdge } from "../threadTriage/triageAutoStage.ts";
import { briefFor } from "./captainBrief.ts";
import { askOwner } from "./crewFleet.ts";
import { linkTo } from "./crewHandlers.ts";
import { type CrewReport, CrewReportReply } from "./crewModel.ts";
import { keepBrief } from "./crewStore.ts";

export type CrewShell = OrchestrationV2ThreadShell & { readonly crew: CrewJob };

const stateOf = (shell: CrewShell) =>
  JSON.stringify([shell.latestRunId, shell.latestRunCompletedAt, shell.status, shell.crew.captain]);

/** Runs that end within it reach their captain together, and by then the next queued one is live. */
export const GATHER_MS = 1_000;

/** The last run the captain has not heard of, leaving out T3's own idle compactions. */
const unreportedRun = Effect.fn("captains.unreportedRun")(function* (shell: CrewShell) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { thread, runs } = yield* threads.getThreadRecords(shell.id, ["runs"]);
  const since = thread.crewReportedAt == null ? -1 : DateTime.toEpochMillis(thread.crewReportedAt);
  const ended = runs
    .flatMap((run) =>
      run.completedAt !== null &&
      runEdge(run, new Set()) === "end" &&
      DateTime.toEpochMillis(run.completedAt) > since
        ? [{ run, endedAt: DateTime.toEpochMillis(run.completedAt) }]
        : [],
    )
    .toSorted((left, right) => right.endedAt - left.endedAt);
  if (ended.length === 0) return undefined;
  const { messages } = yield* threads.getThreadRecords(shell.id, ["messages"], {
    messageIds: ended.map(({ run }) => run.userMessageId),
  });
  const compactions = new Set(
    messages.flatMap((message) => (idleCompactionOf(message) === undefined ? [] : [message.id])),
  );
  return ended.find(({ run }) => !compactions.has(run.userMessageId));
});

const lastReply = Effect.fn("captains.lastReply")(function* (run: OrchestrationV2Run) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads.getThreadRecords(
    run.threadId,
    ["messages", "turnItems", "providerTurns"],
    {
      messageRoles: ["assistant"],
      messageRunIds: [run.id],
      turnItemRunIds: [run.id],
      providerTurnAttemptIds: run.activeAttemptId == null ? [] : [run.activeAttemptId],
      turnItemTypes: ["assistant_message", "error"],
    },
  );
  return subagentResultForRun(records, run).text;
});

const decodeReply = Schema.decodeUnknownEffect(CrewReportReply);

/** Reports the thread's last ended run once; false while it owes a report it cannot give yet. */
const reportThread = Effect.fn("captains.reportThread")(function* (before: CrewShell) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const unreported = yield* unreportedRun(before);
  if (unreported === undefined) return true;
  const { run, endedAt } = unreported;
  if ((yield* Clock.currentTimeMillis) - endedAt < GATHER_MS) return false;
  // Another listener stores what the run asks. Its command has a fixed id, so this waits for it.
  yield* applyAutoTriage(run, "end");
  const shell = yield* threads.getThreadShell(before.id);
  if (shell?.crew == null || shell.activityRunStatus != null) return false;
  const reply = yield* lastReply(run);
  const asks =
    (run.status === "completed" ? closingNeeds(reply ?? "") : null) ?? shell.triage?.needs ?? [];
  // As it holds the stage (`triageAutoStage.ts`): an ask is needed whatever still runs.
  if (
    asks.length === 0 &&
    (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
      monitorHoldsWakeCompletion(shell))
  ) {
    return false;
  }
  const { captain, state: job } = shell.crew;
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  // Left out before it leaves this machine, unless the captain is claude-only too.
  const claudeOnly = isClaudeOnly(shell);
  const withheld =
    claudeOnly && (yield* briefFor(captain, here, threads.getThreadShell))?.claudeOnly !== true;
  const answer = yield* askOwner(captain.environmentId, "peer/crew-report", {
    captainThreadId: captain.threadId,
    thread: { environmentId: here, threadId: shell.id },
    endedAt,
    link: linkTo(here, shell),
    status: run.status,
    job,
    reply: withheld ? null : reply,
    asks: withheld ? [] : asks,
    claudeOnly,
  } satisfies CrewReport).pipe(Effect.flatMap(decodeReply));
  if (answer.brief !== null) keepBrief(captain, answer.brief);
  yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`fork:crew-reported:${shell.id}:${run.id}`),
    threadId: shell.id,
    crewReportedAt: DateTime.formatIso(DateTime.makeUnsafe(endedAt)),
  });
  return true;
});

export const reportEndedRuns = Effect.fn("captains.reportEndedRuns")(function* (
  crew: ReadonlyArray<CrewShell>,
  /** The state of each thread that owed no report, so an unchanged one is not read again. */
  settled: Map<string, string>,
) {
  for (const shell of crew) {
    const state = stateOf(shell);
    if (shell.activityRunStatus != null || settled.get(shell.id) === state) continue;
    const done = yield* reportThread(shell).pipe(
      // Its captain's machine may be away. The next look tries again.
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.captains.report-failed", { threadId: shell.id, cause }).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (done) settled.set(shell.id, state);
  }
});
