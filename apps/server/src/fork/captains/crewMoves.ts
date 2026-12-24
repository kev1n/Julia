/**
 * Fork: a captain or a crew thread that goes on in another thread, in a new tab at a usage limit
 * (`limitFailover.ts`) or on another machine (`ThreadHandoff.ts`). The records move with it in the
 * orchestrator; this keeps where they went, and tells every machine's crew of a captain that moved.
 */
import type { CrewMove } from "@t3tools/contracts/crewBrief";
import type { CrewThreadRef } from "@t3tools/contracts/captain";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { briefFor, briefOf, type ReadShell } from "./captainBrief.ts";
import { allMachines, askOwner } from "./crewFleet.ts";
import { wakeCrewWorker } from "./crewSignal.ts";
import { keepBrief, keepMove, readStore, refKey, thisMachine } from "./crewStore.ts";

type Records = Pick<OrchestrationV2AppThread, "captain" | "crew" | "tags">;

/** `records` is a thread that still, or already, holds what moves. */
const record = Effect.fn("captains.recordMove")(function* (
  fromId: ThreadId,
  to: CrewThreadRef,
  records: Records,
) {
  if (records.captain == null && records.crew == null) return;
  const environmentId = thisMachine();
  if (environmentId === null) return yield* Effect.die("The captains' records are not open yet.");
  const from = { environmentId, threadId: fromId };
  if (readStore().moves[refKey(from)]?.to.threadId === to.threadId) return;
  keepMove({
    from,
    to,
    ...(records.captain == null ? {} : { brief: briefOf(records.captain, records) }),
    told: [],
  });
  yield* wakeCrewWorker;
});

/** The thread `to`, here, has taken the place of `fromId`. */
export const recordTakeover = (fromId: ThreadId, to: Records & { readonly id: ThreadId }) =>
  Effect.suspend(() =>
    record(fromId, { environmentId: thisMachine() as EnvironmentId, threadId: to.id }, to),
  );

/** Before the thread is marked as gone, while it still holds them; a retry records the same move. */
export const recordMoveAway = Effect.fn("captains.recordMoveAway")(function* <E>(
  threadId: ThreadId,
  { environmentId, threadId: movedTo }: CrewThreadRef,
  getThreadShell: ReadShell<E>,
) {
  const shell = yield* getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (shell !== null) yield* record(threadId, { environmentId, threadId: movedTo }, shell);
});

/** What a thread that moves to another machine takes along. */
export const crewForMove = Effect.fn("captains.crewForMove")(function* <E>(
  { captain, crew }: Records,
  here: EnvironmentId,
  getThreadShell: ReadShell<E>,
) {
  if (captain != null) return { captain };
  if (crew == null) return {};
  const brief = yield* briefFor(crew.captain, here, getThreadShell);
  return { crew: { job: crew, ...(brief === undefined ? {} : { brief }) } satisfies CrewMove };
});

/** The job of a thread that moved here. */
export const movedCrew = (move: CrewMove | undefined, now: DateTime.Utc) => {
  if (move === undefined) return {};
  if (move.brief !== undefined) keepBrief(move.job.captain, move.brief);
  return { crew: move.job, crewReportedAt: now };
};

/** Tells each machine once; one that is away hears of it when it is back. */
export const tellCrews = Effect.gen(function* () {
  const waiting = Object.values(readStore().moves).filter(({ brief }) => brief !== undefined);
  if (waiting.length === 0) return;
  const machines = yield* allMachines;
  for (const { from, to, brief } of waiting) {
    for (const { environmentId } of machines) {
      if (readStore().moves[refKey(from)]?.told.includes(environmentId)) continue;
      yield* askOwner(environmentId, "peer/crew-repoint", { from, to, brief }).pipe(
        Effect.andThen(
          Effect.sync(() => {
            const move = readStore().moves[refKey(from)]!;
            keepMove({ ...move, told: [...move.told, environmentId] });
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("fork.captains.repoint-failed", { environmentId, cause }),
        ),
      );
    }
  }
});
