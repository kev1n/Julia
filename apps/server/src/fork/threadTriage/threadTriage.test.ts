import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TriageTool from "./triageTool.ts";
import { needsTriageNudge, nudge, TRIAGE_NUDGE_TEXT } from "./triageNudge.ts";

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("triage-project");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerThreads = ThreadManagement.layer.pipe(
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
        { name: "thread-triage" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);
const layerTest = TriageTool.layer(McpHttpServer.toolkitRegistration).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(NodeCrypto.layer),
  Layer.provideMerge(layerThreads),
);

const createThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: "Triage",
      modelSelection: { instanceId, model: "test-model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  });
const readThread = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.pipe(
    Effect.flatMap((orchestrator) => orchestrator.getThreadProjection(threadId)),
  );
const triage = { urgency: "high", importance: "low", stage: "waiting_on_user" } as const;

describe("needsTriageNudge", () => {
  const threadId = ThreadId.make("nudge-thread");
  const topLevel = {
    id: threadId,
    projectId,
    createdBy: "user",
    creationSource: "web",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
  } as unknown as OrchestrationV2AppThread;
  const parentThreadId = ThreadId.make("parent");
  const at = DateTime.makeUnsafe("2026-12-18T00:00:00.000Z");
  const none = { first: undefined, completed: undefined };

  it("asks a user's own top-level thread with no catalog", () => {
    assert.isTrue(needsTriageNudge(topLevel, none));
    assert.isTrue(needsTriageNudge({ ...topLevel, creationSource: "mobile" }, none));
  });

  it("never asks a child, delegated, routine, scheduled or MCP-created thread", () => {
    for (const thread of [
      {
        ...topLevel,
        lineage: { ...topLevel.lineage, parentThreadId, relationshipToParent: "subagent" },
      },
      {
        ...topLevel,
        lineage: { ...topLevel.lineage, parentThreadId, relationshipToParent: "fork" },
      },
      { ...topLevel, createdBy: "agent" },
      { ...topLevel, createdBy: "system" },
      { ...topLevel, creationSource: "mcp" },
      { ...topLevel, creationSource: "server" },
      { ...topLevel, delegatedFrom: { environmentId: "env", threadId: parentThreadId, title: "" } },
    ] as unknown as ReadonlyArray<OrchestrationV2AppThread>) {
      assert.isFalse(needsTriageNudge(thread, none));
    }
    const scheduled = { scheduledTaskId: ScheduledTaskId.make("task") };
    assert.isFalse(needsTriageNudge(topLevel, { first: scheduled, completed: {} }));
    assert.isFalse(needsTriageNudge(topLevel, { first: {}, completed: scheduled }));
  });

  it("never asks a cataloged, already asked, archived, settled or snoozed thread", () => {
    for (const thread of [
      { ...topLevel, triage },
      { ...topLevel, triageNudgedAt: at },
      { ...topLevel, archivedAt: at },
      { ...topLevel, settledOverride: "settled" },
      { ...topLevel, snoozedUntil: at },
    ] as unknown as ReadonlyArray<OrchestrationV2AppThread>) {
      assert.isFalse(needsTriageNudge(thread, none));
    }
  });
});

it.layer(layerTest)("thread triage", (it) => {
  it.effect("stores the catalog on the thread and its shell without moving updatedAt", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("triage-store");
      yield* createThread(threadId);
      const before = (yield* readThread(threadId)).thread;
      const shellBefore = yield* orchestrator.getThreadShell(threadId);
      yield* TestClock.adjust("1 minute");

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("triage-set"),
        threadId,
        triage,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("triage-nudged"),
        threadId,
        triageNudgedAt: "2026-12-18T12:00:00.000Z",
      });

      const after = (yield* readThread(threadId)).thread;
      assert.deepEqual(after.triage, triage);
      assert.isNotNull(after.triageNudgedAt ?? null);
      assert.deepEqual(after.updatedAt, before.updatedAt);
      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(shell?.triage, triage);
      assert.deepEqual(shell?.updatedAt, shellBefore?.updatedAt);
    }),
  );

  it.effect("asks an uncataloged thread once, after recording that it asked", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("triage-nudge");
      yield* createThread(threadId);
      const event = {
        type: "run.updated",
        payload: { threadId, userMessageId: MessageId.make("first"), status: "completed" },
      } as unknown as Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>;

      yield* nudge(event);
      yield* nudge(event);

      const projection = yield* readThread(threadId);
      assert.isNotNull(projection.thread.triageNudgedAt ?? null);
      assert.deepEqual(
        projection.messages.map((message) => message.text),
        [TRIAGE_NUDGE_TEXT],
      );
    }),
  );

  it.effect("never asks a thread a scheduled task started, even after the user replies", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("triage-scheduled");
      yield* createThread(threadId);
      const send = (id: string, extra: object) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send:${id}`),
          threadId,
          messageId: MessageId.make(id),
          text: id,
          attachments: [],
          modelSelection: { instanceId, model: "test-model" },
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
          ...extra,
        });
      yield* send("scheduled-prompt", { scheduledTaskId: ScheduledTaskId.make("task") });
      yield* TestClock.adjust("1 minute");
      yield* send("manual-reply", {});
      const event = {
        type: "run.updated",
        payload: { threadId, userMessageId: MessageId.make("manual-reply"), status: "completed" },
      } as unknown as Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>;

      yield* nudge(event);

      const projection = yield* readThread(threadId);
      assert.isNull(projection.thread.triageNudgedAt ?? null);
      assert.notInclude(
        projection.messages.map((message) => message.text),
        TRIAGE_NUDGE_TEXT,
      );
    }),
  );

  it.effect("t3_thread_triage records the catalog on the thread", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("triage-tool");
      yield* createThread(threadId);
      // What an earlier run asked goes with the catalog it replaces.
      yield* (yield* Orchestrator.OrchestratorV2).dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("triage-tool-asked"),
        threadId,
        triage: { ...triage, needs: [{ kind: "money", text: "Approve it?" }] },
      });
      const server = yield* McpServer.McpServer;
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("triage-environment"),
        requestNamespace: "client:triage-session",
        // An outside client: a thread caller needs a live run, which no provider runs here.
        thread: undefined,
        client: { sessionId: "triage-session", label: "Claude Code", access: "full-access" },
        issuedAt: 0,
        capabilities: new Set(["orchestration"]),
      };
      const call = (args: Record<string, unknown>) =>
        server.callTool({ name: "t3_thread_triage", arguments: args }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(
            McpSchema.McpServerClient,
            McpSchema.McpServerClient.of({
              clientId: 1,
              protocolVersion: "2025-06-18",
              clientCapabilities: {},
              clientInfo: { name: "triage", version: "1" },
              initializePayload: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "triage", version: "1" },
              },
              getClient: Effect.die("unused"),
            }),
          ),
        );

      const result = yield* call({
        threadId,
        urgency: "high",
        importance: "medium",
        stage: "doing",
      });
      assert.notStrictEqual(result.isError, true, JSON.stringify(result.content));
      assert.deepEqual((yield* readThread(threadId)).thread.triage, {
        urgency: "high",
        importance: "medium",
        stage: "doing",
      });
      // `waiting` (check back once time passes) is a stage of its own.
      const later = yield* call({ threadId, urgency: "low", importance: "low", stage: "waiting" });
      assert.notStrictEqual(later.isError, true, JSON.stringify(later.content));
      assert.strictEqual((yield* readThread(threadId)).thread.triage?.stage, "waiting");

      const invalid = yield* call({
        threadId,
        urgency: "urgent",
        importance: "low",
        stage: "done",
      }).pipe(Effect.result);
      assert.strictEqual(invalid._tag, "Failure");
      assert.strictEqual((yield* readThread(threadId)).thread.triage?.stage, "waiting");
    }),
  );
});
