import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";

const threadId = ThreadId.make("thread:restart");
const runId = RunId.make("run:restart");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread:restart");
const sessionId = ProviderSessionId.make("session:restart");
const attemptId = RunAttemptId.make("attempt:restart");
const scratchProjectId = ProjectId.make("project:scratch");
const now = DateTime.makeUnsafe("2026-10-03T12:00:00.000Z");

function makeProjection() {
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("restart-project"),
      providerInstanceId: instanceId,
      archivedAt: null,
      deletedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-6" },
        providerThreadId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        completedAt: null,
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        appThreadId: threadId,
        ownerNodeId: null,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        status: "active",
      },
    ],
    providerSessions: [
      { id: sessionId, driver, providerInstanceId: instanceId, status: "running" },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("turn:restart"),
        providerThreadId,
        runAttemptId: attemptId,
        status: "running",
      },
    ],
    runtimeRequests: [],
    attempts: [],
    nodes: [],
    subagents: [],
    messages: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

// Fork: recovery queues this only for work that was live (fork/restartWake.ts), so
// delivery wakes the settled run with the note alone.
it.effect.each(["completed", "waiting", "cancelled"] as const)(
  "wakes a %s run whose provider turn settled with the note of the work it lost",
  (status) =>
    Effect.gen(function* () {
      const base = makeProjection();
      const work = [{ kind: "shell" as const, label: "sleep 25 && echo DONE" }];
      const projection = {
        ...base,
        runs: [{ ...base.runs[0]!, status, restartCancelledBackgroundWork: work }],
        providerTurns: [{ ...base.providerTurns[0]!, status: "completed" }],
      } as unknown as OrchestrationV2ThreadProjection;
      const commands: Parameters<
        ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
      >[0][] = [];
      const deliver = continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
        Effect.provide(
          Layer.merge(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadRecords: () => Effect.succeed(projection),
              recoverDelegatedTask: () => Effect.void,
              dispatch: (command) => {
                commands.push(command);
                return Effect.succeed({ storedEvents: [], replayed: false } as never);
              },
            }),
            ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
          ),
        ),
      );
      yield* deliver;
      assert.lengthOf(commands, 1);
      assert.equal(
        commands[0]?.type === "message.dispatch" ? commands[0].text : undefined,
        [
          "Note: the T3 server restarted, and this background work was cancelled before it finished. It will not report back on its own, so resume or restart what you still need and wait for its result:",
          "- shell: sleep 25 && echo DONE",
        ].join("\n"),
      );
    }),
);

const backgroundSubagent = {
  turnItem: {
    id: "turn-item:background-subagent",
    runId,
    nodeId: null,
    providerThreadId,
    providerInstanceId: instanceId,
    type: "subagent",
    subagentId: "subagent:background",
    title: "Background reviewer",
    status: "running",
  },
  pendingBackgroundTasks: [],
  work: {
    kind: "subagent" as const,
    label: "Background reviewer",
    id: "turn-item:background-subagent",
    runId,
  },
};
const devServer = {
  turnItem: {
    id: "turn-item:dev-server",
    runId,
    nodeId: null,
    providerThreadId,
    providerInstanceId: instanceId,
    type: "command_execution",
    input: "vp run dev",
    status: "running",
    nativeItemRef: { driver, nativeId: "sh_dev", strength: "strong" },
  },
  pendingBackgroundTasks: [{ taskId: "sh_dev", kind: "command", description: "vp run dev" }],
  work: { kind: "shell" as const, label: "vp run dev", id: "turn-item:dev-server", runId },
};
const awaitedBuild = {
  turnItem: {
    ...devServer.turnItem,
    id: "turn-item:awaited-build",
    input: "cargo build",
    nativeItemRef: { driver, nativeId: "sh_build", strength: "strong" },
  },
  pendingBackgroundTasks: [
    { taskId: "sh_build", kind: "command", description: "cargo build", awaited: true },
  ],
  work: {
    kind: "shell" as const,
    label: "cargo build",
    id: "turn-item:awaited-build",
    awaited: true as const,
    runId,
  },
};

// Claude rosters key a shell by its SDK task id and point at the turn item through nativeItemId.
const awaitedTaskBuild = {
  ...awaitedBuild,
  pendingBackgroundTasks: [
    {
      taskId: "task-build",
      nativeItemId: "sh_build",
      kind: "command",
      description: "cargo build",
      awaited: true,
    },
  ],
};

const unacceptedFollowUp = {
  id: RunId.make("run:follow-up"),
  ordinal: 2,
  activeAttemptId: RunAttemptId.make("attempt:follow-up"),
  userMessageId: MessageId.make("message:follow-up"),
  status: "running",
  startedAt: now,
};

it.effect.each([
  ["completed", scratchProjectId, backgroundSubagent, true, ""],
  ["completed", ProjectId.make("restart-project"), devServer, true, ""],
  ["completed", ProjectId.make("restart-project"), awaitedBuild, true, ""],
  ["completed", ProjectId.make("restart-project"), awaitedTaskBuild, true, ""],
] as const)(
  // Fork: the work's session is live, so a shell wakes the run too (fork/restartWake.ts).
  "cleans up background work of a $0 run in project $1 and wakes it$4",
  ([status, projectId, background, wakes, followUp]) =>
    Effect.gen(function* () {
      const base = makeProjection();
      const projection = {
        ...base,
        thread: { ...base.thread, projectId },
        runs: [
          { ...base.runs[0]!, status },
          ...(followUp === "" ? [] : [{ ...base.runs[0]!, ...unacceptedFollowUp }]),
        ],
        providerThreads: [
          {
            ...base.providerThreads[0]!,
            pendingBackgroundTasks: background.pendingBackgroundTasks,
          },
        ],
        providerTurns: [{ ...base.providerTurns[0]!, status: "completed" }],
        turnItems: [background.turnItem],
        subagents:
          background === backgroundSubagent
            ? [
                {
                  id: "subagent:background",
                  runId,
                  origin: "provider_native",
                  driver,
                  providerInstanceId: instanceId,
                  status: "running",
                },
              ]
            : [],
      } as unknown as OrchestrationV2ThreadProjection;
      for (const trigger of ["startup", "shutdown"] as const) {
        const commits: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0][] = [];
        const writes: Parameters<EventSink.EventSinkV2["Service"]["writeWithEffects"]>[0][] = [];
        const recovery = yield* ProviderRuntimeRecovery.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
              Sqlite.layerMemory,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getRecoveryThreadIds: () => Effect.succeed([threadId]),
                endDeletedThreadProviderWork: Effect.void,
                getRuntimeRecoveryProjection: () => Effect.succeed(projection),
                getThreadRecords: () => Effect.succeed(projection),
                getMessagesById: () =>
                  Effect.succeed(
                    new Map([
                      [
                        unacceptedFollowUp.userMessageId,
                        { id: unacceptedFollowUp.userMessageId, createdBy: "user" } as never,
                      ],
                    ]),
                  ),
              }),
              Layer.mock(EventSink.EventSinkV2)({
                writeWithEffects: (input) =>
                  Effect.sync(() => {
                    writes.push(input);
                    return [];
                  }),
                commitCommand: (input) =>
                  Effect.sync(() => {
                    commits.push(input);
                    return { committed: true, cancelledEffectCount: 0 } as never;
                  }),
              }),
              IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
              Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
                runRecoveryOnce: Effect.succeed(false),
              }),
              Layer.mock(EffectOutbox.EffectOutboxV2)({
                listByCommandId: () => Effect.succeed([]),
                reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
              }),
            ),
          ),
        );
        if (trigger === "shutdown") yield* recovery.prepareForShutdown;
        yield* recovery.reconcile(trigger);
        const recorded = [...writes.flatMap((write) => write.effects), ...commits[0]!.effects];
        assert.deepEqual(
          recorded.map((effect) => effect.request),
          wakes
            ? [
                {
                  type: "provider-runtime.continue",
                  sourceRunId: runId,
                  processLossCount: trigger === "shutdown" ? 0 : 1,
                },
              ]
            : [],
        );
        assert.lengthOf(commits, 1);
        const events = commits[0]!.events;
        assert.isTrue(
          events.some(
            (event) => event.type === "turn-item.updated" && event.payload.status === "cancelled",
          ),
        );
        const note = events.find((event) => event.type === "run.background-work-cancelled");
        assert.equal(note?.runId, runId);
        assert.deepEqual(note?.payload.restartCancelledBackgroundWork, [background.work]);
        if (status === "completed")
          assert.isFalse(
            events.some((event) => event.type === "run.updated" && event.runId === runId),
          );
      }
    }),
);
