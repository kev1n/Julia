import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ThreadTriage,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { applyAutoTriage, autoTriage, runEdge } from "./triageAutoStage.ts";

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("auto-stage-project");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagement.layer.pipe(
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
        { name: "thread-triage-auto-stage" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

const catalog = (stage: ThreadTriage["stage"]): ThreadTriage => ({
  urgency: "high",
  importance: "low",
  stage,
});
const shellWith = (patch: Partial<OrchestrationV2ThreadShell>) =>
  ({
    triage: catalog("doing"),
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    activityRunStatus: null,
    pendingBackgroundTasks: [],
    ...patch,
  }) as unknown as OrchestrationV2ThreadShell;

describe("runEdge", () => {
  it("starts a run on its first live update only, and ends it on a terminal one", () => {
    const started = new Set<RunId>();
    const id = RunId.make("run");
    assert.strictEqual(runEdge({ id, status: "queued" }, started), null);
    assert.strictEqual(runEdge({ id, status: "starting" }, started), "start");
    assert.strictEqual(runEdge({ id, status: "running" }, started), null);
    assert.strictEqual(runEdge({ id, status: "waiting" }, started), null);
    for (const status of ["completed", "failed", "interrupted", "cancelled"] as const) {
      assert.strictEqual(runEdge({ id, status }, started), "end");
    }
    assert.strictEqual(runEdge({ id, status: "rolled_back" }, started), null);
  });
});

describe("autoTriage", () => {
  it("moves waiting_on_user, done and waiting to doing when a run starts", () => {
    for (const stage of ["waiting_on_user", "done", "waiting"] as const) {
      assert.deepEqual(
        autoTriage(shellWith({ triage: catalog(stage) }), "start"),
        catalog("doing"),
      );
    }
    for (const stage of ["doing", "shipping"] as const) {
      assert.isNull(autoTriage(shellWith({ triage: catalog(stage) }), "start"));
    }
  });

  it("moves doing to waiting_on_user when a run ends with nothing left running", () => {
    assert.deepEqual(autoTriage(shellWith({}), "end"), catalog("waiting_on_user"));
  });

  it("keeps doing when the run left work running", () => {
    const awaitedCommand = { taskId: "shell", kind: "command", awaited: true } as const;
    for (const pendingBackgroundTasks of [
      [{ taskId: "child", kind: "subagent" } as const],
      [awaitedCommand],
    ]) {
      assert.isNull(autoTriage(shellWith({ pendingBackgroundTasks }), "end"));
    }
    // A dev server the agent never waits on does not hold the thread.
    const devServer = [{ taskId: "dev", kind: "command" } as const];
    assert.deepEqual(
      autoTriage(shellWith({ pendingBackgroundTasks: devServer }), "end"),
      catalog("waiting_on_user"),
    );
  });

  it("keeps doing when the next run is already live", () => {
    assert.isNull(autoTriage(shellWith({ activityRunStatus: "starting" }), "end"));
  });

  it("leaves done, waiting and shipping the agent set during the run", () => {
    for (const stage of ["done", "waiting", "shipping", "waiting_on_user"] as const) {
      assert.isNull(autoTriage(shellWith({ triage: catalog(stage) }), "end"));
    }
  });

  it("never touches an uncataloged, archived, settled or snoozed thread", () => {
    const at = DateTime.makeUnsafe("2026-12-18T00:00:00.000Z");
    for (const patch of [
      { triage: null },
      { triage: undefined },
      { archivedAt: at },
      { settledOverride: "settled" as const },
      { snoozedUntil: at },
    ]) {
      for (const edge of ["start", "end"] as const) {
        assert.isNull(autoTriage(shellWith({ triage: catalog("done"), ...patch }), edge));
        assert.isNull(autoTriage(shellWith(patch), edge));
      }
    }
  });
});

it.layer(layerTest)("automatic triage stage", (it) => {
  const createThread = (threadId: ThreadId, triage: ThreadTriage | null) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`create:${threadId}`),
        threadId,
        projectId,
        title: "Auto stage",
        modelSelection: { instanceId, model: "test-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      if (triage === null) return;
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`catalog:${threadId}`),
        threadId,
        triage,
      });
    });
  const readShell = (threadId: ThreadId) =>
    Orchestrator.OrchestratorV2.pipe(
      Effect.flatMap((orchestrator) => orchestrator.getThreadShell(threadId)),
    );
  const agentCatalogs = (threadId: ThreadId, stage: ThreadTriage["stage"], id: string) =>
    Orchestrator.OrchestratorV2.pipe(
      Effect.flatMap((orchestrator) =>
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`agent:${threadId}:${id}`),
          threadId,
          triage: catalog(stage),
        }),
      ),
    );
  const runOf = (threadId: ThreadId, id: string) => ({
    id: RunId.make(id),
    threadId,
    userMessageId: MessageId.make(`message:${id}`),
  });

  it.effect(
    "moves a done thread to doing and back to waiting_on_user without moving updatedAt",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("auto-stage-cycle");
        yield* createThread(threadId, catalog("done"));
        const before = yield* readShell(threadId);
        yield* TestClock.adjust("1 minute");

        yield* applyAutoTriage(runOf(threadId, "run-1"), "start");
        assert.deepEqual((yield* readShell(threadId))?.triage, catalog("doing"));
        yield* applyAutoTriage(runOf(threadId, "run-1"), "end");

        const after = yield* readShell(threadId);
        assert.deepEqual(after?.triage, catalog("waiting_on_user"));
        assert.deepEqual(after?.updatedAt, before?.updatedAt);
      }),
  );

  it.effect("ends in doing when the next run starts right after one ends", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("auto-stage-back-to-back");
      yield* createThread(threadId, catalog("doing"));

      yield* applyAutoTriage(runOf(threadId, "run-a"), "end");
      yield* applyAutoTriage(runOf(threadId, "run-b"), "start");

      assert.deepEqual((yield* readShell(threadId))?.triage, catalog("doing"));
    }),
  );

  it.effect("answers a replayed event with its first result", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("auto-stage-replay");
      yield* createThread(threadId, catalog("waiting_on_user"));
      const run = runOf(threadId, "run-1");

      yield* applyAutoTriage(run, "start");
      yield* agentCatalogs(threadId, "done", "1");
      yield* applyAutoTriage(run, "start");
      assert.deepEqual((yield* readShell(threadId))?.triage, catalog("done"));

      yield* agentCatalogs(threadId, "doing", "2");
      yield* applyAutoTriage(run, "end");
      yield* agentCatalogs(threadId, "doing", "3");
      yield* applyAutoTriage(run, "end");
      assert.deepEqual((yield* readShell(threadId))?.triage, catalog("doing"));
    }),
  );

  it.effect("leaves a done thread done when T3 compacts it while idle", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("auto-stage-idle-compaction");
      yield* createThread(threadId, catalog("done"));
      const run = runOf(threadId, "compact");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:compact"),
        threadId,
        messageId: run.userMessageId,
        text: "/compact",
        attachments: [],
        modelSelection: { instanceId, model: "test-model" },
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        idleCompaction: "beforeCacheExpires",
      });

      yield* applyAutoTriage(run, "start");

      assert.deepEqual((yield* readShell(threadId))?.triage, catalog("done"));
    }),
  );

  it.effect("leaves an uncataloged thread uncataloged", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("auto-stage-uncataloged");
      yield* createThread(threadId, null);

      yield* applyAutoTriage(runOf(threadId, "run-1"), "start");
      yield* applyAutoTriage(runOf(threadId, "run-1"), "end");

      assert.isUndefined((yield* readShell(threadId))?.triage ?? undefined);
    }),
  );
});
