import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const forkCases = (
  [
    ["codex", "interrupted"],
    ["claudeAgent", "failed"],
  ] as const
).flatMap(([driverName, status]) => {
  const driver = ProviderDriverKind.make(driverName);
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () =>
      Effect.succeed(driver === "codex" ? CodexProviderCapabilities : ClaudeProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `fork-boundary-${driver}` },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  );

  // Each failed status keeps both context modes; a completed run only forks its final messages.
  return ([status, "completed"] as const).flatMap((caseStatus) =>
    (caseStatus === "completed"
      ? (["final_messages", "without_tool_results"] as const)
      : (["full", "final_messages", "without_tool_results"] as const)
    ).map((contextMode) => ({
      driver,
      status: caseStatus,
      contextMode,
      instanceId,
      modelSelection,
      adapter,
      layer,
    })),
  );
});

it.effect.each(forkCases)(
  "bounds $driver $contextMode context when continuing a fork of a $status run",
  ({ driver, status, contextMode, instanceId, modelSelection, layer }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-boundary-source");
      const targetThreadId = ThreadId.make("fork-boundary-target");
      const providerThreadId = ProviderThreadId.make("fork-boundary-native-thread");
      const sourceRunId = RunId.make("fork-boundary-source-run");
      const attemptId = RunAttemptId.make("interrupted-source-attempt");
      const providerTurnId = ProviderTurnId.make("interrupted-source-turn");
      const rootNodeId = NodeId.make("interrupted-source-root");
      const grandparentThreadId = ThreadId.make("fork-boundary-grandparent");
      const grandparentRunId = RunId.make("fork-boundary-grandparent-run");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-grandparent"),
        threadId: grandparentThreadId,
        projectId: ProjectId.make("fork-boundary-project"),
        title: "Fork boundary grandparent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* writeParentRun({
        threadId: grandparentThreadId,
        runId: RunId.make("fork-boundary-grandparent-rolled-back-run"),
        ordinal: 1,
        status: "rolled_back",
        text: "ROLLED_BACK_MARKER",
      });
      yield* writeParentRun({
        threadId: grandparentThreadId,
        runId: grandparentRunId,
        ordinal: 2,
        status: "completed",
        text: "GRANDPARENT_MARKER",
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-grandparent"),
        sourceThreadId: grandparentThreadId,
        targetThreadId: sourceThreadId,
        sourcePoint: { type: "run", runId: grandparentRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("source-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 2,
              lastRunOrdinal: 3,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      if (status === "interrupted") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source-attempt"),
              type: "run-attempt.created",
              threadId: sourceThreadId,
              runId: sourceRunId,
              occurredAt: now,
              payload: {
                id: attemptId,
                runId: sourceRunId,
                attemptOrdinal: 1,
                rootNodeId,
                providerInstanceId: instanceId,
                providerThreadId,
                providerTurnId,
                reason: "initial",
                status,
                startedAt: now,
                completedAt: now,
              },
            },
            {
              id: EventId.make("source-provider-turn"),
              type: "provider-turn.updated",
              threadId: sourceThreadId,
              occurredAt: now,
              payload: {
                id: providerTurnId,
                providerThreadId,
                nodeId: rootNodeId,
                runAttemptId: attemptId,
                nativeTurnRef: { driver, nativeId: "turn:synthetic", strength: "weak" },
                ordinal: 1,
                status,
                startedAt: now,
                completedAt: now,
              },
            },
          ],
        });
      }
      yield* writeParentRun({
        threadId: sourceThreadId,
        runId: RunId.make("fork-boundary-source-rolled-back-run"),
        ordinal: 1,
        status: "rolled_back",
        text: "SOURCE_ROLLED_BACK_MARKER",
      });
      for (const ordinal of [2, 3]) {
        const runId = ordinal === 2 ? sourceRunId : RunId.make("later-run");
        const messageId = MessageId.make(`source-message-${ordinal}`);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`run-${ordinal}`),
              type: "run.created",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: sourceThreadId,
                ordinal,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: ordinal === 2 && status === "interrupted" ? attemptId : null,
                status: ordinal === 2 ? status : "completed",
                queuePosition: null,
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make(`item-${ordinal}`),
              type: "turn-item.updated",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item-${ordinal}`),
                threadId: sourceThreadId,
                runId,
                nodeId: null,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                messageId,
                text: ordinal === 2 ? "INCLUDED_SOURCE_MARKER" : "EXCLUDED_LATER_MARKER",
                attachments: [],
              },
            },
          ],
        });
      }
      const baseItem = {
        threadId: sourceThreadId,
        runId: sourceRunId,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "completed" as const,
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      for (const [index, text] of [
        // Larger than the general handoff cap: a fork still carries mid-thread work.
        `EXCLUDED_COMMENTARY ${"x".repeat(40_000)}`,
        "INCLUDED_HEADING_AND_TABLE",
        "INCLUDED_FINAL_REPLY",
      ].entries()) {
        if (index === 1) {
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("reasoning"),
                type: "turn-item.updated",
                threadId: sourceThreadId,
                runId: sourceRunId,
                occurredAt: now,
                payload: {
                  ...baseItem,
                  id: TurnItemId.make("reasoning"),
                  ordinal: 11,
                  type: "reasoning",
                  text: "EXCLUDED_REASONING",
                  streaming: false,
                },
              },
            ],
          });
          for (const tool of [
            {
              id: "command-call",
              ordinal: 12,
              type: "command_execution",
              input: "INCLUDED_COMMAND_INPUT",
              output: "EXCLUDED_COMMAND_OUTPUT",
              outputOmitted: true,
              exitCode: 0,
            },
            {
              id: "dynamic-call",
              ordinal: 13,
              type: "dynamic_tool",
              toolName: "INCLUDED_TOOL_NAME",
              input: { query: "INCLUDED_TOOL_INPUT" },
              output: { text: "EXCLUDED_TOOL_OUTPUT", image: "EXCLUDED_SCREENSHOT" },
              viewedImagePath: "/tmp/EXCLUDED_SCREENSHOT.png",
            },
            {
              id: "file-edit",
              ordinal: 14,
              type: "file_change",
              fileName: "INCLUDED_FILE_NAME",
              diffStr: "EXCLUDED_DIFF",
              oldStr: "EXCLUDED_OLD",
              newStr: "EXCLUDED_NEW",
            },
          ] as const) {
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(tool.id),
                  type: "turn-item.updated",
                  threadId: sourceThreadId,
                  runId: sourceRunId,
                  occurredAt: now,
                  payload: { ...baseItem, ...tool, id: TurnItemId.make(tool.id) },
                },
              ],
            });
          }
        }
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`reply-${index}`),
              type: "turn-item.updated",
              threadId: sourceThreadId,
              runId: sourceRunId,
              occurredAt: now,
              payload: {
                ...baseItem,
                id: TurnItemId.make(`reply-${index}`),
                ordinal: 10 + index * 10,
                type: "assistant_message",
                messageId: MessageId.make(`reply-${index}`),
                text,
                streaming: false,
              },
            },
          ],
        });
      }
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-source"),
        destination: "thread",
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
        contextMode,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue-fork"),
        threadId: targetThreadId,
        messageId: MessageId.make("continue-fork"),
        text: "Continue from the selected source run",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.lengthOf(target.contextHandoffs, 1);
      const handoff = target.contextHandoffs[0]!;
      const history = handoff.history?.messages.map((message) => message.text).join("\n") ?? "";
      assert.include(`${handoff.summaryText}\n${history}`, "GRANDPARENT_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "SOURCE_ROLLED_BACK_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "ROLLED_BACK_MARKER");
      assert.include(`${handoff.summaryText}\n${history}`, "INCLUDED_SOURCE_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "EXCLUDED_LATER_MARKER");
      assert.include(history, "INCLUDED_FINAL_REPLY");
      assert.include(history, "INCLUDED_HEADING_AND_TABLE");
      if (contextMode === "final_messages") {
        assert.notInclude(history, "EXCLUDED_COMMENTARY");
        assert.notInclude(history, "EXCLUDED_REASONING");
      } else {
        assert.include(history, "EXCLUDED_COMMENTARY");
      }
      assert.isNull(target.providerThreads[0]?.forkedFrom);
      assert.equal(target.thread.worktreePath, null);
      assert.equal(target.thread.chatGroupId, targetThreadId);
      const inherited = target.visibleTurnItems.filter((row) => row.visibility === "inherited");
      assert.deepEqual(
        inherited.filter((row) => row.item.runId === sourceRunId).map((row) => row.item.id),
        [
          TurnItemId.make("item-2"),
          ...(contextMode !== "final_messages" ? [TurnItemId.make("reply-0")] : []),
          ...(contextMode === "full" ? [TurnItemId.make("reasoning")] : []),
          ...(contextMode !== "final_messages"
            ? [
                TurnItemId.make("command-call"),
                TurnItemId.make("dynamic-call"),
                TurnItemId.make("file-edit"),
              ]
            : []),
          TurnItemId.make("reply-1"),
          TurnItemId.make("reply-2"),
        ],
      );
      if (contextMode === "without_tool_results") {
        const context = `${handoff.summaryText}\n${history}`;
        assert.include(context, "EXCLUDED_COMMENTARY");
        assert.include(context, "INCLUDED_COMMAND_INPUT");
        assert.include(context, "INCLUDED_TOOL_NAME");
        assert.include(context, "INCLUDED_TOOL_INPUT");
        assert.notInclude(context, "EXCLUDED_REASONING");
        for (const excluded of [
          "EXCLUDED_COMMAND_OUTPUT",
          "EXCLUDED_TOOL_OUTPUT",
          "EXCLUDED_SCREENSHOT",
          "EXCLUDED_DIFF",
          "EXCLUDED_OLD",
          "EXCLUDED_NEW",
        ]) {
          assert.notInclude(context, excluded);
          assert.notInclude(JSON.stringify(inherited), excluded);
        }
        const source = yield* orchestrator.getThreadProjection(sourceThreadId);
        assert.include(JSON.stringify(source.turnItems), "EXCLUDED_TOOL_OUTPUT");
      }
      const shell = yield* orchestrator.getThreadShell(targetThreadId);
      assert.equal(shell?.chatGroupId, targetThreadId);
      assert.equal(shell?.visibleItemCount, target.visibleTurnItems.length);
      const page = yield* orchestrator.getTimelinePage(targetThreadId, {
        view: "activity",
        limit: 100,
      });
      assert.deepEqual(
        page.items.filter((row) => row.visibility === "inherited").map((row) => row.item.id),
        inherited.map((row) => row.item.id),
      );
      if (contextMode === "without_tool_results") {
        assert.notInclude(JSON.stringify(page.items), "EXCLUDED_TOOL_OUTPUT");
        assert.notInclude(JSON.stringify(page.items), "EXCLUDED_COMMAND_OUTPUT");
        assert.notInclude(JSON.stringify(page.items), "EXCLUDED_DIFF");
        assert.notInclude(JSON.stringify(page.items), "EXCLUDED_REASONING");
      }
      if (contextMode !== "full" && status === "completed") {
        const localRun = target.runs[0]!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("target-completed"),
              type: "run.updated",
              threadId: targetThreadId,
              runId: localRun.id,
              occurredAt: now,
              payload: { ...localRun, status: "completed", completedAt: now },
            },
          ],
        });
        for (const [index, text] of ["EXCLUDED_FORK_COMMENTARY", "INCLUDED_FORK_FINAL"].entries()) {
          if (index === 1) {
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("target-work"),
                  type: "turn-item.updated",
                  threadId: targetThreadId,
                  runId: localRun.id,
                  occurredAt: now,
                  payload: {
                    ...baseItem,
                    threadId: targetThreadId,
                    runId: localRun.id,
                    id: TurnItemId.make("target-work"),
                    ordinal: 11,
                    type: "reasoning",
                    text: "EXCLUDED_FORK_REASONING",
                    streaming: false,
                  },
                },
              ],
            });
          }
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`target-reply-${index}`),
                type: "turn-item.updated",
                threadId: targetThreadId,
                runId: localRun.id,
                occurredAt: now,
                payload: {
                  ...baseItem,
                  threadId: targetThreadId,
                  runId: localRun.id,
                  id: TurnItemId.make(`target-reply-${index}`),
                  ordinal: 10 + index * 10,
                  type: "assistant_message",
                  messageId: MessageId.make(`target-reply-${index}`),
                  text,
                  streaming: false,
                },
              },
            ],
          });
        }
        const descendantThreadId = ThreadId.make("fork-of-fork");
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("fork-again"),
          sourceThreadId: targetThreadId,
          targetThreadId: descendantThreadId,
          sourcePoint: { type: "run", runId: localRun.id },
          contextMode,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("continue-again"),
          threadId: descendantThreadId,
          messageId: MessageId.make("continue-again"),
          text: "Continue again",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const descendant = yield* orchestrator.getThreadProjection(descendantThreadId);
        const descendantHistory = descendant.contextHandoffs[0]!.history!.messages.map(
          (message) => message.text,
        ).join("\n");
        assert.equal(descendant.thread.chatGroupId, targetThreadId);
        assert.include(descendantHistory, "INCLUDED_SOURCE_MARKER");
        assert.include(descendantHistory, "INCLUDED_HEADING_AND_TABLE");
        assert.include(descendantHistory, "INCLUDED_FINAL_REPLY");
        assert.include(descendantHistory, "INCLUDED_FORK_FINAL");
        if (contextMode === "final_messages") {
          assert.notInclude(descendantHistory, "EXCLUDED_COMMENTARY");
          assert.notInclude(descendantHistory, "EXCLUDED_FORK_COMMENTARY");
        } else {
          assert.include(descendantHistory, "EXCLUDED_COMMENTARY");
          assert.include(descendantHistory, "EXCLUDED_FORK_COMMENTARY");
          assert.include(descendantHistory, "INCLUDED_TOOL_INPUT");
          assert.notInclude(descendantHistory, "EXCLUDED_REASONING");
          assert.notInclude(descendantHistory, "EXCLUDED_FORK_REASONING");
          assert.notInclude(descendantHistory, "EXCLUDED_TOOL_OUTPUT");
        }
        assert.notInclude(descendantHistory, "EXCLUDED_LATER_MARKER");
        const descendantPage = yield* orchestrator.getTimelinePage(descendantThreadId, {
          view: "activity",
          limit: 100,
        });
        assert.deepEqual(descendantPage.items, descendant.visibleTurnItems);
        assert.equal(
          (yield* orchestrator.getThreadShell(descendantThreadId))?.visibleItemCount,
          descendantPage.totalItems,
        );
        assert.equal(
          (yield* orchestrator.getShellSnapshot()).threads.find(
            (thread) => thread.id === descendantThreadId,
          )?.visibleItemCount,
          descendantPage.totalItems,
        );
      }
    }).pipe(Effect.provide(layer)),
);

const writeParentRun = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  /** Preparing, failed, and interrupted runs asked for a new worktree. */
  readonly status:
    | "preparing"
    | "running"
    | "queued"
    | "completed"
    | "rolled_back"
    | "failed"
    | "interrupted";
  readonly text: string;
  /** A checkpointed run on a native provider thread, which `latest_stable` forks start from. */
  readonly stable?: boolean;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const { driver, instanceId, modelSelection } = forkCases[0]!;
    const messageId = MessageId.make(`${input.runId}:message`);
    const providerThreadId = input.stable
      ? ProviderThreadId.make(`${input.runId}:provider-thread`)
      : null;
    const setupUnfinished =
      input.status === "preparing" || input.status === "failed" || input.status === "interrupted";
    yield* eventSink.write({
      events: [
        ...(providerThreadId === null
          ? []
          : [
              {
                id: EventId.make(`${input.runId}:provider-thread`),
                type: "provider-thread.updated" as const,
                threadId: input.threadId,
                occurredAt: now,
                payload: {
                  id: providerThreadId,
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: null,
                  appThreadId: input.threadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver,
                    nativeId: `${input.runId}:native`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  status: "idle" as const,
                  firstRunOrdinal: input.ordinal,
                  lastRunOrdinal: input.ordinal,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                },
              },
            ]),
        {
          id: EventId.make(`${input.runId}:created`),
          type: "run.created",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.ordinal,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: messageId,
            rootNodeId: null,
            activeAttemptId: null,
            status: input.status,
            queuePosition: null,
            requestedAt: now,
            startedAt: setupUnfinished ? null : now,
            completedAt:
              input.status === "preparing" ||
              input.status === "running" ||
              input.status === "queued"
                ? null
                : now,
            checkpointId: input.stable ? CheckpointId.make(`${input.runId}:checkpoint`) : null,
            contextHandoffId: null,
            ...(setupUnfinished
              ? { workspacePreparation: { type: "worktree" as const, baseRef: "main" } }
              : {}),
          },
        },
        {
          id: EventId.make(`${input.runId}:item`),
          type: "turn-item.updated",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${input.runId}:item`),
            threadId: input.threadId,
            runId: input.runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: input.ordinal * 100,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            messageId,
            text: input.text,
            attachments: [],
          },
        },
      ],
    });
  });

it.effect("a fork that keeps snoozing stays snoozed through its first message", () => {
  const { instanceId, modelSelection, layer } = forkCases[0]!;
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const sourceThreadId = ThreadId.make("snoozed-routine");
    const targetThreadId = ThreadId.make("snoozed-routine-continued");
    const sourceRunId = RunId.make("snoozed-routine-run");
    const wakeAt = DateTime.add(now, { hours: 24 });
    const providerThreadId = ProviderThreadId.make("snoozed-routine-native-thread");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-snoozed-routine"),
      threadId: sourceThreadId,
      projectId: ProjectId.make("snoozed-routine-project"),
      title: "Routine",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      snoozedUntil: DateTime.formatIso(wakeAt),
      createdBy: "user",
      creationSource: "server",
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("snoozed-routine-provider-thread"),
          type: "provider-thread.updated",
          threadId: sourceThreadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver: forkCases[0]!.driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: sourceThreadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver: forkCases[0]!.driver,
              nativeId: "native-routine",
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make("snoozed-routine-run"),
          type: "run.created",
          threadId: sourceThreadId,
          runId: sourceRunId,
          occurredAt: now,
          payload: {
            id: sourceRunId,
            threadId: sourceThreadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make("snoozed-routine-message"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "failed",
            queuePosition: null,
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-snoozed-routine"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "run", runId: sourceRunId },
      keepSnoozed: true,
      createdBy: "system",
      creationSource: "server",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("continue-snoozed-routine"),
      threadId: targetThreadId,
      messageId: MessageId.make("continue-snoozed-routine"),
      text: "Continue",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      keepSnoozed: true,
      createdBy: "user",
      creationSource: "server",
    });
    const target = yield* orchestrator.getThreadProjection(targetThreadId);
    assert.deepEqual(target.thread.snoozedUntil, wakeAt);
  }).pipe(Effect.provide(layer));
});
