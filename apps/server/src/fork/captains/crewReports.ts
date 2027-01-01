/**
 * Fork: on a crew thread's machine, tells its captain each time a run ends with no next one live.
 * It compares the thread's runs with `crewReportedAt` rather than trusting the event that woke it,
 * so a run that ended while the server was down is reported too. What it owes stays in the machine's
 * records until the captain's machine took it.
 */
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { type CrewJob } from "@t3tools/contracts/captain";
import {
  idleCompactionOf,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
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
import { closingNeeds } from "@t3tools/shared/closingLine";
import { applyAutoTriage, runEdge } from "../threadTriage/triageAutoStage.ts";
import { briefFor } from "./captainBrief.ts";
import { askOwner } from "./crewFleet.ts";
import { linkTo } from "./crewHandlers.ts";
import { type CrewReport, CrewReportReply } from "./crewModel.ts";
import {
  keepBrief,
  type OwedReport,
  oweReports,
  readStore,
  settleReport,
  whereNow,
} from "./crewStore.ts";

export type CrewShell = OrchestrationV2ThreadShell & { readonly crew: CrewJob };

const stateOf = (shell: CrewShell) =>
  JSON.stringify([shell.latestRunId, shell.latestRunCompletedAt, shell.status, shell.crew.captain]);

/** Runs that end within it reach their captain together, and by then the next queued one is live. */
export const GATHER_MS = 1_000;

const millis = DateTime.toEpochMillis;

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

/** What a run asks. The thread's stored asks speak for its last run only. */
const asksAfter = (
  run: OrchestrationV2Run,
  reply: string | null,
  shell: Pick<OrchestrationV2ThreadShell, "latestRunCompletedAt" | "triage">,
) => {
  const isLast =
    shell.latestRunCompletedAt == null ||
    run.completedAt === null ||
    millis(shell.latestRunCompletedAt) <= millis(run.completedAt);
  const stored = isLast ? shell.triage?.needs : undefined;
  // Stored ones come first: a thread with notes keeps asks that its reply does not repeat.
  if (stored?.length) return stored;
  return (run.status === "completed" ? closingNeeds(reply ?? "") : null) ?? [];
};

/** Whether the thread's last run is over for its captain: nothing runs, and nothing it left does. */
const isOver = Effect.fn("captains.isOver")(function* (run: OrchestrationV2Run) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  if ((yield* Clock.currentTimeMillis) - millis(run.completedAt!) < GATHER_MS) return false;
  // Another listener stores what the run asks. Its command has a fixed id, so this waits for it.
  yield* applyAutoTriage(run, "end");
  const shell = yield* threads.getThreadShell(run.threadId);
  if (shell === null || shell.activityRunStatus != null) return false;
  // As it holds the stage (`triageAutoStage.ts`): an ask is needed whatever still runs.
  return (
    asksAfter(run, yield* lastReply(run), shell).length > 0 ||
    !(
      backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
      monitorHoldsWakeCompletion(shell)
    )
  );
});

/**
 * Notes every run that ended since the last look and that the captain must hear of. A run whose next
 * one was there as it ended, or was woken by the work it left, goes on in that one. False while the
 * thread owes more than it can say yet and no turn runs whose end asks again.
 */
const noteEndedRuns = Effect.fn("captains.noteEndedRuns")(function* (shell: CrewShell) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { thread, runs } = yield* threads.getThreadRecords(shell.id, ["runs"]);
  const since = thread.crewReportedAt == null ? -1 : millis(thread.crewReportedAt);
  const candidates = [
    ...runs
      .filter(
        (run) =>
          run.completedAt !== null &&
          millis(run.completedAt) > since &&
          runEdge(run, new Set()) === "end",
      )
      .toSorted((left, right) => millis(left.completedAt!) - millis(right.completedAt!)),
    ...runs.filter(ThreadManagement.isActiveRun),
  ];
  if (candidates.length === 0) return true;
  const { messages } = yield* threads.getThreadRecords(shell.id, ["messages"], {
    messageIds: candidates.map((run) => run.userMessageId),
  });
  const prompts = new Map(messages.map((message) => [message.id, message]));
  // T3's own idle compactions are no work of the agent's.
  const turns = candidates.filter((run) => {
    const prompt = prompts.get(run.userMessageId);
    return prompt === undefined || idleCompactionOf(prompt) === undefined;
  });
  const goesOnIn = (run: OrchestrationV2Run, next: OrchestrationV2Run) => {
    const prompt = prompts.get(next.userMessageId);
    return (
      millis(next.requestedAt) < millis(run.completedAt!) + GATHER_MS ||
      prompt?.creationSource === "provider" ||
      prompt?.notification !== undefined ||
      prompt?.delegatedCompletion !== undefined
    );
  };
  const ended = turns.filter((run) => run.completedAt !== null);
  const last = ended.at(-1);
  if (last === undefined) return true;
  const isLive = ended.length < turns.length;
  const isDue = (run: OrchestrationV2Run, index: number) => {
    const next = turns[index + 1];
    return next === undefined || !goesOnIn(run, next);
  };
  // While a turn runs, the thread does not say what earlier ones left running, and that turn may
  // yet be rolled back. So all wait for it, but an ask, and what came before it, does not.
  let decided = !isLive && (yield* isOver(last)) ? ended.length : 0;
  for (let index = ended.length - 1; decided === 0 && index >= 0; index--) {
    const run = ended[index]!;
    if (index + 1 === turns.length || run.status !== "completed" || !isDue(run, index)) continue;
    if (closingNeeds((yield* lastReply(run)) ?? "")?.length) decided = index + 1;
  }
  const settled = isLive || decided === ended.length;
  if (decided === 0) return settled;
  const due = ended.slice(0, decided).filter(isDue);
  const through = ended[decided - 1]!;
  const { captain, state: job } = shell.crew;
  oweReports(
    due.map((run) => ({
      threadId: shell.id,
      runId: run.id,
      endedAt: millis(run.completedAt!),
      captain,
      job,
    })),
  );
  yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`fork:crew-reported:${shell.id}:${through.id}`),
    threadId: shell.id,
    crewReportedAt: DateTime.formatIso(through.completedAt!),
  });
  return settled;
});

const decodeReply = Schema.decodeUnknownEffect(CrewReportReply);

const send = Effect.fn("captains.sendReport")(function* (owed: OwedReport) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(owed.threadId);
  if (shell === null || shell.deletedAt !== null) return;
  const { runs } = yield* threads.getThreadRecords(shell.id, ["runs"]);
  const run = runs.find(({ id }) => id === owed.runId);
  if (run === undefined) return;
  const captain = whereNow(owed.captain);
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const reply = yield* lastReply(run);
  // Left out before it leaves this machine, unless the captain is claude-only too.
  const claudeOnly = isClaudeOnly(shell);
  const withheld =
    claudeOnly && (yield* briefFor(captain, here, threads.getThreadShell))?.claudeOnly !== true;
  const answer = yield* askOwner(captain.environmentId, "peer/crew-report", {
    captainThreadId: captain.threadId,
    thread: { environmentId: here, threadId: shell.id },
    endedAt: owed.endedAt,
    link: linkTo(here, shell),
    status: run.status,
    job: owed.job,
    reply: withheld ? null : reply,
    asks: withheld ? [] : asksAfter(run, reply, shell),
    claudeOnly,
  } satisfies CrewReport).pipe(Effect.flatMap(decodeReply));
  if (answer.brief !== null) keepBrief(captain, answer.brief);
});

/** The captain takes a thread's reports only in order, so one that fails holds the later ones. */
const sendOwedReports = Effect.gen(function* () {
  const held = new Set<string>();
  for (const owed of readStore().owed) {
    if (held.has(owed.threadId)) continue;
    yield* send(owed).pipe(
      Effect.andThen(Effect.sync(() => settleReport(owed.runId))),
      // Its captain's machine may be away. The next look tries again.
      Effect.catchCause((cause) => {
        held.add(owed.threadId);
        return Effect.logWarning("fork.captains.report-failed", {
          threadId: owed.threadId,
          cause,
        });
      }),
    );
  }
});

export const reportEndedRuns = Effect.fn("captains.reportEndedRuns")(function* (
  crew: ReadonlyArray<CrewShell>,
  /** The state of each thread whose runs are all noted, so an unchanged one is not read again. */
  settled: Map<string, string>,
) {
  for (const shell of crew) {
    const state = stateOf(shell);
    if (settled.get(shell.id) === state) continue;
    const done = yield* noteEndedRuns(shell).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.captains.note-failed", { threadId: shell.id, cause }).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (done) settled.set(shell.id, state);
  }
  yield* sendOwedReports;
});
