import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { askToSplit, splitRequest } from "./threadLength.ts";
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

  /** The user's prompts, one run each, a second apart; `extra` makes them something else. */
  const prompts = (
    threadId: ThreadId,
    ids: ReadonlyArray<number>,
    extra: Partial<OrchestrationV2ConversationMessage> = {},
  ) =>
    Effect.gen(function* () {
      const events = ids.map((id): OrchestrationV2DomainEvent => {
        const at = DateTime.makeUnsafe(id * 1_000);
        const messageId = MessageId.make(`${threadId}:prompt:${id}`);
        return {
          id: EventId.make(messageId),
          type: "message.updated",
          threadId,
          occurredAt: at,
          payload: {
            id: messageId,
            threadId,
            runId: RunId.make(`${threadId}:run:${id}`),
            nodeId: null,
            role: "user",
            text: `prompt ${id}`,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at,
            updatedAt: at,
            ...extra,
          },
        };
      });
      yield* (yield* EventSink.EventSinkV2).write({ events });
    });
  const upTo = (last: number, first = 1) =>
    Array.from({ length: last - first + 1 }, (_, index) => first + index);
  /** The run that answered prompt `id` completes; returns every request to split so far. */
  const splitsAfter = (threadId: ThreadId, id: number) =>
    Effect.gen(function* () {
      yield* askToSplit({
        type: "run.updated",
        payload: { id: RunId.make(`${threadId}:run:${id}`), threadId, status: "completed" },
      } as Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>);
      const { messages } = yield* readThread(threadId);
      return messages.flatMap((message) =>
        message.id.startsWith("fork:thread-length:") ? [message.text] : [],
      );
    });

  it.effect("asks once to split a thread, after the run that reaches the user's 25th prompt", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("triage-length");
      yield* createThread(threadId);
      yield* prompts(threadId, upTo(24));
      // What the user did not type has no number.
      yield* prompts(threadId, [1.1], {
        creationSource: "mobile",
        text: " /compact keep the plan",
      });
      yield* prompts(threadId, [1.2], { scheduledTaskId: ScheduledTaskId.make("task") });
      yield* prompts(threadId, [1.3], { createdBy: "agent" });
      yield* prompts(threadId, [1.4], { creationSource: "server" });
      // Resume sends an empty message in the user's name.
      yield* prompts(threadId, [1.5], {
        text: "",
        notification: { source: { kind: "system" }, outcome: "updated", summary: "Resumed thread" },
      });
      assert.deepEqual(yield* splitsAfter(threadId, 24), []);

      // The 26th waits already when the runs before it end.
      yield* prompts(threadId, [25, 26], { creationSource: "mobile" });
      assert.deepEqual(yield* splitsAfter(threadId, 24), []);
      for (const id of [25, 25, 26]) {
        assert.deepEqual(yield* splitsAfter(threadId, id), [splitRequest(25)]);
      }

      const steered = ThreadId.make("triage-length-steered");
      yield* createThread(steered);
      yield* prompts(steered, upTo(24));
      yield* prompts(steered, [25, 26], { runId: RunId.make(`${steered}:run:24`) });
      assert.deepEqual(yield* splitsAfter(steered, 24), [splitRequest(25)]);
    }),
  );

  it.effect("asks to split a thread that is long already at its next 25th prompt", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("triage-length-long");
      yield* createThread(threadId);
      yield* prompts(threadId, upTo(80));
      assert.deepEqual(yield* splitsAfter(threadId, 80), []);
      yield* prompts(threadId, upTo(100, 81));
      assert.deepEqual(yield* splitsAfter(threadId, 100), [splitRequest(100)]);
    }),
  );

  it.effect("never asks to split a thread a scheduled task started or one the user parked", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const scheduled = ThreadId.make("triage-length-scheduled");
      yield* createThread(scheduled);
      yield* prompts(scheduled, [0], { scheduledTaskId: ScheduledTaskId.make("task") });
      yield* prompts(scheduled, upTo(25));
      assert.deepEqual(yield* splitsAfter(scheduled, 25), []);

      const settled = ThreadId.make("triage-length-settled");
      yield* createThread(settled);
      yield* prompts(settled, upTo(25));
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle-long-thread"),
        threadId: settled,
      });
      assert.deepEqual(yield* splitsAfter(settled, 25), []);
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
