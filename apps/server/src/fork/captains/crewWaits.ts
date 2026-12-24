/**
 * Fork: a job that waits on other jobs gets one message when the last of them has closed. The wait
 * then leaves the job, so a job that moves to another thread does not take it along.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the message id is derived synchronously
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type CrewThreadRef } from "@t3tools/contracts/captain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isClaudeOnly } from "../claudeOnly.ts";
import { askOwner } from "./crewFleet.ts";
import { CrewOutcome } from "./crewModel.ts";
import type { CrewShell } from "./crewReports.ts";
import { refKey } from "./crewStore.ts";

const decodeOutcomes = Schema.decodeUnknownEffect(Schema.Tuple([CrewOutcome]));

/** What came of the job, wherever it went on after the thread it is named by. */
const outcomeOf = Effect.fn("captains.outcomeOf")(function* (waitsOn: CrewThreadRef) {
  let ref = waitsOn;
  while (true) {
    const [outcome] = yield* askOwner(ref.environmentId, "peer/crew-outcomes", {
      threadIds: [ref.threadId],
    }).pipe(Effect.flatMap(decodeOutcomes));
    if (outcome.movedTo === undefined) return outcome;
    ref = outcome.movedTo;
  }
});

const outcomeLine = (outcome: CrewOutcome, forClaudeOnly: boolean) => {
  if (outcome.job === null) return `- ${outcome.link}: no longer a job`;
  const said =
    outcome.claudeOnly && !forClaudeOnly
      ? "(outcome left out: that thread is claude-only)"
      : (outcome.outcome ?? "");
  return `- ${outcome.link} ${outcome.job}: ${said}`;
};

/** Names what a thread waits on. */
const setOf = (waitsOn: ReadonlyArray<CrewThreadRef>) =>
  NodeCrypto.createHash("sha256")
    .update(waitsOn.map(refKey).toSorted().join("\n"))
    .digest("hex")
    .slice(0, 32);

const wake = Effect.fn("captains.wakeWaiting")(function* (shell: CrewShell) {
  const waitsOn = shell.crew.waitsOn ?? [];
  if (shell.archivedAt !== null || shell.crew.state !== "open" || waitsOn.length === 0) return;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const set = setOf(waitsOn);
  // Each wait has ids of its own, also one for the same jobs as before: the first not yet over.
  let id = "";
  for (let wait = 0; id === ""; wait++) {
    const candidate = `fork:crew-ready:${shell.id}:${set}:${wait}`;
    if (!(yield* threads.hasReceipt(CommandId.make(`${candidate}:over`)))) id = candidate;
  }
  const endWait = Effect.gen(function* () {
    // Read again: the captain may have changed the job while the others were asked.
    const crew = (yield* threads.getThreadShell(shell.id))?.crew;
    if (crew == null || setOf(crew.waitsOn ?? []) !== set) return;
    const { waitsOn: _, ...job } = crew;
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${id}:over`),
      threadId: shell.id,
      crew: job,
    });
  });
  if (yield* threads.hasReceipt(CommandId.make(id))) return yield* endWait;
  const outcomes: Array<CrewOutcome> = [];
  for (const ref of waitsOn) {
    const outcome = yield* outcomeOf(ref);
    if (outcome.job === "open") return;
    outcomes.push(outcome);
  }
  yield* threads.sendToThread({
    projectId: shell.projectId,
    commandId: CommandId.make(id),
    threadId: shell.id,
    messageId: MessageId.make(id),
    text: `[Every job this one waited on has closed. Go on with yours.]\n\n${outcomes
      .map((outcome) => outcomeLine(outcome, isClaudeOnly(shell)))
      .join("\n")}`,
    attachments: [],
    mode: "queue",
    createdBy: "agent",
    creationSource: "server",
  });
  yield* endWait;
});

export const wakeWaitingJobs = Effect.fn("captains.wakeWaitingJobs")(function* (
  crew: ReadonlyArray<CrewShell>,
) {
  for (const shell of crew) {
    yield* wake(shell).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.captains.wake-failed", { threadId: shell.id, cause }),
      ),
    );
  }
});
