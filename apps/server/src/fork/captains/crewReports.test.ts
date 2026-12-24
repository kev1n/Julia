import { assert, describe, it } from "@effect/vitest";
import { CLAUDE_ONLY_TAG } from "@t3tools/contracts/threadTags";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as CrewWorker from "./crewWorker.ts";
import { keepReport, readStore } from "./crewStore.ts";
import {
  captainRecord,
  createThread,
  endRun,
  jobFor,
  makeMachines,
  round,
  startRun,
  told,
  turn,
} from "./captains.testkit.ts";

const crewOf = (captain: string, ...crew: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* createThread(captain, { captain: captainRecord("Ada") });
    for (const id of crew) yield* createThread(id, { crew: jobFor("desk", captain) });
  });

describe("crew reports", () => {
  it.effect("tell the captain once how a run ended, its last reply and its open asks", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "crew");
          yield* turn("crew", "Built it.\n\nNeeds you (money): Buy the domain?");
          yield* round();
          yield* round();

          const [message, ...others] = yield* told("captain");
          assert.deepEqual(others, []);
          for (const part of [
            "[Title of crew](t3-thread://v2/desk/crew): run completed, job open",
            "- (money) Buy the domain?",
            "Built it.",
          ]) {
            assert.include(message, part);
          }
          assert.lengthOf(yield* told("crew"), 0);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("start by themselves when a run ends", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* Layer.build(CrewWorker.layer);
          yield* crewOf("captain", "crew");
          yield* turn("crew", "Done.");
          const threads = yield* ThreadManagement.ThreadManagementService;
          const arrived = yield* threads.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) => event.type === "message.updated" && event.threadId === "captain",
            ),
            Stream.runHead,
            Effect.forkChild,
          );
          yield* TestClock.adjust("1 minute");
          yield* Fiber.join(arrived);
          assert.lengthOf(yield* told("captain"), 1);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("wait for a busy captain and reach it as one message", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "one", "two");
          yield* startRun("captain", "Plan the week");
          yield* turn("one", "First done.");
          yield* round();
          yield* turn("two", "Second done.");
          yield* round();
          assert.lengthOf(yield* told("captain"), 0);

          yield* endRun("captain", "Planned.");
          yield* round();
          const messages = yield* told("captain");
          assert.lengthOf(messages, 1);
          assert.include(messages[0], "[Crew report: 2 threads]");
          assert.include(messages[0], "First done.");
          assert.include(messages[0], "Second done.");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("that come in together reach an idle captain as one message", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "one", "two");
          yield* startRun("two", "Go on");
          yield* turn("one", "First done.");
          yield* endRun("two", "Second done.");
          yield* round();
          assert.lengthOf(yield* told("captain"), 1);
          assert.include((yield* told("captain"))[0], "[Crew report: 2 threads]");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("survive a restart at every step and never come twice", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "crew");
          // The run ended and the server stopped before it looked: the next process reports it.
          yield* startRun("captain", "Plan the week");
          yield* turn("crew", "Done before the restart.");
          yield* round(new Map());
          // The report waits in the file, past another restart.
          assert.lengthOf(readStore().inbox.captain!.reports, 1);
          const waiting = readStore().inbox.captain!.reports[0]!;
          yield* endRun("captain", "Planned.");
          yield* round(new Map());
          assert.lengthOf(yield* told("captain"), 1);

          // The crew's side stopped before it noted the report, and sends it again.
          keepReport(waiting);
          assert.isUndefined(readStore().inbox.captain);
          yield* endRun("captain", "Read it.");
          yield* round(new Map());
          assert.lengthOf(yield* told("captain"), 1);
        }),
      );
    }).pipe(Effect.scoped),
  );

  /** A round while the crew thread's subagent works; the thread shows it only between turns. */
  const roundWithSubagent = (memory: Map<string, string>) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const working = { pendingBackgroundTasks: [{ taskId: "helper", kind: "subagent" }] };
      yield* round(memory).pipe(
        Effect.provideService(
          ThreadManagement.ThreadManagementService,
          ThreadManagement.ThreadManagementService.of({
            ...threads,
            getThreadShell: (id) =>
              threads
                .getThreadShell(id)
                .pipe(
                  Effect.map((shell) =>
                    shell?.id === "crew" && shell.activityRunStatus == null
                      ? ({ ...shell, ...working } as typeof shell)
                      : shell,
                  ),
                ),
          }),
        ),
      );
    });

  it.effect("wait while a run's own subagent works on, also through the user's next turn", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "crew");
          const memory = new Map<string, string>();
          yield* turn("crew", "The helper is still at it.");
          yield* roundWithSubagent(memory);
          yield* TestClock.adjust("5 seconds");
          yield* startRun("crew", "What is the state?");
          yield* roundWithSubagent(memory);
          assert.lengthOf(yield* told("captain"), 0);
          yield* endRun("crew", "Half done.");
          yield* roundWithSubagent(memory);
          assert.lengthOf(yield* told("captain"), 0);

          yield* round(memory);
          const messages = yield* told("captain");
          assert.lengthOf(messages, 1);
          assert.include(messages[0], "The helper is still at it.");
          assert.include(messages[0], "Half done.");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("come for a run whose next one is rolled back, and for a thread archived at once", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "crew", "shelved");
          const memory = new Map<string, string>();
          yield* turn("crew", "Built it.");
          yield* startRun("crew", "Also this");
          yield* round(memory);
          yield* endRun("crew", "Never mind.", "rolled_back");
          yield* turn("shelved", "Done and shelved.");
          const threads = yield* ThreadManagement.ThreadManagementService;
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("shelve"),
            threadId: ThreadId.make("shelved"),
          });
          yield* round(memory);
          const messages = yield* told("captain");
          assert.lengthOf(messages, 1);
          assert.include(messages[0], "Built it.");
          assert.include(messages[0], "Done and shelved.");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("cross machines, and wait for one that is away", () =>
    Effect.gen(function* () {
      const [desk, box] = yield* makeMachines("desk", "box");
      yield* desk!.on(crewOf("captain"));
      yield* box!.on(createThread("crew", { crew: jobFor("desk", "captain") }));

      desk!.away = true;
      yield* box!.on(turn("crew", "Done on the box."));
      yield* box!.on(round());
      desk!.away = false;
      yield* box!.on(round());
      yield* box!.on(round());
      yield* desk!.on(round());

      const messages = yield* desk!.on(told("captain"));
      assert.lengthOf(messages, 1);
      assert.include(messages[0], "t3-thread://v2/box/crew");
      assert.include(messages[0], "Done on the box.");
      assert.lengthOf(yield* box!.on(told("crew")), 0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "are all kept for a captain whose machine is away, in one message once it is back",
    () =>
      Effect.gen(function* () {
        const [desk, box] = yield* makeMachines("desk", "box");
        yield* desk!.on(crewOf("captain"));
        yield* box!.on(createThread("crew", { crew: jobFor("desk", "captain") }));
        const memory = new Map<string, string>();
        desk!.away = true;
        yield* box!.on(turn("crew", "First done.\n\nNeeds you (money): Buy it?"));
        yield* box!.on(round(memory));
        // Two that end before the next look, and a restart, lose none either.
        yield* box!.on(turn("crew", "Second done."));
        yield* TestClock.adjust("5 seconds");
        yield* box!.on(turn("crew", "Third done."));
        yield* box!.on(round(memory));
        desk!.away = false;
        yield* box!.on(round());
        yield* box!.on(round());
        yield* desk!.on(round());

        const messages = yield* desk!.on(told("captain"));
        assert.lengthOf(messages, 1);
        assert.include(messages[0], "[Crew report: 1 thread]");
        const places = ["First done.", "Second done.", "Third done."].map((reply) => {
          assert.lengthOf(messages[0]!.split(`Last reply:\n\n${reply}`), 2, reply);
          return messages[0]!.indexOf(reply);
        });
        assert.deepEqual(
          places,
          places.toSorted((left, right) => left - right),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("leave out a run whose next one was there as it ended", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* crewOf("captain", "crew");
          yield* turn("crew", "Half of it.");
          yield* turn("crew", "All of it.");
          yield* round();
          const messages = yield* told("captain");
          assert.lengthOf(messages, 1);
          assert.include(messages[0], "All of it.");
          assert.notInclude(messages[0], "Half of it.");
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("carry no text of a claude-only thread to a captain that is not", () =>
    Effect.gen(function* () {
      const [desk, box] = yield* makeMachines("desk", "box");
      yield* desk!.on(createThread("captain", { captain: captainRecord("Ada") }));
      yield* desk!.on(
        createThread("mail-captain", { captain: captainRecord("Bo"), tags: [CLAUDE_ONLY_TAG] }),
      );
      const secret = "The customer wrote.\n\nNeeds you (customer data): Tell Jo?";
      for (const [id, captain] of [
        ["mail", "captain"],
        ["other-mail", "mail-captain"],
      ] as const) {
        yield* box!.on(
          createThread(id, { crew: jobFor("desk", captain), tags: [CLAUDE_ONLY_TAG] }),
        );
        yield* box!.on(turnPastClaudeCheck(id, secret));
      }
      yield* box!.on(round());
      assert.notInclude(
        JSON.stringify(yield* desk!.on(Effect.sync(() => readStore().inbox.captain))),
        "customer",
      );
      yield* desk!.on(round());

      const [toCaptain] = yield* desk!.on(told("captain"));
      assert.include(toCaptain, "t3-thread://v2/box/mail): run completed, job open");
      for (const text of ["customer", "Jo", "Title of"]) assert.notInclude(toCaptain, text);
    }).pipe(Effect.scoped),
  );
});

/** The adapter here is no Claude, so the run is written past the orchestrator's check. */
const turnPastClaudeCheck = (id: string, reply: string) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const tag = (tagged: boolean) =>
      threads.dispatch({
        type: "thread.tag.set",
        commandId: `tag:${id}:${tagged}` as never,
        threadId: ThreadId.make(id),
        tag: CLAUDE_ONLY_TAG,
        tagged,
      });
    yield* tag(false);
    yield* turn(id, reply);
    yield* tag(true);
  });
