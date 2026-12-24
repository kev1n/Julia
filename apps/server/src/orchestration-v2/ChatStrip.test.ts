import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make(driver);
const modelSelection = { instanceId, model: "test-model" };

const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("Not used in strip tests"),
};

const testLayer = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "chat-strip" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { runEffectWorker: false },
    ),
  ),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
);

const createTab = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  input: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly chatGroupId?: ThreadId;
    readonly worktreePath?: string | null;
  },
) =>
  orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`create:${input.id}`),
    threadId: input.id,
    projectId: input.projectId,
    title: `Tab ${input.id}`,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath ?? "/tmp/strip-repo",
    ...(input.chatGroupId === undefined ? {} : { chatGroupId: input.chatGroupId }),
  });

const sendTo = (orchestrator: Orchestrator.OrchestratorV2["Service"], threadId: ThreadId) =>
  orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}`),
    text: "Work on it",
    attachments: [],
    modelSelection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });

it.layer(testLayer)("Orchestrator chat strip invariants", (it) => {
  it.effect(
    "cascades pin, reorder, unpin, snooze, unsnooze, settle, unsettle across the strip atomically",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("strip-lifecycle-project");
        const tab1 = ThreadId.make("strip-lifecycle-tab-1");
        const tab2 = ThreadId.make("strip-lifecycle-tab-2");
        const other = ThreadId.make("strip-lifecycle-other");
        yield* createTab(orchestrator, { id: tab1, projectId });
        yield* createTab(orchestrator, { id: tab2, projectId, chatGroupId: tab1 });
        yield* createTab(orchestrator, { id: other, projectId });

        const read = (id: ThreadId) =>
          orchestrator.getThreadProjection(id).pipe(Effect.map((p) => p.thread));

        // Pin + pin reorder + unpin
        yield* orchestrator.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("pin-1"),
          threadId: tab1,
          orderKey: "a0",
        });
        assert.isNotNull((yield* read(tab1)).pinnedAt);
        assert.isNotNull((yield* read(tab2)).pinnedAt);
        assert.equal((yield* read(tab2)).pinOrderKey, "a0");
        assert.isNull((yield* read(other)).pinnedAt ?? null);

        yield* orchestrator.dispatch({
          type: "thread.pin.reorder",
          commandId: CommandId.make("pin-reorder-1"),
          threadId: tab2,
          orderKey: "a5",
        });
        assert.equal((yield* read(tab1)).pinOrderKey, "a5");
        assert.equal((yield* read(tab2)).pinOrderKey, "a5");

        yield* orchestrator.dispatch({
          type: "thread.unpin",
          commandId: CommandId.make("unpin-1"),
          threadId: tab2,
        });
        assert.isNull((yield* read(tab1)).pinnedAt);
        assert.isNull((yield* read(tab2)).pinnedAt);

        // Active reorder
        yield* orchestrator.dispatch({
          type: "thread.active.reorder",
          commandId: CommandId.make("active-reorder-1"),
          threadId: tab1,
          orderKey: "b1",
        });
        assert.equal((yield* read(tab1)).activeOrderKey, "b1");
        assert.equal((yield* read(tab2)).activeOrderKey, "b1");
        assert.isNull((yield* read(other)).activeOrderKey ?? null);

        // Snooze + unsnooze
        const now = yield* DateTime.now;
        const wakeAt = DateTime.formatIso(DateTime.add(now, { hours: 2 }));
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("snooze-1"),
          threadId: tab1,
          snoozedUntil: wakeAt,
        });
        assert.isNotNull((yield* read(tab1)).snoozedUntil);
        assert.deepEqual((yield* read(tab2)).snoozedUntil, (yield* read(tab1)).snoozedUntil);
        assert.isNull((yield* read(other)).snoozedUntil ?? null);

        yield* orchestrator.dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make("unsnooze-1"),
          threadId: tab2,
          reason: "user",
        });
        assert.isNull((yield* read(tab1)).snoozedUntil ?? null);
        assert.isNull((yield* read(tab2)).snoozedUntil ?? null);

        // Settle + unsettle
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle-1"),
          threadId: tab1,
        });
        assert.equal((yield* read(tab1)).settledOverride, "settled");
        assert.equal((yield* read(tab2)).settledOverride, "settled");
        assert.isNull((yield* read(other)).settledOverride);

        yield* orchestrator.dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make("unsettle-1"),
          threadId: tab2,
          reason: "user",
        });
        assert.equal((yield* read(tab1)).settledOverride, "active");
        assert.equal((yield* read(tab2)).settledOverride, "active");
      }),
  );

  it.effect(
    "new tabs and tab forks inherit strip pin/order placement and wake settled/snoozed siblings",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectId = ProjectId.make("strip-inherit-project");
        const tab1 = ThreadId.make("strip-inherit-tab-1");
        const tab2 = ThreadId.make("strip-inherit-tab-2");
        const tab3 = ThreadId.make("strip-inherit-tab-3");
        const forkTab = ThreadId.make("strip-inherit-fork-tab");
        const now = yield* DateTime.now;

        yield* createTab(orchestrator, { id: tab1, projectId });
        yield* orchestrator.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("inherit-pin"),
          threadId: tab1,
          orderKey: "c0",
        });
        // Creating a new tab in a pinned strip inherits pinnedAt + pinOrderKey.
        yield* createTab(orchestrator, { id: tab2, projectId, chatGroupId: tab1 });
        const tab2Thread = (yield* orchestrator.getThreadProjection(tab2)).thread;
        assert.isNotNull(tab2Thread.pinnedAt);
        assert.equal(tab2Thread.pinOrderKey, "c0");

        // Record a completed run on tab1 so we can fork it into a tab.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("inherit-seed-msg"),
          threadId: tab1,
          messageId: MessageId.make("inherit-msg"),
          text: "First message",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const seededRun = (yield* orchestrator.getThreadProjection(tab1)).runs[0]!;
        yield* eventSink.write({
          commandId: CommandId.make("inherit-complete-run"),
          events: [
            {
              id: EventId.make("inherit-run-completed"),
              type: "run.updated",
              threadId: tab1,
              runId: seededRun.id,
              occurredAt: now,
              payload: { ...seededRun, status: "completed", startedAt: now, completedAt: now },
            },
          ],
        });

        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("inherit-fork"),
          sourceThreadId: tab1,
          targetThreadId: forkTab,
          sourcePoint: { type: "run", runId: seededRun.id },
          destination: "tab",
          createdBy: "user",
          creationSource: "web",
        });
        const forkedThread = (yield* orchestrator.getThreadProjection(forkTab)).thread;
        assert.equal(forkedThread.chatGroupId, tab1);
        assert.isNotNull(forkedThread.pinnedAt);
        assert.equal(forkedThread.pinOrderKey, "c0");

        // Settling the strip then adding a new tab wakes all siblings cleanly.
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("inherit-settle"),
          threadId: tab1,
        });
        assert.equal(
          (yield* orchestrator.getThreadProjection(tab1)).thread.settledOverride,
          "settled",
        );
        assert.equal(
          (yield* orchestrator.getThreadProjection(tab2)).thread.settledOverride,
          "settled",
        );

        yield* createTab(orchestrator, { id: tab3, projectId, chatGroupId: tab1 });
        assert.equal(
          (yield* orchestrator.getThreadProjection(tab1)).thread.settledOverride,
          "active",
        );
        assert.equal(
          (yield* orchestrator.getThreadProjection(tab2)).thread.settledOverride,
          "active",
        );
        assert.isNull((yield* orchestrator.getThreadProjection(tab3)).thread.settledOverride);
      }),
  );

  it.effect(
    "persists tabClosedAt without changing updatedAt, and reopens + wakes siblings on message.dispatch",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("strip-close-project");
        const tab1 = ThreadId.make("strip-close-tab-1");
        const tab2 = ThreadId.make("strip-close-tab-2");
        yield* createTab(orchestrator, { id: tab1, projectId });
        yield* createTab(orchestrator, { id: tab2, projectId, chatGroupId: tab1 });

        const beforeClose = (yield* orchestrator.getThreadProjection(tab2)).thread;
        const closedAt = DateTime.formatIso(yield* DateTime.now);
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("close-tab-2"),
          threadId: tab2,
          tabClosedAt: closedAt,
        });
        const afterClose = (yield* orchestrator.getThreadProjection(tab2)).thread;
        assert.isNotNull(afterClose.tabClosedAt);
        assert.deepEqual(afterClose.updatedAt, beforeClose.updatedAt);
        const shellAfterClose = yield* orchestrator.getThreadShell(tab2);
        assert.isNotNull(shellAfterClose?.tabClosedAt);

        // Settle strip, then send a message to the closed tab2 -> reopens tab2 and wakes tab1.
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("close-strip-settle"),
          threadId: tab1,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("close-strip-send"),
          threadId: tab2,
          messageId: MessageId.make("close-strip-msg"),
          text: "Wake up",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const tab2AfterSend = (yield* orchestrator.getThreadProjection(tab2)).thread;
        const tab1AfterSend = (yield* orchestrator.getThreadProjection(tab1)).thread;
        assert.isNull(tab2AfterSend.tabClosedAt ?? null);
        assert.isNull(tab2AfterSend.settledOverride);
        assert.equal(tab1AfterSend.settledOverride, "active");
      }),
  );

  it.effect("refuses settling a strip atomically when any sibling tab is busy", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("strip-busy-project");
      const tab1 = ThreadId.make("strip-busy-tab-1");
      const tab2 = ThreadId.make("strip-busy-tab-2");
      yield* createTab(orchestrator, { id: tab1, projectId });
      yield* createTab(orchestrator, { id: tab2, projectId, chatGroupId: tab1 });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("busy-tab-2-send"),
        threadId: tab2,
        messageId: MessageId.make("busy-tab-2-msg"),
        text: "Still working",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const exit = yield* orchestrator
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make("busy-strip-settle"),
          threadId: tab1,
        })
        .pipe(Effect.exit);
      assert.equal(exit._tag, "Failure");
      // Neither tab is half-settled.
      assert.isNull((yield* orchestrator.getThreadProjection(tab1)).thread.settledOverride);
      assert.isNull((yield* orchestrator.getThreadProjection(tab2)).thread.settledOverride);
    }),
  );

  it.effect("names every tab of a chat that has several, closed ones too, last used first", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("strip-names-project");
      const tab1 = ThreadId.make("strip-names-tab-1");
      const tab2 = ThreadId.make("strip-names-tab-2");
      const other = ThreadId.make("strip-names-other");
      yield* createTab(orchestrator, { id: tab1, projectId });
      yield* createTab(orchestrator, { id: tab2, projectId, chatGroupId: tab1 });
      yield* createTab(orchestrator, { id: other, projectId });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("names-close-tab-1"),
        threadId: tab1,
        tabClosedAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* TestClock.adjust("1 minute");
      yield* sendTo(orchestrator, tab2);

      const tabs = yield* threads.getChatTabs({ id: tab1, projectId });
      assert.deepEqual(
        tabs.map((tab) => [tab.title, tab.tabClosedAt != null]),
        [
          [`Tab ${tab2}`, false],
          [`Tab ${tab1}`, true],
        ],
      );
      assert.deepEqual(yield* threads.getChatTabs({ id: other, projectId }), []);
    }),
  );

  it.effect("refuses an agent's settle of its own thread at once while another tab is busy", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("strip-own-settle-project");
      const own = ThreadId.make("strip-own-settle-tab-1");
      const busy = ThreadId.make("strip-own-settle-tab-2");
      yield* createTab(orchestrator, { id: own, projectId });
      yield* createTab(orchestrator, { id: busy, projectId, chatGroupId: own });
      yield* sendTo(orchestrator, own);
      yield* sendTo(orchestrator, busy);
      const settle = (attempt: string) =>
        threads.closeThread({
          action: "settle",
          threadId: own,
          commandId: CommandId.make(`own-settle-${attempt}`),
          byOwnAgent: true,
        });

      const refused = yield* settle("while-busy").pipe(Effect.flip);
      assert.include(String("cause" in refused ? refused.cause : refused), `"Tab ${busy}"`);
      assert.isNull((yield* orchestrator.getThreadProjection(own)).thread.settleAfterRunId ?? null);

      // With the other tab done, the settle waits for this turn's end as before.
      const run = (yield* orchestrator.getThreadProjection(busy)).runs[0]!;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        commandId: CommandId.make("own-settle-other-done"),
        events: [
          {
            id: EventId.make("own-settle-other-done"),
            type: "run.updated",
            threadId: busy,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      assert.deepEqual(yield* settle("after"), { settlesWhenTurnEnds: true });
    }),
  );
});
