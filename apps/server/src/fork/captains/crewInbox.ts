/**
 * Fork: on a captain's machine, hands it the crew reports that wait for it, all of them as one
 * message once it is idle.
 */
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isClaudeOnly } from "../claudeOnly.ts";
import { askOwner } from "./crewFleet.ts";
import type { CrewReport } from "./crewModel.ts";
import { readStore, refKey, updateInbox } from "./crewStore.ts";

/** A page of `t3_thread_read`, which has the rest. */
const MAX_REPLY_CHARS = 20_000;
/** What one fleet result may add to a thread (`remoteTasks.ts`), shared by the replies. */
const MAX_MESSAGE_CHARS = 100_000;

const WITHHELD = "Claude-only, so its reply and asks are left out here.";

function reportText(
  captain: Pick<OrchestrationV2ThreadShell, "tags">,
  reports: ReadonlyArray<CrewReport>,
): string {
  const most = Math.min(MAX_REPLY_CHARS, Math.floor(MAX_MESSAGE_CHARS / reports.length));
  const parts = reports.map((report) => {
    const head = `## ${report.link}: run ${report.status}, job ${report.job}`;
    if (report.claudeOnly && !isClaudeOnly(captain)) return `${head}\n\n${WITHHELD}`;
    const reply = report.reply?.trim() || "(no reply)";
    return [
      head,
      ...(report.asks.length === 0
        ? []
        : [["Open asks:", ...report.asks.map((ask) => `- (${ask.kind}) ${ask.text}`)].join("\n")]),
      `Last reply:\n\n${
        reply.length > most
          ? `${reply.slice(0, most)}\n\n[cut; read the rest with t3_fleet_thread_read]`
          : reply
      }`,
    ].join("\n\n");
  });
  const threads = new Set(reports.map(({ thread }) => refKey(thread))).size;
  return `[Crew report: ${threads === 1 ? "1 thread" : `${threads} threads`}]\n\n${parts.join("\n\n")}`;
}

const deliver = Effect.fn("captains.deliver")(function* (captainThreadId: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadId = ThreadId.make(captainThreadId);
  const captain = yield* threads.getThreadShell(threadId);
  if (captain === null || captain.deletedAt !== null || captain.captain == null) {
    const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    const to = readStore().moves[refKey({ environmentId: here, threadId })]?.to;
    for (const report of readStore().inbox[captainThreadId]?.reports ?? []) {
      if (to !== undefined) {
        yield* askOwner(to.environmentId, "peer/crew-report", {
          ...report,
          captainThreadId: to.threadId,
        });
      }
      updateInbox(captainThreadId, (inbox) => ({ reports: inbox.reports.slice(1) }));
    }
    return;
  }
  // A message that was already fixed may have been sent, so it is finished whatever runs now.
  if (
    readStore().inbox[captainThreadId]?.batch === undefined &&
    captain.activityRunStatus != null
  ) {
    return;
  }
  updateInbox(captainThreadId, (inbox) => ({
    batch: { count: inbox.reports.length, attempt: 0 },
    ...inbox,
  }));
  const { reports: waiting, batch } = readStore().inbox[captainThreadId]!;
  const { count, attempt } = batch!;
  const reports = waiting.slice(0, count);
  const first = reports[0]!;
  const id = `fork:crew-report:${refKey(first.thread)}:${first.endedAt}:${attempt}`;
  yield* threads
    .sendToThread({
      projectId: captain.projectId,
      commandId: CommandId.make(id),
      threadId,
      messageId: MessageId.make(id),
      text: reportText(captain, reports),
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "server",
    })
    .pipe(
      Effect.tapError((error) =>
        // A refused command stays refused under its id, and it sent nothing.
        error._tag === "OrchestratorCommandPreviouslyRejectedError"
          ? Effect.sync(() =>
              updateInbox(captainThreadId, (inbox) => ({
                ...inbox,
                batch: { count, attempt: attempt + 1 },
              })),
            )
          : Effect.void,
      ),
    );
  updateInbox(captainThreadId, (inbox) => ({ reports: inbox.reports.slice(count) }));
});

export const deliverReports = Effect.gen(function* () {
  for (const captainThreadId of Object.keys(readStore().inbox)) {
    yield* deliver(captainThreadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.captains.deliver-failed", { captainThreadId, cause }),
      ),
    );
  }
});
