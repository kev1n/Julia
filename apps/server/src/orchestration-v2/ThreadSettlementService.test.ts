import { assert, describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const NOW = "2026-06-10T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const DAY_MS = 24 * 60 * 60 * 1_000;
const PROJECT_ID = ProjectId.make("project-1");

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("threadHasQueuedTurnStart", () => {
  it("holds a fresh unadopted user message inside the grace window only", () => {
    const fresh = shell({ latestUserMessageAt: at(-1_000) });
    expect(ThreadSettlementService.threadHasQueuedTurnStart(fresh, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({
          latestUserMessageAt: at(-1_000),
          latestRunId: "run-1" as never,
          latestRunRequestedAt: at(-500),
        }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(-ThreadSettlementService.QUEUED_TURN_START_GRACE_MS - 1) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(ThreadSettlementService.QUEUED_TURN_START_GRACE_MS + 1) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.threadHasQueuedTurnStart(
        shell({ latestUserMessageAt: at(-1_000), status: "failed" }),
        NOW_MS,
      ),
    ).toBe(false);
  });
});

interface HarnessOptions {
  readonly existingWorktreePaths?: ReadonlyArray<string>;
  readonly onExists?: (path: string) => Effect.Effect<void>;
  readonly onScriptRun?: (
    input: ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput,
  ) => Effect.Effect<ProjectSetupScriptRunner.ProjectSetupScriptRunnerResult | void>;
  readonly onCloseIdle?: () => Effect.Effect<void>;
  readonly currentThreads?: ReadonlyArray<OrchestrationV2AppThread>;
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly projections?: ProjectionStore.ProjectionStoreV2Shape;
}

function makeProject(id: ProjectId = PROJECT_ID): OrchestrationProjectShell {
  return {
    id,
    title: `Project ${id}`,
    workspaceRoot: "/workspace/project",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: NOW,
  };
}

const makeHarness = Effect.fn("makeThreadSettlementHarness")(function* (options: HarnessOptions) {
  // Replay covers events published before the service subscribes.
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>({ replay: 16 });
  const closedIdle = yield* Queue.unbounded<{ readonly threadId: string }>();
  const scriptRuns =
    yield* Queue.unbounded<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput>();

  const layerDependencies = Layer.mergeAll(
    PendingSettleScripts.layer,
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: (projectId) =>
        Effect.succeed(
          Option.fromNullishOr(options.projects?.find((project) => project.id === projectId)),
        ),
    }),
    ServerSettings.ServerSettingsService.layerTest(),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      ...options.projections,
      getThread: (threadId) => {
        if (options.projections) return options.projections.getThread(threadId);
        const thread = options.currentThreads?.find((candidate) => candidate.id === threadId);
        return thread
          ? Effect.succeed(thread)
          : Effect.die(new Error(`Unexpected thread read: ${threadId}`));
      },
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromPubSub(domainEvents),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      closeOnSettle: (input) =>
        Queue.offer(closedIdle, input).pipe(Effect.andThen(options.onCloseIdle?.() ?? Effect.void)),
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
      runForThread: (input) =>
        Queue.offer(scriptRuns, input).pipe(
          Effect.andThen(options.onScriptRun?.(input) ?? Effect.void),
          Effect.map((result) => result ?? ({ status: "no-script" } as const)),
        ),
    }),
    FileSystem.layerNoop({
      exists: (path) =>
        (options.onExists?.(path) ?? Effect.void).pipe(
          Effect.as(options.existingWorktreePaths?.includes(path) ?? false),
        ),
    }),
  ).pipe(
    // Reuse the test's database, so what a harness stores outlives it as across a restart.
    Layer.provideMerge(
      Layer.unwrap(
        Effect.serviceOption(SqlClient.SqlClient).pipe(
          Effect.map(
            Option.match({
              onNone: () => SqlitePersistence.layerMemory,
              onSome: (sql) => Layer.succeed(SqlClient.SqlClient, sql),
            }),
          ),
        ),
      ),
    ),
  );

  return {
    closedIdle,
    scriptRuns,
    publishEvent: (event: OrchestrationV2DomainEvent) => PubSub.publish(domainEvents, event),
    layer: Layer.effect(
      ThreadSettlementService.ThreadSettlementServiceV2,
      ThreadSettlementService.make,
    ).pipe(Layer.provideMerge(layerDependencies)),
  };
});

const projectionStoreSql = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const teardownProject = {
  ...makeProject(),
  scripts: [
    {
      id: "teardown",
      name: "Teardown",
      command: "node teardown.cjs",
      icon: "configure",
      runOnWorktreeCreate: false,
      runOnSettle: true,
    },
  ],
} as const satisfies OrchestrationProjectShell;

describe("ThreadSettlementServiceV2 terminals", () => {
  const appThread = (
    id: string,
    settledOverride: OrchestrationV2AppThread["settledOverride"],
    worktreePath: string | null = null,
  ): OrchestrationV2AppThread => {
    const threadId = ThreadId.make(id);
    return {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: PROJECT_ID,
      title: id,
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: DateTime.makeUnsafe(NOW),
      updatedAt: DateTime.makeUnsafe(NOW),
      archivedAt: null,
      settledOverride,
      settledAt: settledOverride === "settled" ? DateTime.makeUnsafe(NOW) : null,
      lastVisitedAt: null,
      deletedAt: null,
    };
  };
  const settledEvent = (thread: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
    type: "thread.settled",
    id: EventId.make(`event:settled:${thread.id}`),
    threadId: thread.id,
    occurredAt: DateTime.makeUnsafe(NOW),
    payload: thread,
  });

  it.effect("closes the thread's idle terminals when it settles", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const thread = appThread("settled-thread", "settled");
        const fixture = yield* makeHarness({
          currentThreads: [thread],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* service.start();
          yield* fixture.publishEvent(settledEvent(thread));
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: thread.id });
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect.each(["re-engaged"] as const)(
    "skips settlement actions for a thread %s before the event ran",
    (state) =>
      Effect.scoped(
        Effect.gen(function* () {
          const settled = appThread("stale-thread", "settled", "/worktrees/stale");
          const current =
            state === "re-engaged"
              ? { ...settled, settledOverride: "active" as const }
              : { ...settled, deletedAt: DateTime.makeUnsafe(NOW) };
          const marker = appThread("marker-thread", "settled", "/worktrees/marker");
          const fixture = yield* makeHarness({
            currentThreads: [current, marker],
            existingWorktreePaths: ["/worktrees/stale", "/worktrees/marker"],
          });

          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
            yield* service.start();
            yield* fixture.publishEvent(settledEvent(settled));
            yield* fixture.publishEvent(settledEvent(marker));
            assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: marker.id });
            assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, marker.id);
          }).pipe(Effect.provide(fixture.layer));
        }),
      ),
  );

  it.effect("runs the settle script in the thread's own worktree", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const warnings: string[] = [];
        const logger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn") warnings.push(JSON.stringify(message));
        });
        const shared = appThread("shared-checkout-thread", "settled");
        const missing = appThread("removed-worktree-thread", "settled", "/worktrees/removed");
        const worktree = appThread("worktree-thread", "settled", "/worktrees/thread");
        const scriptless = makeProject(ProjectId.make("scriptless-project"));
        const missingScriptless = {
          ...appThread("removed-worktree-scriptless-thread", "settled", "/worktrees/scriptless"),
          projectId: scriptless.id,
        };
        const teardown = {
          id: "teardown",
          name: "Teardown",
          command: "docker compose down",
          icon: "configure",
          runOnWorktreeCreate: false,
          runOnSettle: true,
        } as const;
        const fixture = yield* makeHarness({
          projects: [{ ...makeProject(), scripts: [teardown] }, scriptless],
          currentThreads: [shared, missing, missingScriptless, worktree],
          existingWorktreePaths: ["/worktrees/thread"],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* service.start();
          yield* fixture.publishEvent(settledEvent(shared));
          yield* fixture.publishEvent(settledEvent(missing));
          yield* fixture.publishEvent(settledEvent(missingScriptless));
          yield* fixture.publishEvent(settledEvent(worktree));
          const run = yield* Queue.take(fixture.scriptRuns);
          assert.strictEqual(run.threadId, worktree.id);
          assert.strictEqual(run.worktreePath, "/worktrees/thread");
          assert.strictEqual(run.trigger, "settle");
          // A removed worktree skips a configured settle script; the log is its only trace.
          assert.strictEqual(warnings.length, 1);
          assert.include(warnings[0], missing.id);
          assert.include(warnings[0], "/worktrees/removed");
        }).pipe(
          Effect.provide(
            fixture.layer.pipe(
              Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
            ),
          ),
        );
      }),
    ),
  );

  it.effect("skips the settle script for a subagent in its parent's worktree", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const parent = appThread("subagent-parent", "settled", "/worktrees/parent");
        const subagent = (id: string, worktreePath: string) => ({
          ...appThread(id, "settled", worktreePath),
          lineage: {
            parentThreadId: parent.id,
            relationshipToParent: "subagent" as const,
            rootThreadId: parent.id,
          },
        });
        const shared = subagent("subagent-shared", "/worktrees/parent");
        const own = subagent("subagent-own", "/worktrees/own");
        const fixture = yield* makeHarness({
          currentThreads: [parent, shared, own],
          existingWorktreePaths: ["/worktrees/parent", "/worktrees/own"],
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* service.start();
          // Events run in order, so the first run belongs to the second event
          // only if the shared-worktree child was skipped. Both still close.
          yield* fixture.publishEvent(settledEvent(shared));
          yield* fixture.publishEvent(settledEvent(own));
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: shared.id });
          assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: own.id });
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, own.id);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("runs one settle script at a time", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const first = appThread("first-thread", "settled", "/worktrees/first");
        const second = appThread("second-thread", "settled", "/worktrees/second");
        const marker = appThread("marker-thread", "settled");
        const firstFinished = yield* Deferred.make<void>();
        const fixture = yield* makeHarness({
          currentThreads: [first, second, marker],
          existingWorktreePaths: ["/worktrees/first", "/worktrees/second"],
          onScriptRun: (input) =>
            Effect.succeed({
              status: "started",
              scriptId: "clean",
              scriptName: "Clean",
              scriptCommand: "clean",
              terminalId: `settle-${input.threadId}`,
              cwd: input.worktreePath,
              async: true,
              completion: (input.threadId === first.id
                ? Deferred.await(firstFinished)
                : Effect.void
              ).pipe(Effect.as({ exitCode: 0, durationMs: 0 })),
            } as const),
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          yield* service.start();
          yield* fixture.publishEvent(settledEvent(first));
          yield* fixture.publishEvent(settledEvent(second));
          yield* fixture.publishEvent(settledEvent(marker));
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, first.id);
          // Events run in order, so the second thread's settlement was handled before the marker's.
          for (const thread of [first, second, marker]) {
            assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: thread.id });
          }
          // A long first script keeps the slot, and storage cleanup still sees the queued thread.
          yield* TestClock.adjust("4 minutes");
          assert.strictEqual(yield* Queue.size(fixture.scriptRuns), 0);
          const pending = yield* PendingSettleScripts.PendingSettleScripts;
          assert.isTrue(pending.has(second.id));
          // A script that never finishes stops holding back the queue after five minutes.
          yield* TestClock.adjust("2 minutes");
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, second.id);
          yield* Deferred.succeed(firstFinished, undefined);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("runs a queued teardown after the server restarts", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const first = appThread("first-teardown", "settled", "/worktrees/first");
      const second = appThread("second-teardown", "settled", "/worktrees/second");
      const marker = appThread("settlement-marker", "settled");
      // Created already settled, as an imported agent session is, so it never queued a script.
      const imported = appThread("imported-session", "settled", "/worktrees/imported");
      for (const thread of [first, second, marker, imported]) {
        yield* projections.apply({
          type: "thread.created",
          id: EventId.make(`create:${thread.id}`),
          threadId: thread.id,
          occurredAt: thread.createdAt,
          payload:
            thread === imported ? thread : { ...thread, settledOverride: null, settledAt: null },
        });
      }
      const finishFirst = yield* Deferred.make<void>();
      const resourceRunning = yield* Ref.make(true);
      const options = {
        projects: [teardownProject],
        existingWorktreePaths: ["/worktrees/first", "/worktrees/second", "/worktrees/imported"],
        projections,
        onScriptRun: (input) =>
          Effect.succeed({
            status: "started",
            scriptId: "teardown",
            scriptName: "Teardown",
            scriptCommand: "node teardown.cjs",
            terminalId: `teardown:${input.threadId}`,
            cwd: input.worktreePath,
            async: true,
            completion: (input.threadId === first.id
              ? Deferred.await(finishFirst)
              : Ref.set(resourceRunning, false)
            ).pipe(Effect.as({ exitCode: 0, durationMs: 0 })),
          }),
      } satisfies HarnessOptions;
      const beforeRestart = yield* makeHarness(options);
      yield* Effect.gen(function* () {
        const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
        yield* service.start();
        for (const thread of [first, second, marker]) {
          const event = settledEvent(thread);
          yield* projections.apply(event);
          yield* beforeRestart.publishEvent(event);
        }
        for (const thread of [first, second, marker]) {
          assert.equal((yield* Queue.take(beforeRestart.closedIdle)).threadId, thread.id);
        }
        assert.equal((yield* Queue.take(beforeRestart.scriptRuns)).threadId, first.id);
        assert.isTrue((yield* PendingSettleScripts.PendingSettleScripts).has(second.id));
      }).pipe(Effect.provide(beforeRestart.layer), Effect.scoped);
      yield* Deferred.succeed(finishFirst, undefined);

      const afterRestart = yield* makeHarness(options);
      yield* Effect.gen(function* () {
        const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
        yield* service.start();
        yield* TestClock.adjust("0 seconds");
        assert.equal((yield* projections.getThread(second.id)).settledOverride, "settled");
        assert.isFalse(yield* Ref.get(resourceRunning));
        assert.deepEqual(
          (yield* Queue.takeAll(afterRestart.scriptRuns)).map((run) => run.threadId),
          [second.id],
        );
      }).pipe(Effect.provide(afterRestart.layer), Effect.scoped);
    }).pipe(Effect.provide(projectionStoreSql)),
  );

  it.effect("releases a settle script that fails to start", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const failing = appThread("failing-start-thread", "settled", "/worktrees/failing");
        const next = appThread("next-thread", "settled", "/worktrees/next");
        const fixture = yield* makeHarness({
          currentThreads: [failing, next],
          existingWorktreePaths: ["/worktrees/failing", "/worktrees/next"],
          onScriptRun: (input) =>
            input.threadId === failing.id ? Effect.die(new Error("unsupported shell")) : Effect.void,
        });

        yield* Effect.gen(function* () {
          const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
          const pending = yield* PendingSettleScripts.PendingSettleScripts;
          yield* service.start();
          yield* fixture.publishEvent(settledEvent(failing));
          yield* fixture.publishEvent(settledEvent(next));
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, failing.id);
          // Scripts run one at a time, so the failed one is handled once the next one starts.
          assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, next.id);
          assert.isFalse(pending.has(failing.id));
          assert.deepEqual(
            (yield* Effect.service(PendingSettleScripts.PendingSettleScripts).pipe(
              Effect.provide(PendingSettleScripts.layer),
            )).unstarted
              .map((script) => script.threadId)
              .filter((id) => id === failing.id),
            [],
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

});

describe("isSnoozed", () => {
  const snoozed = { snoozedAt: at(-2 * DAY_MS), snoozedUntil: at(DAY_MS) };
  it("keeps snoozed threads snoozed until a fresh failure or timer wake", () => {
    const parked = shell({
      snoozedUntil: at(60 * 60 * 1_000),
      snoozedAt: at(-60 * 60 * 1_000),
    });
    expect(ThreadSettlementService.isSnoozed(parked, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...parked, status: "failed", latestRunCompletedAt: at(-30 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...parked, status: "failed", latestRunCompletedAt: at(-2 * 60 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...parked, status: "failed", latestRunCompletedAt: parked.snoozedAt }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...parked, status: "failed", latestRunCompletedAt: null }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(shell({ ...parked, snoozedUntil: at(-1) }), NOW_MS),
    ).toBe(false);
  });
  it("defers existing input while new questions and approvals wake the thread", () => {
    const request = {
      id: RuntimeRequestId.make("question"),
      kind: "user_input" as const,
      createdAt: snoozed.snoozedAt,
    };
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: request }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: { ...request, createdAt: at(-DAY_MS) } }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: { ...request, kind: "command" } }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, snoozedAt: null, pendingRuntimeRequest: request }),
        NOW_MS,
      ),
    ).toBe(false);
  });
  it("keeps a run requested and completed after snoozing parked until the timer", () => {
    const thread = shell({
      ...snoozed,
      status: "completed",
      latestRunRequestedAt: at(-2 * DAY_MS + 1),
      latestRunStartedAt: at(-DAY_MS - 1),
      latestRunCompletedAt: at(-DAY_MS),
    });

    expect(ThreadSettlementService.isSnoozed(thread, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(shell({ ...snoozed, snoozedUntil: at(-1) }), NOW_MS),
    ).toBe(false);
  });
});
