import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

it.effect("a repeating task goes on after a failed turn held its waiting copy", () =>
  Effect.gen(function* () {
    const startIso = "2026-07-01T09:00:00.000Z";
    yield* TestClock.setTime(Date.parse(startIso));

    const threadId = ThreadId.make("thread:held-queue");
    const projectId = ProjectId.make("project-held-queue");
    const taskId = ScheduledTaskId.make("scheduled-task:held-queue");
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    } as const;

    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const endFirstTurn = yield* Deferred.make<void>();
    const adapter = makeCapturingCodexAdapter(capturedTurns, {
      response: "ok",
      modelSelection,
      holdTurn: Deferred.await(endFirstTurn),
    });
    const serviceLayer = makeScheduledTaskServiceLayer({
      sql: yield* SqlClient.SqlClient,
      adapters: [
        {
          ...adapter,
          // The first turn fails; every later one completes.
          openSession: (input) =>
            adapter.openSession(input).pipe(
              Effect.map((session) => ({
                ...session,
                events: session.events.pipe(
                  Stream.map((event): ProviderAdapter.ProviderAdapterEvent =>
                    event.type === "turn.terminal" && event.runOrdinal === 1
                      ? {
                          type: "turn.terminal",
                          driver: ProviderDriverKind.make("codex"),
                          providerThreadId: event.providerThreadId,
                          providerTurnId: event.providerTurnId,
                          runOrdinal: event.runOrdinal,
                          failureItemOrdinal: 199,
                          status: "failed",
                          failure: {
                            class: "provider_error",
                            message: "The provider failed.",
                            code: null,
                            retryable: null,
                          },
                          threadDisposition: "reusable",
                        }
                      : event,
                  ),
                ),
              })),
            ),
        },
      ],
      // Capture the poll pass so the test drives each due interval directly.
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
      decorateLaunch: (real) => ({ ...real, isNonGitProject: () => Effect.succeed(false) }),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;

      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("seed:held:thread"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: makeThread(threadId, now, { projectId }),
          },
        ],
      });
      const send = (id: string, text: string, mode: "auto" | "queue") =>
        threadManagement.sendToThread({
          commandId: CommandId.make(`command:${id}`),
          projectId,
          threadId,
          messageId: MessageId.make(`message:${id}`),
          text,
          attachments: [],
          modelSelection,
          createdBy: "user",
          creationSource: "web",
          mode,
        });
      yield* send("first", "Working on it", "auto");
      yield* effectWorker.drain();

      yield* service.upsert(
        yield* decodeUpsertInput({
          id: taskId,
          title: "Check progress",
          prompt: "Check progress",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      const readTask = service
        .list()
        .pipe(Effect.map(({ tasks }) => tasks.find((task) => task.id === taskId)));
      const comeDue = Effect.gen(function* () {
        const before = yield* readTask;
        yield* TestClock.adjust("61 seconds");
        yield* Effect.flatten(Ref.get(runDueWork));
        yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((task) => task.id === taskId)),
          Stream.filter(
            (task) => task?.lastRunStatus !== "running" && task?.nextRunAt !== before?.nextRunAt,
          ),
          Stream.runHead,
        );
        yield* effectWorker.drain();
      });
      const queued = threadManagement.getThreadRecords(threadId, ["runs", "messages"]).pipe(
        Effect.map(({ runs, messages }) =>
          runs.flatMap((run) => {
            const text = messages.find((message) => message.id === run.userMessageId)?.text;
            return run.status === "queued" ? [{ text, held: run.queueHeld === true }] : [];
          }),
        ),
      );

      // The task's copy and a person's message wait behind a turn that then fails.
      yield* comeDue;
      yield* send("second", "Then clean up", "queue");
      yield* Deferred.succeed(endFirstTurn, undefined);
      yield* threadManagement
        .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) => event.type === "run.updated" && event.payload.queueHeld === true,
          ),
          Stream.take(2),
          Stream.runDrain,
        );
      const fromPerson = { text: "Then clean up", held: true };
      expect(yield* queued).toEqual([{ text: "Check progress", held: true }, fromPerson]);

      yield* comeDue;
      // Nobody asked for the person's message to go out.
      expect(yield* queued).toEqual([fromPerson]);
      expect((yield* Ref.get(capturedTurns)).map((turn) => turn.text)).toEqual([
        expect.stringContaining("Working on it"),
        expect.stringContaining("Check progress"),
      ]);
      expect((yield* readTask)?.lastRunError ?? null).toBeNull();
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
