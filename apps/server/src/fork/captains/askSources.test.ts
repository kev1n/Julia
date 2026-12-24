// oxlint-disable effecttsgo/node-builtin-import -- writes the server's own file with Node built-ins
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../processRunner.ts";
import { answerOutsideAsk, listOutsideAsks } from "./askSources.ts";
import { makeMachines } from "./captains.testkit.ts";

const ask = (id: string) => ({ id, question: `Question ${id}?`, allowText: true });

/** One source whose `list` runs end only when the test says how. */
const slowSource = Effect.fn("test.slowSource")(function* (id: string) {
  const [desk] = yield* makeMachines("desk");
  NodeFS.writeFileSync(
    NodePath.join(desk!.folder, "fork-ask-sources.json"),
    JSON.stringify([{ id, label: id, list: ["list", id], answer: ["answer", id] }]),
  );
  type Ended = { readonly code: number; readonly stdout: string };
  const begun = yield* Queue.unbounded<Deferred.Deferred<Ended>>();
  let runs = 0;
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command }) =>
      Effect.gen(function* () {
        let ended: Ended = { code: 0, stdout: "" };
        if (command === "list") {
          runs += 1;
          const end = yield* Deferred.make<Ended>();
          yield* Queue.offer(begun, end);
          ended = yield* Deferred.await(end);
        }
        return {
          stdout: ended.stdout,
          stderr: ended.code === 0 ? "" : "not reachable",
          code: ended.code as ChildProcessSpawner.ExitCode,
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const here = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    desk!.on(effect.pipe(Effect.provideService(ProcessRunner.ProcessRunner, runner)));
  /** Waits for the next run to begin; the test then ends it, and the server takes in what it said. */
  const nextRun = Queue.take(begun).pipe(
    Effect.map((end) => {
      const endAs = (ended: Ended) =>
        Deferred.succeed(end, ended).pipe(Effect.andThen(TestClock.adjust(0)));
      return {
        prints: (...ids: ReadonlyArray<string>) =>
          endAs({ code: 0, stdout: JSON.stringify({ asks: ids.map(ask) }) }),
        fails: endAs({ code: 1, stdout: "" }),
      };
    }),
  );
  const list = here(listOutsideAsks).pipe(
    Effect.map(({ sources: [source] }) => ({
      asks: source!.asks.map((open) => open.id),
      error: source!.error,
    })),
  );
  return {
    runs: () => runs,
    nextRun,
    list,
    answer: (askId: string) => here(answerOutsideAsk({ sourceId: id, askId, text: "Yes" })),
    /** The first read, which found these. */
    first: Effect.fn("test.first")(function* (...ids: ReadonlyArray<string>) {
      const reading = yield* Effect.forkChild(list);
      yield* (yield* nextRun).prints(...ids);
      yield* Fiber.join(reading);
    }),
  };
});

describe("asks from a slow source", () => {
  it.effect("are read by one run at a time, which only the first clients wait for", () =>
    Effect.gen(function* () {
      const source = yield* slowSource("one-run");
      const first = yield* Effect.all([source.list, source.list], {
        concurrency: "unbounded",
      }).pipe(Effect.forkChild);
      yield* (yield* source.nextRun).prints("a");
      const read = { asks: ["a"], error: undefined };
      assert.deepEqual(yield* Fiber.join(first), [read, read]);
      assert.strictEqual(source.runs(), 1);

      yield* TestClock.adjust("59 seconds");
      yield* source.list;
      // Due again: every client has the kept asks at once, and one run starts for all of them.
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* source.list, read);
      const second = yield* source.nextRun;
      yield* TestClock.adjust("2 minutes");
      for (let client = 0; client < 3; client++) assert.deepEqual(yield* source.list, read);
      yield* second.prints("a", "b");
      assert.strictEqual(source.runs(), 2);
      assert.deepEqual((yield* source.list).asks, ["a", "b"]);
    }).pipe(Effect.scoped),
  );

  it.effect("leave when they are answered, also for a run that was already reading", () =>
    Effect.gen(function* () {
      const source = yield* slowSource("answered");
      yield* source.first("a", "b");
      yield* TestClock.adjust("1 minute");
      yield* source.list;
      const reading = yield* source.nextRun;
      yield* source.answer("a");
      assert.deepEqual((yield* source.list).asks, ["b"]);
      yield* reading.prints("a", "b");
      assert.deepEqual((yield* source.list).asks, ["b"]);

      // A run that started after the answer knows better.
      yield* TestClock.adjust("1 minute");
      yield* source.list;
      yield* (yield* source.nextRun).prints("a", "b");
      assert.deepEqual((yield* source.list).asks, ["a", "b"]);
    }).pipe(Effect.scoped),
  );

  it.effect("stay beside the error when a later read fails", () =>
    Effect.gen(function* () {
      const source = yield* slowSource("failing");
      yield* source.first("a");
      yield* TestClock.adjust("1 minute");
      yield* source.list;
      yield* (yield* source.nextRun).fails;
      const failed = yield* source.list;
      assert.deepEqual(failed.asks, ["a"]);
      assert.include(failed.error, "not reachable");

      yield* TestClock.adjust("1 minute");
      yield* source.list;
      yield* (yield* source.nextRun).prints("b");
      assert.deepEqual(yield* source.list, { asks: ["b"], error: undefined });
    }).pipe(Effect.scoped),
  );
});
