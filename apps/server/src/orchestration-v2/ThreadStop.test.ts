import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as EventStore from "./EventStore.ts";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(layerDatabase),
      ),
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

const delegate = (parentThreadId: ThreadId, task: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${task}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    return projection.subagents.find((candidate) => candidate.prompt === task)!.childThreadId!;
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

// Fork: an agent's message (t3_thread_send) resumes a Stop's held queue too, and a
// message sent to an idle thread with a held queue joins its back, so the queue drains
// earliest first instead of the new message starting ahead.
it.effect(
  "a message sent after Stop resumes the held queue earliest first; a scheduled task's does not",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:stop-release");
      const agentSend = (text: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`agent-send:${text}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "mcp",
        });
      yield* createWatchingThread(threadId, 6);
      yield* send(threadId, "active", "start_immediately");
      yield* send(threadId, "queued before the stop", "queue_after_active");
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-release"),
        threadId,
      });
      assert.deepEqual((yield* threadState(threadId)).runs, ["interrupted", "queued:held"]);

      // A scheduled task the user created is not the user coming back.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("scheduled-send"),
        threadId,
        messageId: MessageId.make(`message:${threadId}:scheduled`),
        text: "Nightly check",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
        scheduledTaskId: ScheduledTaskId.make("scheduled:nightly"),
      });
      const scheduled = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      assert.deepEqual((yield* threadState(threadId)).runs, [
        "interrupted",
        "queued:held",
        "starting",
      ]);
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:stop-release:scheduled-completed"),
        type: "run.updated",
        threadId,
        runId: scheduled.id,
        occurredAt: now,
        payload: { ...scheduled, status: "completed", completedAt: now },
      });

      // The agent's message joins the back of the released queue, and the held message
      // starts first.
      yield* agentSend("agent nudge");
      const afterNudge = yield* orchestrator.getThreadProjection(threadId);
      const statusOf = (text: string) =>
        afterNudge.runs.find(
          (run) => run.userMessageId === MessageId.make(`message:${threadId}:${text}`),
        )?.status;
      assert.equal(statusOf("queued before the stop"), "starting");
      assert.equal(statusOf("agent nudge"), "queued");
      assert.isFalse(afterNudge.runs.some((run) => run.queueHeld === true));

      // The user's message queues behind them and is not held by the old Stop.
      yield* send(threadId, "back", "start_immediately");
      const back = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      assert.equal(back.userMessageId, MessageId.make(`message:${threadId}:back`));
      assert.equal(back.status, "queued");
      assert.notEqual(back.queueHeld, true);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "Stop that keeps subagents leaves delegated tasks, their wakes, and watches running",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const parentThreadId = ThreadId.make("thread:stop-main-only");
      yield* createWatchingThread(parentThreadId, 1);
      yield* send(parentThreadId, "first", "start_immediately");
      const childThreadId = yield* delegate(parentThreadId, "kept child task");
      yield* send(parentThreadId, "queued", "queue_after_active");
      const run = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;

      const stopCommandId = CommandId.make("stop-main-only");
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: stopCommandId,
        threadId: parentThreadId,
        runId: run.id,
        holdQueue: true,
        keepSubagents: true,
      });

      // The queue still waits for the user; the watch and the child's wake stay.
      assert.deepEqual(yield* threadState(parentThreadId), {
        runs: ["interrupted", "queued:held"],
        watched: [1],
      });
      const parent = yield* orchestrator.getThreadProjection(parentThreadId);
      assert.notEqual(parent.subagents[0]?.completionDelivery?.state, "disposed");
      assert.notEqual(parent.runs[0]?.delegatedCompletion?.disposition, "stopped");
      const effects = yield* sql<{ readonly effect_type: string }>`
      SELECT effect_type FROM orchestration_v2_effect_outbox WHERE command_id = ${stopCommandId}
    `;
      assert.notInclude(
        effects.map((row) => row.effect_type),
        "delegated-tasks.stop",
      );
      assert.notInclude((yield* threadState(childThreadId)).runs, "interrupted");
    }).pipe(Effect.provide(layerTest)),
);
