import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { limitIsOver } from "./limitFailoverReturn.ts";

const NOW = Date.parse("2026-12-22T18:00:00Z");
const MINUTE = 60_000;
const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

const OPUS: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "high" }],
};
const ASTRA: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.3-astra",
  options: [{ id: "reasoningEffort", value: "high" }],
};

const week = (usedPercent: number, resetsAt = NOW + 60 * MINUTE): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  resetsAt: iso(resetsAt),
});

function account(
  { instanceId, model, options }: ModelSelection,
  usageLimits: ServerProvider["usageLimits"],
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: iso(NOW),
    models: [
      {
        slug: model,
        name: model,
        isCustom: false,
        capabilities: {
          optionDescriptors: options!.map(({ id }) => ({
            id,
            label: id,
            type: "select" as const,
            options: [{ id: "high", label: "High" }],
          })),
        },
      },
    ],
    slashCommands: [],
    skills: [],
    ...(usageLimits === undefined ? {} : { usageLimits }),
  };
}

describe("limitIsOver", () => {
  const later = iso(NOW + MINUTE);
  const poolReadAt = (
    checkedAt: string,
    ...accounts: ReadonlyArray<ReadonlyArray<ServerProviderUsageWindow>>
  ) => ({
    checkedAt: later,
    windows: [],
    pool: {
      sourceId: UsageLimitSourceId.make("hub"),
      accounts: accounts.map((windows, index) => ({ id: `account-${index}`, checkedAt, windows })),
    },
  });
  const pool = (...accounts: ReadonlyArray<ReadonlyArray<ServerProviderUsageWindow>>) =>
    poolReadAt(later, ...accounts);
  const cooldown: ServerProviderUsageWindow = {
    id: "hub_cooldown:model:claude-opus-5-6",
    kind: "other",
    label: "Routing cooldown",
    usedPercent: 100,
    resetsAt: iso(NOW + 30 * MINUTE),
    modelScope: "claude-opus-5-6",
  };

  it.each<[string, ServerProvider["usageLimits"], boolean]>([
    ["room again", { checkedAt: later, windows: [week(40)] }, true],
    ["a reading from before the move", { checkedAt: iso(NOW - 1), windows: [week(40)] }, false],
    // The window may have reset by now, but no reading has shown it yet.
    [
      "a reset nobody has read yet",
      { checkedAt: later, windows: [week(100, NOW + 2 * MINUTE)] },
      false,
    ],
    ["too little to work with", { checkedAt: later, windows: [week(93)] }, false],
    ["no usage reported", undefined, false],
    [
      "an unreadable hub",
      { ...pool([week(0)]), unavailable: { reason: "probeFailed", message: "down" } },
      false,
    ],
    ["every pooled account still cooling down", pool([week(10), cooldown], [week(100)]), false],
    // The hub answered just now, but its last word on the account is from before the move.
    [
      "an old reading behind a fresh hub",
      poolReadAt(iso(NOW - MINUTE), [week(100, NOW + MINUTE / 2)]),
      false,
    ],
    ["one pooled account back", pool([week(10), cooldown], [week(20)]), true],
  ])("%s: %s", (_name, usage, expected) => {
    assert.equal(limitIsOver(OPUS, [account(OPUS, usage)], NOW), expected);
  });
});

/**
 * A Claude thread hits its limit, the sweep continues it on Codex, and that turn completes. Then
 * `change` happens, Claude's usage recovers and the sweep runs again. `duringSweep` runs after the
 * sweep has read the tab and before it takes the tab's lock. With `duringTurn`, only that happens,
 * while the first Codex turn still runs.
 */
const afterRecovery = Effect.fn("afterRecovery")(function* (
  change: (tab: Tab) => Effect.Effect<unknown>,
  duringSweep: (tab: Tab) => Effect.Effect<unknown> = () => Effect.void,
  duringTurn?: (tab: Tab) => Effect.Effect<unknown>,
) {
  yield* TestClock.setTime(NOW);
  const cwd = yield* checkpointWorkspace("limit-failover-return");
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  const adapter = (selection: ModelSelection, capabilities: OrchestrationV2ProviderCapabilities) =>
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: selection.instanceId,
      driver: ProviderDriverKind.make(selection.instanceId),
      model: selection.model,
      cwd,
      capabilities,
      turns,
    });
  let claudeUsed = 100;
  let onRead: Effect.Effect<void> = Effect.void;
  const providers = Layer.effect(
    ProviderRegistry,
    Effect.map(ProviderRegistry, (registry) => ({
      ...registry,
      getProviders: Effect.gen(function* () {
        yield* onRead;
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        return [
          account(OPUS, { checkedAt, windows: [week(claudeUsed)] }),
          account(ASTRA, { checkedAt, windows: [week(0)] }),
        ];
      }),
    })),
  ).pipe(Layer.provide(ProviderRegistryMock.layer()));
  let sweep: Effect.Effect<void> = Effect.void;
  const layerTest = UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.succeed(Scheduler.Scheduler, {
        register: <E, R>(_name: string, work: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<R>();
            sweep = work.pipe(Effect.provideContext(context), Effect.orDie);
          }),
      }),
    ),
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "t3-limit-failover-return-",
        name: "limit-failover-return",
        adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
          adapter(OPUS, ClaudeProviderCapabilities),
          adapter(ASTRA, CodexProviderCapabilities),
        ]),
        providerRegistry: providers,
        settings: { limitFailoverModelSelections: [OPUS, ASTRA] },
      }),
    ),
  );

  return yield* Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const sink = yield* EventSink.EventSinkV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const sourceId = ThreadId.make("thread:limited");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId: sourceId,
      projectId: ProjectId.make("project:limit-return"),
      title: "Fix the sync",
      modelSelection: OPUS,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("ask"),
      threadId: sourceId,
      messageId: MessageId.make("message:ask"),
      text: "Fix the sync",
      attachments: [],
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });
    const limited = (yield* orchestrator.getThreadProjection(sourceId)).runs[0]!;
    const failedAt = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("limited:run"),
          type: "run.updated",
          threadId: sourceId,
          occurredAt: failedAt,
          payload: { ...limited, status: "failed", completedAt: failedAt },
        },
        {
          id: EventId.make("limited:error"),
          type: "turn-item.updated",
          threadId: sourceId,
          occurredAt: failedAt,
          payload: {
            id: TurnItemId.make("limited:error"),
            type: "error",
            threadId: sourceId,
            runId: limited.id,
            nodeId: limited.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "failed",
            title: "Usage limit reached",
            startedAt: failedAt,
            completedAt: failedAt,
            updatedAt: failedAt,
            failure: {
              class: "usage_limit",
              message: "Claude usage limit reached.",
              code: null,
              retryable: null,
              resetAt: iso(NOW + 60 * MINUTE),
            },
          },
        },
      ],
    });
    yield* sweep;
    const tabId = (yield* orchestrator.getThreadProjection(sourceId)).thread.limitRecovery!
      .continuedIn!;
    const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
      sink
        .latestSequence()
        .pipe(
          Effect.flatMap((afterSequence) =>
            orchestrator
              .streamDomainEventsFrom(afterSequence)
              .pipe(Stream.filter(predicate), Stream.take(1), Stream.runDrain, Effect.forkScoped),
          ),
        );
    const running = yield* watch(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
    );
    yield* worker.drain();
    yield* Fiber.join(running);
    const tab: Tab = {
      id: tabId,
      read: orchestrator.getThreadProjection(tabId).pipe(Effect.orDie),
      dispatch: (command) => Effect.orDie(orchestrator.dispatch(command)),
      write: (events) => Effect.orDie(sink.write({ events })),
      switchFailoverOff: Effect.orDie(
        settings.updateSettings({ continueLimitedThreadsElsewhere: false }),
      ),
    };
    if (duringTurn !== undefined) {
      yield* duringTurn(tab);
      return (yield* tab.read).thread;
    }
    const [turn] = turns;
    const providerTurn = (yield* orchestrator.getThreadProjection(tabId)).providerTurns[0]!;
    const completed = yield* watch(
      (event) =>
        event.type === "run.updated" &&
        event.threadId === tabId &&
        event.payload.status === "completed",
    );
    const driver = ProviderDriverKind.make("codex");
    yield* Effect.forEach(
      [
        {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...providerTurn, status: "completed", completedAt: failedAt },
        },
        {
          type: "turn.terminal",
          driver,
          providerThreadId: providerTurn.providerThreadId,
          providerTurnId: providerTurn.id,
          runOrdinal: turn!.turn.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        },
      ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
      (event) => Queue.offer(turn!.events, event),
      { discard: true },
    );
    yield* worker.drain();
    yield* Fiber.join(completed);
    yield* worker.drain();

    yield* TestClock.adjust("5 minutes");
    yield* sweep;
    // Claude is still limited, so nothing moves.
    assert.deepEqual((yield* tab.read).thread.modelSelection, ASTRA);

    yield* change(tab);
    // One turn is all the failover started; whatever comes back must not start another.
    const before = yield* tab.read;
    claudeUsed = 0;
    onRead = Effect.suspend(() => {
      onRead = Effect.void;
      return Effect.asVoid(duringSweep(tab));
    });
    yield* TestClock.adjust("11 minutes");
    yield* sweep;
    yield* worker.drain();
    const after = yield* tab.read;
    assert.lengthOf(turns, 1);
    assert.deepEqual(
      after.runs.map((run) => [run.id, run.status]),
      before.runs.map((run) => [run.id, run.status]),
    );
    assert.lengthOf(after.messages, before.messages.length);
    const settledAt = yield* sink.latestSequence();
    yield* TestClock.adjust("11 minutes");
    yield* sweep;
    // A later sweep repeats nothing.
    assert.equal(yield* sink.latestSequence(), settledAt);
    return after.thread;
  }).pipe(Effect.provide(layerTest));
});

interface Tab {
  readonly id: ThreadId;
  readonly read: Effect.Effect<
    Effect.Success<ReturnType<Orchestrator.OrchestratorV2["Service"]["getThreadProjection"]>>
  >;
  readonly dispatch: (
    command: Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  ) => Effect.Effect<unknown>;
  readonly write: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => Effect.Effect<unknown>;
  readonly switchFailoverOff: Effect.Effect<unknown>;
}

const pick = (tab: Tab) =>
  tab.dispatch({
    type: "thread.model-selection.set",
    commandId: CommandId.make("pick"),
    threadId: tab.id,
    modelSelection: ASTRA,
  });

/** A second run on the tab, as its last or as one still waiting. */
const secondRun = (overrides: Partial<{ status: "queued" | "failed"; model: string }>) =>
  Effect.fnUntraced(function* (tab: Tab) {
    const run = (yield* tab.read).runs[0]!;
    const now = yield* DateTime.now;
    const { status = "completed", model = ASTRA.model } = overrides;
    yield* tab.write([
      {
        id: EventId.make("second:run"),
        type: "run.created",
        threadId: tab.id,
        occurredAt: now,
        payload: {
          ...run,
          id: RunId.make("run:second"),
          ordinal: 2,
          userMessageId: MessageId.make("message:second"),
          modelSelection: { ...ASTRA, model },
          status,
          requestedAt: now,
          startedAt: status === "queued" ? null : now,
          completedAt: status === "queued" ? null : now,
          ...(status === "queued" ? { queuePosition: 1, queueHeld: true } : {}),
        },
      },
    ]);
  });

describe("returnTabsToClaude", () => {
  it.effect("sends an untouched tab back to its Claude selection without starting anything", () =>
    Effect.gen(function* () {
      const thread = yield* afterRecovery(() => Effect.void);
      assert.deepEqual(thread.modelSelection, OPUS);
      assert.equal(thread.providerInstanceId, OPUS.instanceId);
      assert.isUndefined(thread.limitReturnTo);
    }),
  );

  it.effect.each<{
    readonly name: string;
    readonly change?: (tab: Tab) => Effect.Effect<unknown>;
    readonly duringSweep?: (tab: Tab) => Effect.Effect<unknown>;
  }>([
    { name: "someone picked the same model for it", change: pick },
    { name: "someone picks a model while the sweep runs", duringSweep: pick },
    {
      name: "a message was once sent on another model",
      change: secondRun({ model: "gpt-6.2-sol" }),
    },
    { name: "a held message waits", change: secondRun({ status: "queued" }) },
    { name: "its last turn failed", change: secondRun({ status: "failed" }) },
    {
      // T3 keeps the session for a background command or an agent's dev server.
      name: "its Codex session is still open",
      change: Effect.fnUntraced(function* (tab) {
        const [session] = (yield* tab.read).providerSessions;
        const now = yield* DateTime.now;
        yield* tab.write([
          {
            id: EventId.make("session"),
            type: "provider-session.attached",
            threadId: tab.id,
            occurredAt: now,
            payload: { ...session!, status: "ready", updatedAt: now },
          },
        ]);
      }),
    },
    {
      name: "a question waits for an answer",
      change: Effect.fnUntraced(function* (tab) {
        const [run] = (yield* tab.read).runs;
        const now = yield* DateTime.now;
        yield* tab.write([
          {
            id: EventId.make("question"),
            type: "runtime-request.updated",
            threadId: tab.id,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make("question"),
              nodeId: run!.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: now,
              resolvedAt: null,
            },
          },
        ]);
      }),
    },
    {
      // A Team-only machine: whatever moved before the switch went off stays put too.
      name: "failover is switched off",
      change: (tab) => tab.switchFailoverOff,
    },
  ])("leaves the tab on Codex when $name", ({ change, duringSweep }) =>
    Effect.gen(function* () {
      const thread = yield* afterRecovery(change ?? (() => Effect.void), duringSweep);
      assert.deepEqual(thread.modelSelection, ASTRA);
    }),
  );

  it.effect("forgets the way back when its running turn restarts on another model", () =>
    Effect.gen(function* () {
      const thread = yield* afterRecovery(
        () => Effect.void,
        undefined,
        (tab) =>
          Effect.gen(function* () {
            const before = yield* tab.read;
            assert.deepEqual(before.thread.limitReturnTo, OPUS);
            yield* tab.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("restart"),
              threadId: tab.id,
              messageId: MessageId.make("message:restart"),
              text: "Use the other model",
              attachments: [],
              modelSelection: { ...ASTRA, model: "gpt-6.2-sol" },
              dispatchMode: { type: "restart_active", targetRunId: before.runs[0]!.id },
              createdBy: "user",
              creationSource: "web",
            });
          }),
      );
      assert.equal(thread.modelSelection.model, "gpt-6.2-sol");
      assert.isUndefined(thread.limitReturnTo);
    }),
  );
});
