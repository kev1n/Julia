import * as EffectOutbox from "./EffectOutbox.ts";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@t3tools/provider-core/server/failure";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderTurnStartServiceTestkit from "../../testkit/ProviderTurnStartFixtures.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-delegated-completion-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");
const childSessionCapabilities = {
  ...CodexProviderCapabilities,
  sessions: {
    ...CodexProviderCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};
// Like a Claude process running a native subagent it resumed: no roster lists that work.
const sessionsRunningNativeSubagents = new Set<ProviderSessionId>();
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: (input) =>
    Effect.map(
      DateTime.now,
      (now) =>
        ({
          instanceId: modelSelection.instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            status: "ready",
            cwd: "/repo",
            model: modelSelection.model,
            capabilities: childSessionCapabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          backgroundTasksEndWithProcess: true,
          hasPendingBackgroundWork: Effect.sync(() =>
            sessionsRunningNativeSubagents.has(input.providerSessionId),
          ),
        }) as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
    ),
} as ProviderAdapter.ProviderAdapter["Service"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.merge(
  ModelManifest.layerTest,
  Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  }),
);

const layerTest = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ThreadCommandExecutor.layer,
  EffectOutbox.layer,
).pipe(
  Layer.provideMerge(Layer.merge(RuntimeLayer.layerProjectService, WorktreeSetupTracker.layer)),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(ProviderTurnStartServiceTestkit.layer),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      readRepositoryIdentity: () => Effect.succeed(null),
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      refreshRepositoryIdentity: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
);

const seedParentWithTerminalTask = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly taskId: NodeId;
  readonly deliveryState: "pending" | "delivered" | "claimed" | "acknowledged" | "disposed";
  readonly completionWake?: "always" | "settled_only";
  readonly deliveryTaskIds?: ReadonlyArray<NodeId>;
  readonly parentRunStatus?: "running" | "completed" | "rolled_back";
  readonly siblingTasks?: ReadonlyArray<{
    readonly id: NodeId;
    readonly deliveryState: "delivered" | "claimed";
  }>;
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const providerThreadId = ProviderThreadId.make(
      `provider-thread:${String(input.threadId).replace("thread:", "")}`,
    );

    yield* projects.create({
      commandId: CommandId.make(`command:seed-project:${input.threadId}`),
      projectId: input.projectId,
      title: "Delegated completion delivery",
      workspaceRoot: `/workspace/${input.projectId}`,
    });

    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:seed-create:${input.threadId}`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: "Delegated completion delivery",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });

    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-projection:${input.threadId}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${input.threadId}`),
          type: "provider-thread.updated",
          threadId: input.threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: input.threadId,
            ownerNodeId: input.rootNodeId,
            nativeThreadRef: {
              driver,
              nativeId: `native:${input.threadId}`,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: input.now,
            updatedAt: input.now,
          },
        },
        {
          id: EventId.make(`event:seed-run:${input.threadId}`),
          type: "run.updated",
          threadId: input.threadId,
          runId: input.runId,
          nodeId: input.rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: 1,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${input.threadId}`),
            rootNodeId: input.rootNodeId,
            activeAttemptId: null,
            status: input.parentRunStatus ?? "running",
            requestedAt: input.now,
            startedAt: input.now,
            completedAt: (input.parentRunStatus ?? "running") === "running" ? null : input.now,
            checkpointId: null,
            contextHandoffId: null,
            delegatedCompletion: {
              disposition: "open",
              nextGeneration: 2,
              delivery:
                input.deliveryTaskIds === undefined
                  ? null
                  : {
                      generation: 1,
                      messageId: MessageId.make(`message:delegated-delivery:${input.threadId}`),
                      taskIds: input.deliveryTaskIds,
                    },
            },
          },
        },
        ...[
          { id: input.taskId, deliveryState: input.deliveryState },
          ...(input.siblingTasks ?? []),
        ].map((task) => ({
          id: EventId.make(`event:seed-task:${input.threadId}:${task.id}`),
          type: "subagent.updated" as const,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: task.id,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: task.id,
            threadId: input.threadId,
            runId: input.runId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned" as const,
            createdBy: "agent" as const,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Inspect the delivered ownership edge.",
            title: null,
            model: null,
            completionWake: input.completionWake ?? "settled_only",
            completionDelivery: {
              state: task.deliveryState,
              observedByRunId: task.deliveryState === "acknowledged" ? input.runId : null,
            },
            status: "completed" as const,
            result: "child finished",
            startedAt: input.now,
            completedAt: input.now,
            updatedAt: input.now,
          },
        })),
      ],
    });
  });

const reconcileCommandId = (name: string) => CommandId.make(`command:runtime-reconcile:${name}`);

const runEvent = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly now: DateTime.Utc;
  readonly providerThreadId?: ProviderThreadId;
  readonly userMessageId?: MessageId;
  readonly delegatedCompletion?: OrchestrationV2Run["delegatedCompletion"];
}) => ({
  id: EventId.make(`event:${input.runId}:${input.status}`),
  type: "run.updated" as const,
  threadId: input.threadId,
  runId: input.runId,
  providerInstanceId: modelSelection.instanceId,
  occurredAt: input.now,
  payload: {
    id: input.runId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: input.providerThreadId ?? null,
    userMessageId: input.userMessageId ?? MessageId.make(`message:${input.runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status,
    requestedAt: input.now,
    startedAt: input.now,
    completedAt: input.status === "running" ? null : input.now,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
  },
});

const seedRestartCancelledChild = (input: {
  readonly parentThreadId: ThreadId;
  readonly projectId: ProjectId;
  readonly parentRunId: RunId;
  readonly rootNodeId: NodeId;
  readonly name: string;
  readonly completionWake: "always" | "settled_only";
  readonly continuationPending: boolean;
  readonly runStatus?: "cancelled" | "completed" | "failed" | "interrupted";
  readonly lostWork?: OrchestrationV2Run["restartCancelledBackgroundWork"];
  readonly capacityRecovery?: boolean;
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const taskId = NodeId.make(`node:${input.name}`);
    const childThreadId = ThreadId.make(`thread:${input.name}`);
    const childRunId = RunId.make(`run:${input.name}:1`);
    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-child:${input.name}`),
      events: [
        {
          id: EventId.make(`event:${input.name}:thread`),
          type: "thread.created",
          threadId: childThreadId,
          occurredAt: input.now,
          payload: {
            createdBy: "agent",
            creationSource: "server",
            id: childThreadId,
            projectId: input.projectId,
            title: input.name,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: input.parentThreadId,
              relationshipToParent: "subagent",
              rootThreadId: input.parentThreadId,
            },
            forkedFrom: { type: "node", nodeId: taskId },
            createdAt: input.now,
            updatedAt: input.now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        {
          id: EventId.make(`event:${input.name}:task`),
          type: "subagent.updated",
          threadId: input.parentThreadId,
          runId: input.parentRunId,
          nodeId: taskId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: taskId,
            threadId: input.parentThreadId,
            runId: input.parentRunId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId,
            nativeTaskRef: null,
            prompt: `Run ${input.name}.`,
            title: null,
            model: null,
            completionWake: input.completionWake,
            status: "running",
            result: null,
            startedAt: input.now,
            completedAt: null,
            updatedAt: input.now,
          },
        },
      ],
    });
    const childRun = runEvent({
      threadId: childThreadId,
      runId: childRunId,
      ordinal: 1,
      status: input.runStatus ?? "cancelled",
      now: input.now,
    });
    yield* eventSink.writeWithEffects({
      commandId: reconcileCommandId(input.name),
      events: [
        input.lostWork === undefined
          ? childRun
          : {
              ...childRun,
              payload: { ...childRun.payload, restartCancelledBackgroundWork: input.lostWork },
            },
      ],
      effects: input.continuationPending
        ? [
            {
              id: `effect:${input.capacityRecovery ? "capacity" : "restart"}-continuation:${childRunId}`,
              commandId: reconcileCommandId(input.name),
              threadId: childThreadId,
              request: {
                type: input.capacityRecovery
                  ? "provider-capacity.continue"
                  : "provider-runtime.continue",
                sourceRunId: childRunId,
              },
            },
          ]
        : [],
    });
    return { taskId, childThreadId, childRunId };
  });

it.layer(
  layerTest.pipe(
    Layer.provideMerge(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  ),
)("delegated capacity recovery publication and Stop", (it) => {
  const seed = (name: string) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const parentThreadId = ThreadId.make(`${name}:parent`);
      const parentRunId = RunId.make(`${name}:parent-run`);
      const projectId = ProjectId.make(`${name}:project`);
      const rootNodeId = NodeId.make(`${name}:parent-root`);
      yield* seedParentWithTerminalTask({
        threadId: parentThreadId,
        projectId,
        runId: parentRunId,
        rootNodeId,
        taskId: NodeId.make(`${name}:settled`),
        deliveryState: "delivered",
        now,
      });
      const child = yield* seedRestartCancelledChild({
        parentThreadId,
        parentRunId,
        projectId,
        rootNodeId,
        name,
        now,
        completionWake: "always",
        continuationPending: true,
        capacityRecovery: true,
        runStatus: "failed",
      });
      const sink = yield* EventSink.EventSinkV2;
      const run = runEvent({
        threadId: child.childThreadId,
        runId: child.childRunId,
        ordinal: 1,
        status: "failed",
        now,
      });
      const providerThreadId = ProviderThreadId.make(`${name}:provider-thread`);
      const childRootId = NodeId.make(`${name}:child-root`);
      yield* sink.write({
        commandId: reconcileCommandId(`${name}:failure`),
        events: [
          {
            ...run,
            id: EventId.make(`${name}:failed-run`),
            payload: { ...run.payload, rootNodeId: childRootId, providerThreadId },
          },
          {
            id: EventId.make(`${name}:error`),
            type: "turn-item.updated",
            threadId: child.childThreadId,
            occurredAt: now,
            payload: makeProviderFailureTurnItem({
              driver,
              threadId: child.childThreadId,
              runId: child.childRunId,
              nodeId: childRootId,
              providerThreadId,
              providerTurnId: ProviderTurnId.make(`${name}:turn`),
              itemOrdinal: 1,
              occurredAt: now,
              failure: makeProviderFailure({
                class: "usage_limit",
                message: "Session exhausted",
                code: "blocking_limit",
              }),
            }),
          },
        ],
      });
      return { ...child, parentThreadId, now };
    });

  it.effect(
    "holds the failure across reconciliation and publishes exactly one result when recovery declines",
    () =>
      Effect.gen(function* () {
        const child = yield* seed("capacity-publication");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.recoverDelegatedTasks;
        assert.isTrue(yield* orchestrator.delegatedTaskResultPending(child.childThreadId));
        const pending = yield* orchestrator.getThreadProjection(child.parentThreadId);
        assert.isNull(pending.subagents.find((task) => task.id === child.taskId)?.result);
        // The recovery effect has declined; its own running reservation is excluded.
        yield* orchestrator.recoverDelegatedTask(child.childThreadId, {
          sourceRunId: child.childRunId,
        });
        yield* orchestrator.recoverDelegatedTask(child.childThreadId, {
          sourceRunId: child.childRunId,
        });
        const settled = yield* orchestrator.getThreadProjection(child.parentThreadId);
        assert.equal(settled.subagents.find((task) => task.id === child.taskId)?.status, "failed");
        assert.equal(
          settled.contextTransfers.filter(
            (transfer) =>
              transfer.type === "subagent_result" &&
              transfer.sourceThreadId === child.childThreadId,
          ).length,
          1,
        );
      }),
  );

  it.effect(
    "automatic settling waits for the pending retry, which would skip a settled child",
    () =>
      Effect.gen(function* () {
        const child = yield* seed("capacity-auto-settle");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const childThread = orchestrator
          .getThreadProjection(child.childThreadId)
          .pipe(Effect.map(({ thread }) => thread));
        const refused = yield* orchestrator
          .dispatch({
            type: "thread.auto-settle",
            commandId: CommandId.make("capacity-auto-settle"),
            threadId: child.childThreadId,
            snapshotAt: (yield* childThread).updatedAt,
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "OrchestratorDispatchError");
        assert.isNull((yield* childThread).settledOverride);
      }),
  );

  it.effect("Stop cancels the pending retry and a stale continuation cannot start work", () =>
    Effect.gen(function* () {
      const child = yield* seed("capacity-stop");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("capacity-stop"),
        threadId: child.childThreadId,
        reason: "Cancelled by parent",
      });
      assert.isFalse(yield* orchestrator.delegatedTaskResultPending(child.childThreadId));
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("capacity-stale-retry"),
        threadId: child.childThreadId,
        messageId: MessageId.make("capacity-stale-retry"),
        text: "Continue",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        capacityContinuationOfRunId: child.childRunId,
      });
      const stopped = yield* orchestrator.getThreadProjection(child.childThreadId);
      assert.equal(stopped.runs.length, 1);
      assert.isTrue(
        stopped.turnItems.some(
          (item) => item.type === "run_interrupt_request" && item.runId === child.childRunId,
        ),
      );
    }),
  );

  it.effect(
    "an admitted continuation persists its source link without changing the child or task ID",
    () =>
      Effect.gen(function* () {
        const child = yield* seed("capacity-linked-run");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("capacity-linked-retry"),
          threadId: child.childThreadId,
          messageId: MessageId.make("capacity-linked-retry"),
          text: "Continue",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          capacityContinuationOfRunId: child.childRunId,
        });
        const resumed = yield* orchestrator.getThreadProjection(child.childThreadId);
        assert.equal(resumed.runs.length, 2);
        assert.equal(resumed.runs[1]?.capacityContinuationOfRunId, child.childRunId);
        assert.equal(resumed.runs[1]?.providerInstanceId, modelSelection.instanceId);
        assert.equal(resumed.thread.lineage.parentThreadId, child.parentThreadId);
        yield* orchestrator.recoverDelegatedTasks;
        const parent = yield* orchestrator.getThreadProjection(child.parentThreadId);
        assert.isNull(parent.subagents.find((task) => task.id === child.taskId)?.result);
        const sink = yield* EventSink.EventSinkV2;
        const continued = resumed.runs[1]!;
        yield* sink.write({
          commandId: reconcileCommandId("capacity-linked-completion"),
          events: [
            {
              id: EventId.make("capacity-linked-completion"),
              type: "run.updated",
              threadId: child.childThreadId,
              occurredAt: child.now,
              payload: {
                ...continued,
                status: "completed",
                startedAt: child.now,
                completedAt: child.now,
              },
            },
          ],
        });
        yield* orchestrator.recoverDelegatedTasks;
        yield* orchestrator.recoverDelegatedTasks;
        const completed = yield* orchestrator.getThreadProjection(child.parentThreadId);
        assert.equal(
          completed.subagents.find((task) => task.id === child.taskId)?.status,
          "completed",
        );
        const results = completed.contextTransfers.filter(
          (transfer) =>
            transfer.type === "subagent_result" && transfer.sourceThreadId === child.childThreadId,
        );
        assert.equal(results.length, 1);
        assert.equal(results[0]?.sourcePoint.runId, continued.id);
        const history = yield* orchestrator.getThreadProjection(child.childThreadId);
        assert.equal(history.runs.find((run) => run.id === child.childRunId)?.status, "failed");
      }),
  );
});
