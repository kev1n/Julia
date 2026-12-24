// oxlint-disable effecttsgo/node-builtin-import -- writes the server's own files with Node built-ins
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ForkAnswerThreadAskInput } from "@t3tools/contracts/forkAsks";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../../processRunner.ts";
import { applyAutoTriage } from "../threadTriage/triageAutoStage.ts";
import { answerOutsideAsk, listOutsideAsks } from "./askSources.ts";
import {
  createThread,
  endRun,
  makeMachines,
  runsOf,
  shellOf,
  startRun,
  told,
} from "./captains.testkit.ts";
import { answerThreadAsk } from "./threadAsk.ts";

const money = { kind: "money", text: "Buy the domain for $12?" };
const taste = { kind: "taste", text: "Blue or green?" };

describe("answering one ask of a thread", () => {
  it.effect("sends the answer with its question and keeps the other asks", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      yield* desk!.on(
        Effect.gen(function* () {
          yield* createThread("asks");
          yield* startRun("asks", "Set it up");
          const asked = yield* endRun(
            "asks",
            `Ready.\n\nNeeds you (money): ${money.text}\nNeeds you (taste): ${taste.text}`,
          );
          yield* applyAutoTriage(asked, "end");
          assert.deepEqual((yield* shellOf("asks"))?.triage?.needs, [money, taste]);

          const input: ForkAnswerThreadAskInput = {
            commandId: CommandId.make("answer-1"),
            threadId: ThreadId.make("asks"),
            ask: money,
            answer: "Yes, buy it.",
          };
          yield* answerThreadAsk(input);
          yield* answerThreadAsk(input);
          const [message, ...others] = yield* told("asks");
          assert.deepEqual(others, []);
          for (const part of [money.text, "Yes, buy it.", `Needs you (taste): ${taste.text}`]) {
            assert.include(message, part);
          }

          // The run the answer starts, and its end without a closing line, leave the other ask.
          yield* applyAutoTriage((yield* runsOf("asks")).at(-1)!, "start");
          assert.deepEqual((yield* shellOf("asks"))?.triage?.needs, [taste]);
          yield* applyAutoTriage(yield* endRun("asks", "Bought."), "end");
          const { triage } = (yield* shellOf("asks"))!;
          assert.deepEqual(triage?.needs, [taste]);
          assert.strictEqual(triage?.stage, "waiting_on_user");

          const gone = yield* answerThreadAsk({
            ...input,
            commandId: CommandId.make("answer-2"),
          }).pipe(Effect.flip);
          assert.include(gone.message, "no longer open");
          assert.lengthOf(yield* told("asks"), 1);
        }),
      );
    }).pipe(Effect.scoped),
  );
});

describe("asks from outside T3", () => {
  const node = (script: string, ...args: ReadonlyArray<string>) => [
    process.execPath,
    "-e",
    script,
    ...args,
  ];

  it.live("lists each source's asks, or why it could not, and hands an answer over", () =>
    Effect.gen(function* () {
      const [desk] = yield* makeMachines("desk");
      const file = NodePath.join(desk!.folder, "fork-ask-sources.json");
      const answered = NodePath.join(desk!.folder, "answered.json");
      yield* desk!.on(
        Effect.gen(function* () {
          assert.deepEqual(yield* listOutsideAsks, { sources: [] });

          const ask = { id: "a1", question: "Refund <b>Jo</b>?", allowText: true };
          const source = (id: string, list: ReadonlyArray<string>) => ({
            id,
            label: `Source ${id}`,
            list,
            answer: node(
              "require('fs').writeFileSync(process.argv[1], require('fs').readFileSync(0))",
              answered,
            ),
          });
          const prints = (value: unknown) =>
            node("process.stdout.write(process.argv[1])", JSON.stringify(value));
          NodeFS.writeFileSync(
            file,
            JSON.stringify([
              source(
                "good",
                prints({
                  asks: [
                    { ...ask, link: "https://example.com/1" },
                    { ...ask, id: "a2", link: "javascript:alert(1)" },
                  ],
                }),
              ),
              source("shell", prints({ asks: [{ ...ask, question: "$(whoami) `id`; ls" }] })),
              source("fails", node("console.error('no login'); process.exit(3)")),
              source("garbled", prints({ asks: [{ id: "x" }] })),
              source("missing", ["/nonexistent/command"]),
            ]),
          );
          const { sources } = yield* listOutsideAsks;
          const [good, shell, ...broken] = sources;
          assert.deepEqual(good?.asks, [
            { ...ask, link: "https://example.com/1" },
            { ...ask, id: "a2" },
          ]);
          assert.isUndefined(good?.error);
          assert.strictEqual(shell?.asks[0]?.question, "$(whoami) `id`; ls");
          assert.deepEqual(
            broken.map(({ id, asks }) => [id, asks]),
            [
              ["fails", []],
              ["garbled", []],
              ["missing", []],
            ],
          );
          for (const { error } of broken) assert.isNotEmpty(error);
          assert.include(broken[0]?.error, "no login");

          const sourceId = "good";
          yield* answerOutsideAsk({ sourceId, askId: "a1", text: "Yes; `rm -rf`" });
          assert.deepEqual(JSON.parse(NodeFS.readFileSync(answered, "utf8")), {
            id: "a1",
            text: "Yes; `rm -rf`",
          });
          for (const refused of [
            { sourceId, askId: "a1" },
            { sourceId: "unknown", askId: "a1", text: "Yes" },
          ]) {
            assert.strictEqual(
              (yield* answerOutsideAsk(refused).pipe(Effect.flip))._tag,
              "ForkAskError",
            );
          }

          NodeFS.writeFileSync(file, "{ not a list");
          const [unreadable] = (yield* listOutsideAsks).sources;
          assert.include(unreadable?.error, "could not be read");
        }).pipe(Effect.provide(ProcessRunner.layer)),
      );
    }).pipe(Effect.scoped),
  );
});
