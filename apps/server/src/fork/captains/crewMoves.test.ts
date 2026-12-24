import { assert, describe, it } from "@effect/vitest";
import { CommandId, EventId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { continueLimitedThreadElsewhere } from "../limitFailover.ts";
import {
  captainRecord,
  createThread,
  endRun,
  jobFor,
  makeMachines,
  otherInstanceId,
  ref,
  round,
  shellOf,
  startRun,
  told,
  turn,
  update,
} from "./captains.testkit.ts";
import { answerHere } from "./crewHandlers.ts";
import { recordMoveAway } from "./crewMoves.ts";

const model = "test-model";
const freeAccount = {
  instanceId: otherInstanceId,
  driver: "codex",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  usageLimits: { checkedAt: "2026-01-01T00:00:00.000Z", windows: [] },
} as unknown as ServerProvider;

/** The thread's turn stops on a usage limit and goes on in a new tab, whose id this returns. */
const failOver = Effect.fn("test.failOver")(function* (id: string) {
  yield* startRun(id, "Go on");
  const run = yield* endRun(id, "", "failed");
  const threadId = ThreadId.make(id);
  const resetAt = DateTime.formatIso(
    DateTime.makeUnsafe((yield* Clock.currentTimeMillis) + 3_600_000),
  );
  const now = yield* DateTime.now;
  const item = `limit:${run.id}`;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(item),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(item),
          type: "error",
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "failed",
          title: "Usage limit reached",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          failure: {
            class: "usage_limit",
            message: "Plan limit reached.",
            code: "usageLimitExceeded",
            retryable: null,
            resetAt,
          },
        },
      },
    ],
  });
  const move = continueLimitedThreadElsewhere(
    { id: threadId, latestRunId: run.id, usageLimitResetAt: resetAt, limitRecovery: null } as never,
    [{ instanceId: otherInstanceId, model }],
    [freeAccount],
    yield* ProjectionStore.ProjectionStoreV2,
    yield* ThreadManagement.ThreadManagementService,
  );
  assert.isTrue(yield* move);
  return (yield* shellOf(id))!.limitRecovery!.continuedIn!;
});

describe("a usage-limit failover", () => {
  it.effect("moves a captain, and its crew on every machine follows", () =>
    Effect.gen(function* () {
      const [desk, box, away] = yield* makeMachines("desk", "box", "away");
      const captain = captainRecord("Ada");
      yield* desk!.on(createThread("captain", { captain }));
      yield* desk!.on(createThread("near", { crew: jobFor("desk", "captain") }));
      yield* box!.on(createThread("far", { crew: jobFor("desk", "captain") }));
      yield* away!.on(createThread("late", { crew: jobFor("desk", "captain") }));

      away!.away = true;
      const next = yield* desk!.on(failOver("captain"));
      assert.isUndefined((yield* desk!.on(shellOf("captain")))?.captain);
      assert.deepEqual((yield* desk!.on(shellOf(next)))?.captain, captain);

      yield* desk!.on(round());
      away!.away = false;
      yield* desk!.on(round());
      for (const [machine, id] of [
        [desk!, "near"],
        [box!, "far"],
        [away!, "late"],
      ] as const) {
        assert.deepEqual((yield* machine.on(shellOf(id)))?.crew?.captain, ref("desk", next));
      }

      // What ends now reaches the replacement, and nothing reaches the old thread.
      yield* desk!.on(endRun(next, "Read up."));
      yield* box!.on(turn("far", "Shipped."));
      yield* box!.on(round());
      yield* desk!.on(round());
      assert.include((yield* desk!.on(told(next))).at(-1), "Shipped.");
      assert.lengthOf(yield* desk!.on(told("captain")), 0);
    }).pipe(Effect.scoped),
  );

  it.effect("hands the replacement the reports its captain had not read", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* createThread("captain", { captain: captainRecord("Ada") });
          yield* createThread("crew", { crew: jobFor("desk", "captain") });
          yield* startRun("captain", "Plan");
          yield* turn("crew", "Done while you were busy.");
          yield* round();
          yield* endRun("captain", "Planned.");
          const next = yield* failOver("captain");
          yield* endRun(next, "Read up.");
          yield* round();
          yield* round();
          const reports = (yield* told(next)).filter((text) => text.includes("[Crew report"));
          assert.lengthOf(reports, 1);
          assert.include(reports[0], "Done while you were busy.");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reaches archived crew, and in either order after two moves", () =>
    Effect.gen(function* () {
      const [desk, box, late] = yield* makeMachines("desk", "box", "late");
      yield* desk!.on(createThread("captain", { captain: captainRecord("Ada") }));
      for (const [machine, id] of [
        [desk!, "shelved"],
        [late!, "crew"],
      ] as const) {
        yield* machine.on(createThread(id, { crew: jobFor("desk", "captain") }));
      }
      yield* desk!.on(
        ThreadManagement.ThreadManagementService.pipe(
          Effect.flatMap((threads) =>
            threads.dispatch({
              type: "thread.archive",
              commandId: CommandId.make("shelve"),
              threadId: ThreadId.make("shelved"),
            }),
          ),
        ),
      );

      // From the desk to the box, and there to a new tab, while a crew machine is away.
      late!.away = true;
      const onBox = ref("box", "captain-on-box");
      yield* desk!.on(
        ThreadManagement.ThreadManagementService.pipe(
          Effect.flatMap((threads) =>
            recordMoveAway(ThreadId.make("captain"), onBox, threads.getThreadShell),
          ),
        ),
      );
      yield* desk!.on(update("captain", { captain: null }));
      yield* box!.on(createThread("captain-on-box", { captain: captainRecord("Ada") }));
      yield* desk!.on(round());
      assert.deepEqual((yield* desk!.on(shellOf("shelved")))?.crew?.captain, onBox);
      const next = yield* box!.on(failOver("captain-on-box"));

      // The box's word, the later move, comes first.
      late!.away = false;
      yield* box!.on(round());
      yield* desk!.on(round());
      const now = ref("box", next);
      assert.deepEqual((yield* late!.on(shellOf("crew")))?.crew?.captain, now);
      assert.deepEqual((yield* desk!.on(shellOf("shelved")))?.crew?.captain, now);
    }).pipe(Effect.scoped),
  );

  it.effect("reaches the crew when two moves are told at the same time", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* createThread("crew", { crew: jobFor("box", "first") });
          const threads = yield* ThreadManagement.ThreadManagementService;
          // The read is slow enough for both to have the crew as it was.
          const slow = ThreadManagement.ThreadManagementService.of({
            ...threads,
            getShellSnapshot: (options) =>
              threads.getShellSnapshot(options).pipe(Effect.tap(() => Effect.sleep("1 second"))),
          });
          const tell = (from: string, to: string) =>
            answerHere("peer/crew-repoint", {
              from: ref("box", from),
              to: ref("box", to),
              brief: { name: "Ada", role: "Runs releases" },
            }).pipe(Effect.provideService(ThreadManagement.ThreadManagementService, slow));
          const both = yield* tell("first", "second").pipe(
            Effect.zip(tell("second", "third"), { concurrent: true }),
            Effect.forkChild,
          );
          yield* TestClock.adjust("3 seconds");
          yield* Fiber.join(both);
          assert.deepEqual((yield* shellOf("crew"))?.crew?.captain, ref("box", "third"));
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("does not wake a job again for what it waited on before", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          const crew = jobFor("desk", "captain");
          const closed = { ...crew, state: "delivered" as const, outcome: "Live." };
          yield* createThread("captain", { captain: captainRecord("Ada") });
          yield* createThread("first", { crew: closed });
          yield* createThread("waiting", { crew: { ...crew, waitsOn: [ref("desk", "first")] } });
          yield* round();
          assert.lengthOf(yield* told("waiting"), 1);
          // What a move takes along, to a new tab or to another machine.
          assert.deepEqual((yield* shellOf("waiting"))?.crew, crew);
          // The same jobs again are a new wait, which ends the same way.
          yield* endRun("waiting", "Going on.");
          yield* update("waiting", { crew: { ...crew, waitsOn: [ref("desk", "first")] } });
          yield* round();
          assert.lengthOf(yield* told("waiting"), 2);
          assert.deepEqual((yield* shellOf("waiting"))?.crew, crew);
          yield* endRun("waiting", "Going on.");
          const next = yield* failOver("waiting");
          const before = yield* told(next);
          yield* round();
          assert.deepEqual(yield* told(next), before);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("moves a crew job, so only the replacement holds it and reports", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          const crew = jobFor("desk", "captain");
          yield* createThread("captain", { captain: captainRecord("Ada") });
          yield* createThread("crew", { crew });
          yield* createThread("waiting", { crew: { ...crew, waitsOn: [ref("desk", "crew")] } });
          const next = yield* failOver("crew");
          assert.isUndefined((yield* shellOf("crew"))?.crew);
          assert.deepEqual((yield* shellOf(next))?.crew, crew);

          yield* endRun(next, "Finished over here.");
          yield* turn("crew", "The user looked at the old tab.");
          yield* round();
          const [report, ...others] = yield* told("captain");
          assert.deepEqual(others, []);
          assert.include(report, `t3-thread://v2/desk/${next}`);
          assert.include(report, "Finished over here.");
          assert.notInclude(report, "old tab");
          // The job it waits on goes on, under the id it knows.
          assert.deepEqual(yield* told("waiting"), []);
        }),
      );
    }).pipe(Effect.scoped),
  );
});

it.effect("an ordinary fork is no captain and has no job", () =>
  Effect.gen(function* () {
    const [desk] = yield* makeMachines("desk");
    yield* desk!.on(
      Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const captain = captainRecord("Ada");
        yield* createThread("captain", { captain });
        yield* createThread("crew", { crew: jobFor("desk", "captain") });
        for (const id of ["captain", "crew"]) {
          const { id: runId } = yield* turn(id, "Done.");
          const targetThreadId = ThreadId.make(`${id}-fork`);
          yield* threads.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`fork:${id}`),
            sourceThreadId: ThreadId.make(id),
            targetThreadId,
            sourcePoint: { type: "run", runId },
            createdBy: "user",
            creationSource: "web",
          });
          const fork = yield* shellOf(targetThreadId);
          assert.isDefined(fork ?? undefined);
          assert.isUndefined(fork?.captain);
          assert.isUndefined(fork?.crew);
        }
        assert.deepEqual((yield* shellOf("captain"))?.captain, captain);
        assert.isDefined((yield* shellOf("crew"))?.crew);
      }),
    );
  }).pipe(Effect.scoped),
);
