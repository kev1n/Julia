import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  OrchestrationV2DomainEventJson,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ClaudeProviderCapabilities } from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import {
  HistoryBlobMissing,
  HistoryBlobRejected,
  HistoryBlobUnavailable,
  type HistoryBlobStore,
  asBlobError,
  azureHistoryBlobStore,
  readHistoryStoreConfig,
  sha256Hex,
} from "./blobStore.ts";
import * as HistoryStore from "./historyStore.ts";
import { decodeBundle, encodeBundle, MOVED_EVENT_TYPES, OFFLOAD_GRACE_MS } from "./historyStore.ts";
import * as ThreadHistory from "./ThreadHistory.ts";

const layerStores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const layerTest = Layer.mergeAll(
  EventSink.layer,
  ThreadSearch.layer,
  ProjectStore.layer,
  ProjectionMaintenance.layer,
).pipe(Layer.provideMerge(layerStores));

const at = DateTime.makeUnsafe("2026-10-01T12:00:00Z");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId: providerInstanceId, model: "claude-opus-5-5" };
const projectId = ProjectId.make("project:history");

/**
 * A blob container in memory. `failNext` makes the next download fail like
 * Azure being down; `down` makes signing in fail, and `signIns` counts tries.
 * Like Azure, it refuses names over 1,024 characters; `rejectNext` refuses the
 * next upload.
 */
function memoryBlobs() {
  const blobs = new Map<string, Uint8Array>();
  const state = { failNext: false, down: false, signIns: 0, rejectNext: false };
  const store: HistoryBlobStore = {
    ready: async () => {
      state.signIns += 1;
      if (state.down) throw new HistoryBlobUnavailable({ message: "Azure sign-in failed" });
    },
    put: async (name, body) => {
      if (name.length > 1024 || state.rejectNext) {
        state.rejectNext = false;
        throw new HistoryBlobRejected({ message: "upload failed (400)" });
      }
      blobs.set(name, Uint8Array.from(body));
    },
    get: async (name) => {
      if (state.failNext) {
        state.failNext = false;
        throw new HistoryBlobUnavailable({ message: "Azure Blob Storage unreachable" });
      }
      const body = blobs.get(name);
      if (body === undefined) throw new HistoryBlobMissing({ message: name });
      return body;
    },
  };
  return { blobs, state, store };
}

const threadPayload = (
  threadId: ThreadId,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId,
  title: `title of ${threadId}`,
  providerInstanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  ...overrides,
});

/** A thread with one finished turn: three messages, a tool call with output, then settled. */
const settledThread = (
  name: string,
  options: {
    readonly runStatus?: OrchestrationV2Run["status"];
    readonly forkedFrom?: ThreadId;
    readonly settled?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make(`thread:${name}`);
    const runId = RunId.make(`run:${name}:1`);
    const status = options.runStatus ?? "completed";
    const message = (id: string, role: "user" | "assistant", text: string) =>
      ({
        id: EventId.make(`event:${name}:${id}`),
        type: "message.updated",
        threadId,
        occurredAt: at,
        payload: {
          createdBy: role === "user" ? "user" : "agent",
          creationSource: role === "user" ? "web" : "provider",
          id: MessageId.make(`message:${name}:${id}`),
          threadId,
          runId,
          nodeId: null,
          role,
          text,
          attachments: [],
          streaming: false,
          createdAt: at,
          updatedAt: at,
        },
      }) satisfies OrchestrationV2DomainEvent;
    const base = threadPayload(
      threadId,
      options.forkedFrom === undefined
        ? {}
        : {
            forkedFrom: {
              type: "run",
              threadId: options.forkedFrom,
              runId: RunId.make(`run:${options.forkedFrom.slice("thread:".length)}:1`),
            },
          },
    );
    const events: OrchestrationV2DomainEvent[] = [
      {
        id: EventId.make(`event:${name}:created`),
        type: "thread.created",
        threadId,
        occurredAt: at,
        payload: base,
      },
      {
        id: EventId.make(`event:${name}:run`),
        type: "run.created",
        threadId,
        occurredAt: at,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`message:${name}:ask`),
          rootNodeId: null,
          activeAttemptId: null,
          status,
          requestedAt: at,
          startedAt: at,
          completedAt: status === "completed" ? at : null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
      message("ask", "user", "Please look at the billing ledger."),
      message(
        "middle",
        "assistant",
        `The reconciliation drift in ${name} comes from rounding half-cents.`,
      ),
      {
        id: EventId.make(`event:${name}:tool`),
        type: "turn-item.updated",
        threadId,
        occurredAt: at,
        payload: {
          id: TurnItemId.make(`item:${name}:tool`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          type: "dynamic_tool",
          status: "completed",
          title: "query",
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          toolName: "sql",
          input: { query: "select * from ledger" },
          output: { rows: "x".repeat(20_000) },
        },
      },
      message("done", "assistant", "Fixed it."),
      // Progress repeats the prompt, so the event store keeps it once (promptSequence).
      ...(["running", "completed"] as const).map(
        (subagentStatus) =>
          ({
            id: EventId.make(`event:${name}:helper:${subagentStatus}`),
            type: "subagent.updated",
            threadId,
            occurredAt: at,
            payload: {
              id: NodeId.make(`node:${name}:helper`),
              threadId,
              runId,
              parentNodeId: NodeId.make(`node:${name}:root`),
              origin: "provider_native",
              createdBy: "agent",
              driver: ProviderDriverKind.make("claudeAgent"),
              providerInstanceId,
              providerThreadId: null,
              childThreadId: null,
              nativeTaskRef: null,
              prompt: `Check the ${name} ledger for rounding drift.`,
              title: "Ledger check",
              model: null,
              status: subagentStatus,
              result: subagentStatus === "completed" ? "Half-cents round down." : null,
              startedAt: at,
              completedAt: subagentStatus === "completed" ? at : null,
              updatedAt: at,
            },
          }) satisfies OrchestrationV2DomainEvent,
      ),
    ];
    if (options.settled !== false) {
      events.push({
        id: EventId.make(`event:${name}:settled`),
        type: "thread.settled",
        threadId,
        occurredAt: at,
        payload: { ...base, settledOverride: "settled", settledAt: at },
      });
    }
    yield* sink.write({ events });
    // Past the hour a settled thread keeps its history on disk.
    const graceOver = DateTime.toEpochMillis(at) + OFFLOAD_GRACE_MS;
    if ((yield* Clock.currentTimeMillis) < graceOver) yield* TestClock.setTime(graceOver);
    return threadId;
  });

/** An external task bridge reuses ids: the tool call of `settledThread(from)` becomes `by`'s. */
const takeTool = (from: string, by: ThreadId) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:${by}:took`),
          type: "turn-item.updated",
          threadId: by,
          occurredAt: at,
          payload: {
            id: TurnItemId.make(`item:${from}:tool`),
            threadId: by,
            runId: RunId.make(`run:${by.slice("thread:".length)}:1`),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            type: "system_notice",
            status: "completed",
            title: null,
            startedAt: at,
            completedAt: at,
            updatedAt: at,
            message: "Taken over.",
          },
        },
      ],
    }),
  );

const KEPT_TABLES = [
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_messages",
];
const MOVED_TABLES = [
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_context_transfers",
  "orchestration_v2_turn_item_positions",
];

/** Every row the thread has, by table. */
const snapshot = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables: Record<string, ReadonlyArray<unknown>> = {};
    for (const table of [...KEPT_TABLES, ...MOVED_TABLES]) {
      const owner = table.endsWith("context_transfers") ? "target_thread_id" : "thread_id";
      tables[table] =
        yield* sql`SELECT * FROM ${sql(table)} WHERE ${sql(owner)} = ${threadId} ORDER BY 1, 2`;
    }
    return tables;
  });

const eventFromJson = Schema.decodeUnknownEffect(OrchestrationV2DomainEventJson);

/** One row for each moved table that `settledThread` leaves empty. */
const otherRows = (name: string, threadId: ThreadId) => {
  const time = DateTime.formatIso(at);
  const [runId, nodeId, scopeId] = [`run:${name}:1`, `node:${name}:work`, `scope:${name}`];
  const [attemptId, providerThreadId] = [`attempt:${name}`, `provider-thread:${name}`];
  const [handoffId, transferId] = [`handoff:${name}`, `transfer:${name}`];
  const spent = { status: "completed", startedAt: time, completedAt: time };
  const rows: Record<string, object> = {
    "provider-thread.updated": {
      id: providerThreadId,
      driver: "claudeAgent",
      providerInstanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver: "claudeAgent", nativeId: "native-1", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [handoffId],
      forkedFrom: null,
      createdAt: time,
      updatedAt: time,
    },
    "run-attempt.created": {
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      rootNodeId: nodeId,
      providerInstanceId,
      providerThreadId,
      providerTurnId: `turn:${name}`,
      reason: "initial",
      ...spent,
    },
    "node.updated": {
      id: nodeId,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId: nodeId,
      kind: "root_turn",
      countsForRun: true,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: scopeId,
      ...spent,
    },
    "provider-turn.updated": {
      id: `turn:${name}`,
      providerThreadId,
      nodeId,
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      ...spent,
    },
    "runtime-request.updated": {
      id: `request:${name}`,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      createdAt: time,
      resolvedAt: time,
    },
    "plan.updated": {
      id: `plan:${name}`,
      threadId,
      runId,
      nodeId,
      status: "completed",
      kind: "proposed_plan",
      markdown: "Round to even.",
    },
    "checkpoint-scope.created": {
      id: scopeId,
      threadId,
      runId,
      nodeId,
      parentScopeId: null,
      providerThreadId,
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/work",
      createdAt: time,
    },
    "checkpoint.captured": {
      id: `checkpoint:${name}`,
      threadId,
      scopeId,
      runId,
      nodeId,
      parentCheckpointId: null,
      ordinalWithinScope: 0,
      appRunOrdinal: 1,
      ref: "refs/t3/checkpoint",
      status: "ready",
      files: [],
      capturedAt: time,
    },
    "context-handoff.updated": {
      id: handoffId,
      transferId,
      threadId,
      targetRunId: runId,
      fromProviderThreadIds: [],
      toProviderThreadId: providerThreadId,
      coveredRunOrdinals: { from: 1, to: 1 },
      strategy: "full_thread_summary",
      status: "ready",
      summaryMessageId: null,
      summaryText: "What came before.",
      createdByProviderInstanceId: null,
      createdAt: time,
      updatedAt: time,
    },
    "context-transfer.created": {
      id: transferId,
      type: "provider_handoff",
      sourceThreadId: threadId,
      targetThreadId: threadId,
      sourcePoint: { threadId },
      basePoint: null,
      sourceProviderInstanceId: providerInstanceId,
      targetProviderInstanceId: providerInstanceId,
      targetRunId: runId,
      status: "consumed",
      resolution: null,
      createdBy: "system",
      error: null,
      createdAt: time,
      updatedAt: time,
      consumedAt: time,
    },
  };
  return Effect.forEach(Object.entries(rows), ([type, payload]) =>
    eventFromJson({ id: `event:${name}:${type}`, type, threadId, occurredAt: time, payload }),
  );
};

/**
 * A settled thread with two finished runs: the second was queued while the first ran and took a
 * steer. A third message was cancelled in the queue.
 */
const conversation = (name: string) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make(`thread:${name}`);
    const time = (minute: number) => DateTime.formatIso(DateTime.add(at, { minutes: minute }));
    const event = (type: string, id: string, minute: number, payload: object) =>
      eventFromJson({
        id: `event:${name}:${type}:${id}`,
        type,
        threadId,
        occurredAt: time(minute),
        payload: { id, threadId, ...payload },
      });
    const run = (ordinal: number, asked: number, ran: readonly [number, number] | null) =>
      event("run.created", `run:${name}:${ordinal}`, asked, {
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId: `provider-thread:${name}`,
        userMessageId: `message:${name}:ask-${ordinal}`,
        rootNodeId: null,
        activeAttemptId: null,
        status: ran === null ? "cancelled" : "completed",
        requestedAt: time(asked),
        startedAt: ran === null ? null : time(ran[0]),
        completedAt: ran === null ? null : time(ran[1]),
        checkpointId: null,
        contextHandoffId: null,
      });
    const item = (id: string, runOrdinal: number, minute: number, payload: object) =>
      event("turn-item.updated", id, minute, {
        runId: `run:${name}:${runOrdinal}`,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: time(minute),
        completedAt: time(minute),
        updatedAt: time(minute),
        ...payload,
      });
    const message = (id: string, runOrdinal: number, minute: number, said: object) =>
      event("message.updated", id, minute, {
        runId: `run:${name}:${runOrdinal}`,
        nodeId: null,
        attachments: [],
        streaming: false,
        createdAt: time(minute),
        updatedAt: time(minute),
        ...said,
      });
    const asked = Effect.fn(function* (
      id: string,
      runOrdinal: number,
      minute: number,
      text: string,
      inputIntent?: string,
    ) {
      const messageId = MessageId.make(`message:${name}:${id}`);
      const sent = { createdBy: "user", creationSource: "web", text, attachments: [] };
      return [
        yield* message(messageId, runOrdinal, minute, { ...sent, role: "user" }),
        // A message cancelled in the queue never gets an item.
        ...(inputIntent === undefined
          ? []
          : [
              yield* item(derive.userTurnItem({ messageId }), runOrdinal, minute, {
                ...sent,
                type: "user_message",
                messageId,
                inputIntent,
              }),
            ]),
      ];
    });
    const answered = Effect.fn(function* (
      nativeItemId: string,
      runOrdinal: number,
      minute: number,
      text: string,
    ) {
      const native = { driver: ProviderDriverKind.make("claudeAgent"), nativeItemId };
      const messageId = derive.messageFromProviderItem(native);
      return [
        yield* message(messageId, runOrdinal, minute, {
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text,
        }),
        yield* item(derive.turnItemFromProviderItem(native), runOrdinal, minute, {
          type: "assistant_message",
          messageId,
          text,
          streaming: false,
        }),
      ];
    });
    // Session rows never move; one tells which driver the thread's provider account belongs to.
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_provider_sessions (
        provider_session_id, provider, driver, provider_instance_id, status, updated_at, payload_json
      ) VALUES (
        'session:history', 'claudeAgent', 'claudeAgent', ${providerInstanceId}, 'stopped', ${time(0)}, '{}'
      )
    `;
    const base = threadPayload(threadId, {
      activeProviderThreadId: ProviderThreadId.make(`provider-thread:${name}`),
    });
    yield* sink.write({
      events: [
        {
          id: EventId.make(`event:${name}:created`),
          type: "thread.created",
          threadId,
          occurredAt: at,
          payload: base,
        },
        yield* run(1, 0, [0, 4]),
        ...(yield* asked("ask-1", 1, 0, "Why does the ledger drift?", "turn_start")),
        ...(yield* answered(`${name}-a`, 1, 1, "Half-cents round down.")),
        yield* item(`item:${name}:tool`, 1, 2, {
          type: "command_execution",
          input: "ledger --check",
          output: "2 cents off",
        }),
        yield* run(2, 2, [5, 8]),
        ...(yield* asked("ask-2", 2, 2, "Fix it.", "queued_turn")),
        ...(yield* answered(`${name}-b`, 1, 3, "That is the whole reason.")),
        ...(yield* answered(`${name}-c`, 2, 6, "Rounding to even now.")),
        ...(yield* asked("steer", 2, 7, "Add a test.", "steer")),
        ...(yield* answered(`${name}-d`, 2, 8, "Added.")),
        yield* run(3, 7, null),
        ...(yield* asked("ask-3", 3, 7, "Never sent.")),
        {
          id: EventId.make(`event:${name}:settled`),
          type: "thread.settled",
          threadId,
          occurredAt: at,
          payload: { ...base, settledOverride: "settled", settledAt: at },
        },
      ],
    });
    if ((yield* Clock.currentTimeMillis) < DateTime.toEpochMillis(at) + OFFLOAD_GRACE_MS)
      yield* TestClock.setTime(DateTime.toEpochMillis(at) + OFFLOAD_GRACE_MS);
    return threadId;
  });

const FIRST_RUN = [
  "1 user_message 0 Why does the ledger drift?",
  "1 assistant_message 1 Half-cents round down.",
  "1 assistant_message 3 That is the whole reason.",
];
const SECOND_RUN = [
  "2 user_message 2 Fix it.",
  "2 assistant_message 6 Rounding to even now.",
  "2 user_message 7 Add a test.",
  "2 assistant_message 8 Added.",
];

/** The timeline as every reader gets it: run, kind, minute, text. */
const timeline = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const { items } = yield* (yield* ProjectionStore.ProjectionStoreV2).getTimelinePage(threadId, {
      view: "activity",
      limit: 100,
    });
    return items.map(({ item }) => {
      const minute =
        (DateTime.toEpochMillis(item.startedAt!) - DateTime.toEpochMillis(at)) / 60_000;
      const text = "text" in item ? item.text : item.type === "system_notice" ? item.message : "";
      return `${item.runId?.split(":").at(-1)} ${item.type} ${minute} ${text}`.trim();
    });
  });

/** What the original does every six hours: events older than about a day leave the log. */
const pruneEventLog = Effect.gen(function* () {
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  // A pass prunes up to the mark an earlier one left, which can be an earlier test's.
  for (let pass = 0; pass < 3; pass += 1) {
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("25 hours");
  }
});

const movedEventCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{ readonly n: number }>`
      SELECT count(*) AS n FROM orchestration_events
      WHERE stream_id = ${threadId} AND event_type IN ${sql.in(MOVED_EVENT_TYPES)}
    `.pipe(Effect.map((rows) => rows[0]!.n)),
  );

/**
 * How a thread lists while away: as it did, except the turn-item counts, which
 * come from the moved rows and only matter once it is open (and back).
 */
const listedAway = (shell: OrchestrationV2ThreadShell | null) =>
  shell && { ...shell, itemCount: 0, visibleItemCount: 0 };

/** The user picks the thread up and settles it again; an hour passes. */
const settleAgain = (name: string, threadId: ThreadId) =>
  Effect.gen(function* () {
    const settledAt = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
    for (const [type, payload] of [
      ["thread.unsettled", threadPayload(threadId, { settledOverride: "active" })],
      ["thread.settled", threadPayload(threadId, { settledOverride: "settled", settledAt })],
    ] as const) {
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          { id: EventId.make(`event:${name}:${type}`), type, threadId, occurredAt: at, payload },
        ],
      });
    }
    yield* TestClock.adjust("1 hour");
  });

const firstStatus = (history: ThreadHistory.ThreadHistory["Service"], threadId: ThreadId) =>
  history.watch(threadId).pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((all) => Array.from(all)[0]),
  );

it.layer(layerTest)("ThreadHistory", (it) => {
  it.effect("moves a settled thread's history out and brings it back identical", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* settledThread("round-trip");
      const before = yield* snapshot(threadId);

      yield* history.sweep("env");

      assert.equal(blobs.blobs.size, 1);
      assert.equal(yield* movedEventCount(threadId), 0);
      const away = yield* snapshot(threadId);
      assert.lengthOf(away["orchestration_v2_projection_turn_items"]!, 0);
      // The stub keeps the thread in lists.
      assert.lengthOf(away["orchestration_v2_projection_threads"]!, 1);

      yield* history.ensureLocal(threadId);

      assert.deepEqual(yield* snapshot(threadId), before);
      assert.equal((yield* firstStatus(history, threadId))?.state, "local");
    }),
  );

  // 2026-12-21: the bundle held logged events only, so everything older than the log was lost.
  it.effect("a thread older than the event log comes back with every row of every table", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const sink = yield* EventSink.EventSinkV2;
      const threadId = yield* settledThread("long-lived", { settled: false });
      yield* sink.write({ events: yield* otherRows("long-lived", threadId) });
      yield* pruneEventLog;
      const later = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
      yield* sink.write({
        events: [
          {
            id: EventId.make("event:long-lived:attempt-again"),
            type: "run-attempt.updated",
            threadId,
            occurredAt: later,
            payload: {
              id: RunAttemptId.make("attempt:long-lived:2"),
              runId: RunId.make("run:long-lived:1"),
              attemptOrdinal: 2,
              rootNodeId: NodeId.make("node:long-lived:work"),
              providerInstanceId,
              providerThreadId: ProviderThreadId.make("provider-thread:long-lived"),
              providerTurnId: null,
              reason: "retry",
              status: "completed",
              startedAt: later,
              completedAt: later,
            },
          },
          {
            id: EventId.make("event:long-lived:settled"),
            type: "thread.settled",
            threadId,
            occurredAt: later,
            payload: threadPayload(threadId, { settledOverride: "settled", settledAt: later }),
          },
        ],
      });
      yield* TestClock.adjust("1 hour");
      const before = yield* snapshot(threadId);
      assert.deepEqual(
        MOVED_TABLES.filter((table) => before[table]!.length === 0),
        [],
      );
      // The log's newest event of that time, and the one written since.
      assert.equal(yield* movedEventCount(threadId), 2);

      yield* history.sweep("env");
      const away = yield* snapshot(threadId);
      assert.deepEqual(
        MOVED_TABLES.filter((table) => away[table]!.length > 0),
        [],
      );

      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* snapshot(threadId), before);
    }),
  );

  it.effect("a thread whose events have all left the log still moves", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const threadId = yield* settledThread("log-empty");
      yield* pruneEventLog;
      assert.equal(yield* movedEventCount(threadId), 0);
      const before = yield* snapshot(threadId);

      yield* history.sweep("env");
      const away = yield* snapshot(threadId);
      assert.lengthOf(away["orchestration_v2_projection_turn_items"]!, 0);

      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* snapshot(threadId), before);
    }),
  );

  it.effect("a restore leaves a row that another thread took over where it is", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const away = yield* settledThread("gave-while-away");
      yield* history.sweep("env");
      const open = yield* settledThread("took-meanwhile", { settled: false });
      yield* takeTool("gave-while-away", open);
      const before = yield* snapshot(open);

      yield* history.ensureLocal(away);
      assert.deepEqual(yield* snapshot(open), before);
      const { orchestration_v2_projection_subagents: helpers } = yield* snapshot(away);
      assert.lengthOf(helpers!, 1);
    }),
  );

  it.effect("a row taken over from a restored thread comes back to the one that took it", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const restored = yield* settledThread("gave-after-restore");
      yield* history.sweep("env");
      yield* history.ensureLocal(restored);
      const threadId = yield* settledThread("took-later");
      yield* takeTool("gave-after-restore", threadId);
      const before = yield* snapshot(threadId);

      yield* history.sweep("env");
      const gone = yield* snapshot(threadId);
      assert.lengthOf(gone["orchestration_v2_projection_turn_items"]!, 0);
      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* snapshot(threadId), before);
    }),
  );

  it.effect("deletes nothing unless the stored copy holds every row", () =>
    Effect.gen(function* () {
      const store = yield* HistoryStore.make;
      const threadId = yield* settledThread("short-copy");
      const before = yield* snapshot(threadId);
      const whole = yield* store.collect(threadId);
      const [first, ...rest] = whole.events;
      const remove = (stored: HistoryStore.HistoryBundle) =>
        store.removeLocal({
          threadId,
          stored,
          blobName: "short-copy",
          sha256: "",
          localBytes: 0,
          blobBytes: 0,
        });
      for (const stored of [
        { ...whole, events: rest },
        { ...whole, events: [{ ...first!, payload_json: "{}" }, ...rest] },
        { ...whole, positions: [] },
      ]) {
        assert.isFalse(yield* remove(stored));
        assert.deepEqual(yield* snapshot(threadId), before);
      }
      assert.isTrue(yield* remove(whole));
    }),
  );

  it.effect("a thread with a row no restore could read stays whole on this machine", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* settledThread("unreadable");
      const setKind = (kind: string) => sql`
        UPDATE orchestration_v2_projection_subagents
        SET payload_json = json_set(payload_json, '$.status', ${kind}) WHERE thread_id = ${threadId}
      `;
      yield* setKind("no-such-status");
      const before = yield* snapshot(threadId);

      yield* history.sweep("env");
      assert.equal(blobs.blobs.size, 0);
      assert.deepEqual(yield* snapshot(threadId), before);

      yield* setKind("completed");
      yield* (yield* ThreadHistory.make(blobs.store)).sweep("env");
      assert.equal(blobs.blobs.size, 1);
    }),
  );

  it.effect("a settled thread stays on disk for an hour, then moves with no new activity", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* settledThread("grace");
      yield* TestClock.setTime(DateTime.toEpochMillis(at) + 50 * 60 * 1000);

      yield* history.sweep("env");
      assert.equal(blobs.blobs.size, 0);
      assert.isAbove(yield* movedEventCount(threadId), 0);

      // Nothing else happens; the next 10-minute sweep after the hour moves it.
      yield* TestClock.adjust("20 minutes");
      yield* history.sweep("env");
      assert.equal(blobs.blobs.size, 1);
      assert.equal(yield* movedEventCount(threadId), 0);
    }),
  );

  it.effect("an offloaded thread lists exactly as it did, not as a thread that never ran", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const threadId = yield* settledThread("listed");
      const before = yield* projections.getThreadShell(threadId);
      assert.equal(before?.status, "completed");

      yield* history.sweep("env");

      assert.equal(yield* movedEventCount(threadId), 0);
      assert.deepEqual(yield* projections.getThreadShell(threadId), listedAway(before));
    }),
  );

  it.effect("a provider's own subagent thread lists as finished while away", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const threadId = ThreadId.make("thread:native-subagent");
      const parentThreadId = ThreadId.make("thread:native-parent");
      const base = threadPayload(threadId, {
        createdBy: "agent",
        creationSource: "provider",
        lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId },
      });
      const node = (id: string, kind: "root_turn" | "tool_call") => ({
        id: NodeId.make(`node:native:${id}`),
        threadId,
        runId: null,
        parentNodeId: kind === "root_turn" ? null : NodeId.make("node:native:root"),
        rootNodeId: NodeId.make("node:native:root"),
        kind,
        status: "completed" as const,
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: at,
        completedAt: at,
      });
      const event = (id: string, rest: object) =>
        ({
          id: EventId.make(`event:native:${id}`),
          threadId,
          occurredAt: at,
          ...rest,
        }) as OrchestrationV2DomainEvent;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          event("created", { type: "thread.created", payload: base }),
          event("root", { type: "node.updated", payload: node("root", "root_turn") }),
          event("tool", { type: "node.updated", payload: node("tool", "tool_call") }),
          event("said", {
            type: "turn-item.updated",
            payload: {
              id: TurnItemId.make("item:native:said"),
              threadId,
              runId: null,
              nodeId: NodeId.make("node:native:root"),
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              type: "system_notice",
              status: "completed",
              title: null,
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              message: "Checked the ledger.",
            },
          }),
          event("settled", {
            type: "thread.settled",
            payload: { ...base, settledOverride: "settled", settledAt: at },
          }),
        ],
      });
      const before = yield* projections.getThreadShell(threadId);
      assert.equal(before?.nativeSubagentActivity?.status, "completed");

      yield* history.sweep("env");

      assert.equal(yield* movedEventCount(threadId), 1);
      assert.deepEqual(yield* projections.getThreadShell(threadId), listedAway(before));
    }),
  );

  it.effect("a thread offloaded with its runs gets them back, and still restores identical", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const blobs = memoryBlobs();
      const threadId = yield* settledThread("old-stub");
      const listed = yield* projections.getThreadShell(threadId);
      const before = yield* snapshot(threadId);
      yield* (yield* ThreadHistory.make(blobs.store)).sweep("env");

      // What the first release left: the run events only in the blob.
      const runEvents = yield* sql<Record<string, unknown>>`
        SELECT * FROM orchestration_events WHERE stream_id = ${threadId} AND event_type LIKE 'run.%'
        ORDER BY sequence
      `;
      yield* sql`DELETE FROM orchestration_events WHERE stream_id = ${threadId} AND event_type LIKE 'run.%'`;
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`;
      const [record] = yield* sql<{ readonly blob_name: string; readonly sha256: string }>`
        SELECT blob_name, sha256 FROM fork_thread_history WHERE thread_id = ${threadId}
      `;
      const bundle = decodeBundle(blobs.blobs.get(record!.blob_name)!);
      const old = encodeBundle({
        ...bundle,
        events: [...(runEvents as never[]), ...bundle.events],
      });
      blobs.blobs.set(record!.blob_name, old);
      yield* sql`
        UPDATE fork_thread_history SET sha256 = ${sha256Hex(old)}, runs_local = NULL
        WHERE thread_id = ${threadId}
      `;
      assert.equal((yield* projections.getThreadShell(threadId))?.status, "idle");

      // A restart's first sweep repairs it.
      yield* (yield* ThreadHistory.make(blobs.store)).sweep("env");

      assert.deepEqual(yield* projections.getThreadShell(threadId), listedAway(listed));
      assert.equal(yield* movedEventCount(threadId), 0);
      const history = yield* ThreadHistory.make(blobs.store);
      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* snapshot(threadId), before);
    }),
  );

  it.effect("still finds an offloaded thread by a phrase from the middle of it", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const search = yield* ThreadSearch.ThreadSearch;
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        sequence: 0,
        eventId: EventId.make("event:project:history"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: DateTime.formatIso(at),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "history",
          workspaceRoot: "/work/history",
          defaultModelSelection: null,
          scripts: [],
          createdAt: DateTime.formatIso(at),
          updatedAt: DateTime.formatIso(at),
        },
      });
      const threadId = yield* settledThread("searchable");
      yield* history.sweep("env");
      assert.equal(yield* movedEventCount(threadId), 0);

      const result = yield* search.search({ query: "drift in searchable comes from rounding" });
      assert.deepEqual(
        result.matches.map((match) => match.threadId),
        [threadId],
      );
    }),
  );

  it.effect("keeps history local while a turn is running or a fork of it is open", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const running = yield* settledThread("running", { runStatus: "running" });
      const source = yield* settledThread("fork-source");
      yield* settledThread("open-fork", { forkedFrom: source, settled: false });

      yield* history.sweep("env");

      assert.isAbove(yield* movedEventCount(running), 0);
      assert.isAbove(yield* movedEventCount(source), 0);
      assert.equal(blobs.blobs.size, 0);
    }),
  );

  it.effect("metadata commands leave history away; sending a message brings it back", () =>
    Effect.gen(function* () {
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      const threadId = yield* settledThread("commands");
      yield* history.sweep("env");

      yield* history.ensureLocal(threadId, "thread.visit");
      yield* history.ensureLocal(threadId, "thread.pull-request-link.sync");
      assert.equal(yield* movedEventCount(threadId), 0);

      yield* history.ensureLocal(threadId, "message.dispatch");
      assert.isAbove(yield* movedEventCount(threadId), 0);
    }),
  );

  it.effect("a thread whose blob is gone shows its messages, and says what is missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const blobs = memoryBlobs();
      const threadId = yield* conversation("gone");
      const listed = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadShell(threadId);
      yield* (yield* ThreadHistory.make(blobs.store)).sweep("env");
      blobs.blobs.clear();
      // What the releases before 2026-12-21 wrote when they found the blob gone.
      yield* sql`
        UPDATE fork_thread_history SET expired_at = offloaded_at WHERE thread_id = ${threadId}
      `;

      const history = yield* ThreadHistory.make(blobs.store);
      yield* history.ensureLocal(threadId);

      const lost = "This thread's commands and output are gone. Its messages are still here.";
      const kept = [...FIRST_RUN, ...SECOND_RUN, `2 system_notice 8 ${lost}`];
      assert.deepEqual(yield* timeline(threadId), kept);
      // What `t3_thread_read` shows an agent: messages only, the newest first.
      const { items } = yield* (yield* ProjectionStore.ProjectionStoreV2).getTimelinePage(
        threadId,
        { view: "messages", limit: 1, beforePosition: Number.POSITIVE_INFINITY },
      );
      assert.deepEqual(
        items.map(({ item }) => item.title),
        [lost],
      );
      assert.equal((yield* firstStatus(history, threadId))?.state, "local");
      const shell = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadShell(threadId);
      assert.deepEqual(
        { status: shell?.status, updatedAt: shell?.updatedAt },
        { status: listed?.status, updatedAt: listed?.updatedAt },
      );
      // A fork of it needs the provider thread its runs name.
      const { providerThreads } =
        yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadRecords(threadId, [
          "providerThreads",
        ]);
      assert.lengthOf(providerThreads, 1);
      assert.include(providerThreads[0], {
        id: ProviderThreadId.make("provider-thread:gone"),
        driver: ProviderDriverKind.make("claudeAgent"),
        status: "closed",
        firstRunOrdinal: 1,
        lastRunOrdinal: 3,
      });

      // From here on it is an ordinary thread: settled again, it moves and comes back the same.
      const before = yield* snapshot(threadId);
      yield* settleAgain("gone", threadId);
      yield* history.sweep("env");
      assert.equal(blobs.blobs.size, 1);
      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* timeline(threadId), kept);
      const after = yield* snapshot(threadId);
      for (const table of MOVED_TABLES) assert.deepEqual(after[table], before[table]);
    }),
  );

  it.effect("a blob cut by the event log shows the messages it lacks in their places", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* conversation("cut");
      assert.deepEqual(yield* timeline(threadId), [
        ...FIRST_RUN.slice(0, 2),
        "1 command_execution 2",
        ...FIRST_RUN.slice(2),
        ...SECOND_RUN,
      ]);
      yield* history.sweep("env");
      // A release before 2026-12-21: the logged events alone, here from the second run on.
      const [name, body] = [...blobs.blobs][0]!;
      const bundle = decodeBundle(body);
      const cut = encodeBundle({
        ...bundle,
        format: 1,
        events: bundle.events.filter((row) => !row.payload_json.includes("run:cut:1")),
      });
      blobs.blobs.set(name, cut);
      yield* sql`
        UPDATE fork_thread_history SET sha256 = ${sha256Hex(cut)} WHERE thread_id = ${threadId}
      `;

      const filled = [
        ...FIRST_RUN,
        "1 system_notice 3 Some of this thread's commands and output are gone. Its messages are still here.",
        ...SECOND_RUN,
      ];
      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* timeline(threadId), filled);

      // What an older release left when it opened such a thread: the places without their items.
      const { orchestration_v2_projection_turn_items: rows } = yield* snapshot(threadId);
      yield* sql`
        DELETE FROM orchestration_events WHERE stream_id = ${threadId} AND event_id LIKE 'event:kept%'
      `;
      yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE run_id = 'run:cut:1'`;
      yield* sql`
        DELETE FROM orchestration_v2_turn_item_positions WHERE turn_item_id LIKE 'turn-item:kept%'
          AND thread_id = ${threadId}
      `;
      yield* (yield* ThreadHistory.make(blobs.store)).sweep("env");
      assert.deepEqual(yield* timeline(threadId), filled);
      assert.deepEqual((yield* snapshot(threadId))["orchestration_v2_projection_turn_items"], rows);
    }),
  );

  it.effect("unreachable Azure fails the read as unavailable, and the next read restores", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* settledThread("unavailable");
      const before = yield* snapshot(threadId);
      yield* history.sweep("env");

      blobs.state.failNext = true;
      const error = yield* Effect.flip(history.ensureLocal(threadId));
      assert.include(error.message, "could not be restored");
      // Not rebuilt from its messages: the full history is still there to come back.
      assert.lengthOf(yield* timeline(threadId), 0);

      yield* history.ensureLocal(threadId);
      assert.deepEqual(yield* snapshot(threadId), before);
    }),
  );

  it.effect("reading keeps it local; settling again uploads a new blob", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* settledThread("twice");
      yield* history.sweep("env");
      yield* history.ensureLocal(threadId);

      // Opened to read, still settled: it stays on this disk.
      yield* history.sweep("env");
      assert.isAbove(yield* movedEventCount(threadId), 0);
      assert.equal(blobs.blobs.size, 1);

      yield* settleAgain("twice", threadId);
      yield* history.sweep("env");

      assert.equal(blobs.blobs.size, 2);
      assert.equal(yield* movedEventCount(threadId), 0);
    }),
  );

  it.effect("pauses offloading after Azure fails, until another thread settles", () =>
    Effect.gen(function* () {
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      blobs.state.down = true;
      const first = yield* settledThread("paused-first");
      yield* history.sweep("env");
      assert.equal(blobs.state.signIns, 1);

      // New events elsewhere, same waiting threads: no new attempt.
      yield* settledThread("paused-busy", { settled: false });
      yield* history.sweep("env");
      assert.equal(blobs.state.signIns, 1);

      blobs.state.down = false;
      yield* settledThread("paused-second");
      yield* history.sweep("env");
      assert.equal(yield* movedEventCount(first), 0);
      assert.equal(blobs.blobs.size, 2);
    }),
  );

  it.effect(
    "a thread id longer than a blob name moves; a refused upload skips only its thread",
    () =>
      Effect.gen(function* () {
        const blobs = memoryBlobs();
        const history = yield* ThreadHistory.make(blobs.store);
        const long = yield* settledThread(`long-${"x".repeat(1_100)}`);
        yield* history.sweep("env");
        assert.equal(yield* movedEventCount(long), 0);

        blobs.state.rejectNext = true;
        const refused = yield* settledThread("refused-a");
        const next = yield* settledThread("refused-b");
        yield* history.sweep("env");
        const left = [yield* movedEventCount(refused), yield* movedEventCount(next)];
        assert.equal(left.filter((n) => n === 0).length, 1);
      }),
  );

  it.effect("gives the freed pages back to the disk", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
      yield* sql`VACUUM`;
      const history = yield* ThreadHistory.make(memoryBlobs().store);
      yield* settledThread("pages");
      yield* history.sweep("env");
      const rows = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
      assert.equal(rows[0]!.freelist_count, 0);
    }),
  );
});

const layerDispatch = Layer.mergeAll(layerTest, NodeCrypto.layerDigest).pipe(
  Layer.provideMerge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "thread-history" },
      ProviderAdapterRegistry.layerFromAdapters([
        {
          instanceId: providerInstanceId,
          driver: ProviderDriverKind.make("claudeAgent"),
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
          openSession: () => Effect.die("Runs here never reach a provider"),
        } as ProviderAdapter.ProviderAdapter["Service"],
      ]),
      { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
    ),
  ),
);

it.layer(layerDispatch)("a thread rebuilt from its messages", (it) => {
  it.effect("hands them to its next run, and to a fork's first run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const blobs = memoryBlobs();
      const history = yield* ThreadHistory.make(blobs.store);
      const threadId = yield* conversation("goes-on");
      yield* history.sweep("env");
      blobs.blobs.clear();
      yield* history.ensureLocal(threadId);
      const forkId = ThreadId.make("thread:goes-on:fork");
      yield* orchestrator.dispatch({
        type: "thread.fork",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("fork:goes-on"),
        sourceThreadId: threadId,
        targetThreadId: forkId,
        sourcePoint: { type: "run", runId: RunId.make("run:goes-on:2") },
      });

      for (const id of [threadId, forkId]) {
        const messageId = MessageId.make(`message:${id}:more`);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`more:${id}`),
          threadId: id,
          messageId,
          text: "And the invoices?",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const { runs, contextHandoffs } = yield* orchestrator.getThreadProjection(id);
        const next = runs.find((run) => run.userMessageId === messageId);
        const handoff = contextHandoffs.find((handoff) => handoff.targetRunId === next?.id);
        assert.deepEqual(
          handoff?.history?.messages.map((message) => `${message.role}: ${message.text}`),
          [
            "user: Why does the ledger drift?",
            "assistant: Half-cents round down.",
            "assistant: That is the whole reason.",
            "user: Fix it.",
            "assistant: Rounding to even now.",
            "user: Add a test.",
            "assistant: Added.",
          ],
        );
      }
    }),
  );
});

// 2026-11-02: an `az` that never answered held the one sign-in every restore waits on for 4h.
it.live("a hung az fails the sign-in as unavailable instead of holding every restore", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const az = path.join(yield* fs.makeTempDirectoryScoped({ prefix: "hung-az-" }), "az");
    yield* fs.writeFileString(az, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
    const store = azureHistoryBlobStore(
      {
        store: "azure-keyvault",
        keyVault: "test-vault",
        secret: "history-test-secret",
      },
      {
        file: az,
        timeoutMs: 50,
      },
    );
    const error = yield* Effect.flip(Effect.tryPromise({ try: store.ready, catch: asBlobError }));
    assert.deepStrictEqual(
      error,
      new HistoryBlobUnavailable({
        message: "Key Vault secret history-test-secret unreadable",
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

/** Sets or clears T3CODE_THREAD_HISTORY_SECRET and returns its previous value. */
const setHistorySecret = (value: string | undefined) => {
  const previous = process.env.T3CODE_THREAD_HISTORY_SECRET;
  if (value === undefined) delete process.env.T3CODE_THREAD_HISTORY_SECRET;
  else process.env.T3CODE_THREAD_HISTORY_SECRET = value;
  return previous;
};

it.live("reads the store from fork-thread-history.json, and is off without it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "history-config-" });
    const previous = setHistorySecret(undefined);
    yield* Effect.addFinalizer(() => Effect.sync(() => setHistorySecret(previous)));
    assert.strictEqual(readHistoryStoreConfig(dir), null);
    yield* fs.writeFileString(
      path.join(dir, "fork-thread-history.json"),
      JSON.stringify({ store: "azure-keyvault", keyVault: "vault", secret: "cred" }),
    );
    assert.deepStrictEqual(readHistoryStoreConfig(dir), {
      store: "azure-keyvault",
      keyVault: "vault",
      secret: "cred",
    });
    setHistorySecret("other");
    assert.strictEqual(readHistoryStoreConfig(dir)?.secret, "other");
    setHistorySecret("off");
    assert.strictEqual(readHistoryStoreConfig(dir), null);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
