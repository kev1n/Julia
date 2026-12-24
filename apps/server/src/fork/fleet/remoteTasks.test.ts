import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpThreadSendInput,
} from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { fleetConfigFor, servePeer, tempRoot, write } from "./codeTransfer.testkit.ts";
import { captureGitServices, type GitServices } from "./gitServices.ts";
import type { FleetSnapshot } from "./model.ts";
import {
  readPending,
  updatePending,
  type PendingDelivery,
  type PendingStart,
} from "./pendingTasks.ts";
import { configureFleet } from "./publisher.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import {
  makeDelivery,
  makePeerHandlers,
  remoteChildrenToSettle,
  repoKeyOf,
} from "./remoteTasks.ts";

const REPO = "github.com/example/t3code";
const source = {
  environmentId: "env-laptop",
  label: "laptop",
  threadId: "parent-thread",
  title: "Parent",
  runtimeMode: "full-access",
} as const;
const parentModelSelection = { instanceId: "claudeAgent", model: "claude-opus-5-5" };

const message = (runId: string, text: string) => ({
  id: `message-${runId}`,
  runId,
  role: "assistant",
  text,
  createdAt: DateTime.makeUnsafe(0),
  updatedAt: DateTime.makeUnsafe(0),
});

/**
 * The child machine (office): one unrelated project, one checkout of REPO. `awaited` is the
 * command its child started and waits for (`t3_background_wait`), if any.
 */
function machine(
  runs: ReadonlyArray<{ id: string; ordinal: number; status: string; queueHeld?: boolean }>,
  child: { awaited: string | null; heldFor?: string } = { awaited: null },
) {
  const launches: ThreadLaunch.ThreadLaunchInput[] = [];
  const sends: { scope: McpInvocationScope; input: OrchestratorMcpThreadSendInput }[] = [];
  const at = DateTime.makeUnsafe(0);
  const layer = Layer.mergeAll(
    Layer.mock(ServerEnvironment.ServerEnvironment)({
      getDescriptor: Effect.succeed({ environmentId: "env-office", label: "office" } as never),
    }),
    Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
      capabilities: () =>
        Effect.succeed({
          providers: [
            { providerInstanceId: "claudeAgent", models: [{ id: "claude-opus-5-5" }] },
            { providerInstanceId: "codex", driverKind: "codex", models: [{ id: "gpt-6" }] },
          ],
        } as unknown as OrchestratorMcpCapabilitiesResult),
      interruptThread: () => {
        // As T3 does: the running turn stops, and what waited behind it is held.
        for (const run of runs) if (run.status === "running") run.status = "interrupted";
        return Effect.succeed({ status: "interrupted" } as never);
      },
      sendToThread: (scope, input) => {
        sends.push({ scope, input });
        return Effect.succeed({} as never);
      },
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({
          id: threadId,
          title: "Review the parser",
          worktreePath: null,
          deletedAt: null,
          archivedAt: null,
          settledOverride: "settled",
          settledAt: at,
          activeRunId: null,
          lineage: { parentThreadId: "p", relationshipToParent: "subagent", rootThreadId: "p" },
          runtimeMode: "approval-required",
          modelSelection: parentModelSelection,
        } as never),
      getThreadRecords: () =>
        Effect.succeed({
          runs,
          messages: [
            message("run-1", "Found two bugs."),
            message("run-2", "The tests pass."),
            message("run-3", "Glad to help."),
            ...(child.heldFor === undefined
              ? []
              : [{ ...message(child.heldFor, "Then the docs."), role: "user", createdBy: "user" }]),
          ],
          turnItems: [],
          providerTurns: [],
          runtimeRequests: [],
          subagents: [],
          providerThreads: [
            {
              pendingBackgroundTasks:
                child.awaited === null
                  ? []
                  : [{ taskId: child.awaited, kind: "command", awaited: true }],
            },
          ],
        } as never),
      delegatedTaskResultPending: () => Effect.succeed(false),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      launch: (input) => {
        launches.push(input);
        return Effect.succeed({ projection: { thread: { id: "child-thread" } } } as never);
      },
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () =>
        Effect.succeed([
          { id: "other", workspaceRoot: "/src/other", repositoryIdentity: { canonicalKey: "x" } },
          { id: "t3code", workspaceRoot: "/src/t3code", repositoryIdentity: null },
        ] as unknown as ReadonlyArray<OrchestrationProjectShell>),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: (cwd) =>
        Effect.succeed(cwd === "/src/t3code" ? ({ canonicalKey: REPO } as never) : null),
    }),
  );
  return { launches, sends, layer };
}

const delegation = (key: string, target?: unknown) => ({
  source,
  key,
  repoKey: REPO,
  baseRef: "main",
  title: "Review the parser",
  task: "Review the parser.",
  ...(target === undefined ? {} : { target }),
  parentModelSelection,
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
});

describe("delegated tasks on another machine", () => {
  it.effect("start in a fresh worktree of the parent's repository with the parent's model", () => {
    const child = machine([{ id: "run-1", ordinal: 1, status: "running" }]);
    return Effect.gen(function* () {
      const handlers = yield* makePeerHandlers;
      const delegate = handlers.get("peer/delegate")!;
      const result = (yield* delegate(delegation("round-1"))) as Record<string, unknown>;
      yield* delegate(delegation("round-1"));
      yield* delegate(delegation("round-2"));

      expect(result).toMatchObject({
        taskId: "fleet:env-office:child-thread",
        status: "running",
        machine: "office",
        summary: null,
      });
      const [first, retry, second] = child.launches;
      expect(first).toMatchObject({
        projectId: "t3code",
        modelSelection: parentModelSelection,
        runtimeMode: "auto-accept-edits",
        workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
        // A subagent of the parent thread on the laptop, not a top-level thread.
        remoteParentThreadId: "parent-thread",
      });
      // A retried request replays the same launch; a new round is a new one.
      expect(retry!.commandId).toBe(first!.commandId);
      expect(second!.commandId).not.toBe(first!.commandId);
    }).pipe(Effect.provide(child.layer));
  });

  it.effect("start from the remote's default branch when the parent sends no base", () => {
    const child = machine([]);
    return Effect.gen(function* () {
      const delegate = (yield* makePeerHandlers).get("peer/delegate")!;
      yield* delegate({ ...delegation("no-base"), baseRef: null });
      expect(child.launches[0]?.workspaceStrategy).toEqual({
        type: "worktree",
        baseRef: "origin/main",
        startFromOrigin: true,
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          child.layer,
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            resolvePrimaryRemoteName: () => Effect.succeed("origin"),
            resolveDefaultBranchName: () => Effect.succeed("main"),
          }),
        ),
      ),
    );
  });

  it.effect("refuse a model this machine does not offer and modes above the parent's", () => {
    const child = machine([]);
    return Effect.gen(function* () {
      const delegate = (yield* makePeerHandlers).get("peer/delegate")!;
      const refusal = (body: unknown) =>
        delegate(body).pipe(
          Effect.match({ onFailure: (error) => error.code, onSuccess: () => "started" }),
        );
      expect(yield* refusal(delegation("a", { providerInstanceId: "codex", model: "gpt-1" }))).toBe(
        "model_unavailable",
      );
      expect(
        yield* refusal({
          ...delegation("b"),
          source: { ...source, runtimeMode: "approval-required" },
        }),
      ).toBe("runtime_mode_escalation_denied");
      expect(child.launches).toHaveLength(0);
    }).pipe(Effect.provide(child.layer));
  });

  it.effect("list this machine's providers for a caller elsewhere", () => {
    const child = machine([]);
    return Effect.gen(function* () {
      const list = (yield* makePeerHandlers).get("peer/providers")!;
      const providers = (yield* list({ source })) as ReadonlyArray<{ providerInstanceId: string }>;
      expect(providers.map((provider) => provider.providerInstanceId)).toEqual([
        "claudeAgent",
        "codex",
      ]);
    }).pipe(Effect.provide(child.layer));
  });

  it.effect("are still running while the child waits for a command it started", () => {
    const child = machine([{ id: "run-1", ordinal: 1, status: "completed" }], { awaited: "tests" });
    return Effect.gen(function* () {
      const read = (yield* makePeerHandlers).get("peer/task")!;
      const result = yield* read({ source, threadId: "child-thread" as ThreadId });
      expect(result).toMatchObject({
        status: "running",
        workState: "waiting_for_children",
        summary: null,
        latestTerminalSummary: "Found two bugs.",
      });
    }).pipe(Effect.provide(child.layer));
  });

  it.effect("can come from a subagent, which the published list leaves out", () =>
    Effect.gen(function* () {
      captureGitServices({
        repositories: {
          resolve: (cwd: string) =>
            Effect.succeed(cwd === "/src/worktree" ? ({ canonicalKey: REPO } as never) : null),
        },
      } as unknown as GitServices);
      const repository = yield* repoKeyOf({ worktreePath: "/src/worktree", projectId: "t3code" });
      expect(repository).toBe(REPO);
    }),
  );

  it.effect("wake the parent thread with a result, within the parent's own modes", () => {
    const parent = machine([]);
    return Effect.gen(function* () {
      const deliver = (yield* makePeerHandlers).get("peer/task-result")!;
      yield* deliver({
        machine: "office",
        parentThreadId: "parent-thread",
        taskId: "fleet:env-office:child-thread",
        title: "Review the parser",
        link: "[Review the parser](t3://thread/env-office/child-thread)",
        status: "completed",
        summary: "Found two bugs.",
        key: "fleet-task-result:env-office:child-thread:run-1",
      });
      const [send] = parent.sends;
      expect(send!.scope.client?.access).toBe("approval-required");
      expect(send!.input).toMatchObject({
        threadId: "parent-thread",
        mode: "auto",
        clientRequestId: "fleet-task-result:env-office:child-thread:run-1",
      });
      expect(send!.input.message).toContain("Remote task on office completed");
      expect(send!.input.message).toContain("Found two bugs.");
    }).pipe(Effect.provide(parent.layer));
  });
});

describe("a remote task's result", () => {
  /** The child machine's delivery; one real HTTP peer is both its hub and the parent's machine. */
  const delivering = Effect.fn(function* (
    child: ReturnType<typeof machine>,
    createdAt: number,
    entry: Partial<PendingDelivery> = {},
  ) {
    const userdata = yield* tempRoot;
    const parent = { online: true, baseUrl: "", told: [] as Array<Record<string, unknown>> };
    const peer = yield* servePeer((route, body) => {
      if (route === "peer/task-result") parent.told.push(body);
      const laptop = { ...source, baseUrl: parent.baseUrl, threads: [] };
      return {
        json:
          route === "hub/index"
            ? { asOf: 0, environments: parent.online ? [{ receivedAt: 0, snapshot: laptop }] : [] }
            : { ok: true, result: {} },
      };
    });
    parent.baseUrl = peer.baseUrl;
    write(`${userdata}/fork-fleet.json`, JSON.stringify(fleetConfigFor(userdata, peer.baseUrl)));
    updatePending(userdata, (pending) => {
      pending["child-thread"] = { source, createdAt, ...entry };
    });
    const sweep = yield* makeDelivery.pipe(
      Effect.provide(
        Layer.mergeAll(
          child.layer,
          Layer.mock(ServerConfig.ServerConfig)({
            environmentIdPath: `${userdata}/environment-id`,
          } as ServerConfig.ServerConfig["Service"]),
          Layer.mock(Orchestrator.OrchestratorV2)({
            getShellSnapshot: () => Effect.succeed({ threads: [] } as never),
            streamDomainEvents: Stream.never,
          }),
        ),
      ),
    );
    // The parent's `task_status`, answered by the child machine's own routes.
    configureFleet(fleetConfigFor(userdata, peer.baseUrl));
    yield* Effect.addFinalizer(() => Effect.sync(() => configureFleet(null)));
    const read = (yield* makePeerHandlers.pipe(Effect.provide(child.layer))).get("peer/task")!;
    const status = (acknowledge = false) =>
      read({ source, threadId: "child-thread" as ThreadId, acknowledge });
    const cancel = (yield* makePeerHandlers.pipe(Effect.provide(child.layer))).get(
      "peer/task-cancel",
    )!({ source, threadId: "child-thread" as ThreadId });
    return { parent, sweep: sweep!, pending: () => readPending(userdata), status, cancel };
  });

  it.effect("is the run that ends the work, not the first one or a later one", () =>
    Effect.gen(function* () {
      const runs = [{ id: "run-1", ordinal: 1, status: "completed" }];
      const waits: { awaited: string | null } = { awaited: "tests" };
      const { parent, sweep, pending } = yield* delivering(
        machine(runs, waits),
        Number.MAX_SAFE_INTEGER,
      );
      yield* sweep;
      expect(parent.told).toEqual([]);

      // The command ends and wakes the child, which reports while the parent's machine is away.
      waits.awaited = null;
      runs.push({ id: "run-2", ordinal: 2, status: "completed" });
      parent.online = false;
      yield* sweep;
      runs.push({ id: "run-3", ordinal: 3, status: "completed" });
      parent.online = true;
      yield* sweep;
      expect(parent.told).toEqual([
        expect.objectContaining({
          parentThreadId: "parent-thread",
          status: "completed",
          summary: "The tests pass.",
          key: "fleet-task-result:env-office:child-thread:run-2",
        }),
      ]);
      expect(pending()).toEqual({});
    }),
  );

  it.effect.each(["delivered", "read and acknowledged"] as const)(
    "stays the same in task_status when the child goes on after it was %s",
    (taken) =>
      Effect.gen(function* () {
        const runs = [{ id: "run-1", ordinal: 1, status: "completed" }];
        const waits: { awaited: string | null } = { awaited: "tests" };
        const work = { branch: "t3code/child", head: "commit-of-run-2" };
        const { sweep, pending, status } = yield* delivering(
          machine(runs, waits),
          Number.MAX_SAFE_INTEGER,
          { result: { ...work, repo: "/gone", snapshotHead: null } },
        );
        yield* sweep;
        waits.awaited = null;
        runs.push({ id: "run-2", ordinal: 2, status: "completed" });
        yield* taken === "delivered" ? sweep : status(true);
        expect(pending()).toEqual({});

        const result = {
          status: "completed",
          workState: "result_available",
          summary: "The tests pass.",
          ...work,
        };
        runs.push({ id: "run-3", ordinal: 3, status: "running" });
        expect(yield* status()).toMatchObject({ ...result, hasPendingChildRuns: true });
        runs[2]!.status = "completed";
        expect(yield* status()).toMatchObject({
          ...result,
          latestTerminalRunId: "run-3",
          latestTerminalSummary: "Glad to help.",
        });
      }),
  );

  it.effect("is the stopped run once cancelled, though a message of the user's is held", () =>
    Effect.gen(function* () {
      const runs = [
        { id: "run-1", ordinal: 1, status: "running" },
        { id: "run-2", ordinal: 2, status: "queued", queueHeld: true },
      ];
      const { cancel, pending, status } = yield* delivering(
        machine(runs, { awaited: null, heldFor: "run-2" }),
        Number.MAX_SAFE_INTEGER,
      );
      expect(yield* status()).toMatchObject({ status: "running" });
      yield* cancel;
      expect(pending()).toEqual({});
      expect(yield* status()).toMatchObject({
        status: "interrupted",
        workState: "result_available",
        summary: "Found two bugs.",
      });
    }),
  );

  it.effect("is announced as missing when the child still works after a week", () =>
    Effect.gen(function* () {
      const { parent, sweep, pending } = yield* delivering(
        machine([{ id: "run-1", ordinal: 1, status: "completed" }], { awaited: "tests" }),
        0,
      );
      yield* sweep;
      expect(parent.told).toEqual([
        expect.objectContaining({
          parentThreadId: "parent-thread",
          status: "still working after 7 days",
          key: "fleet-task-overdue:env-office:child-thread",
        }),
      ]);
      expect(pending()).toEqual({});
    }),
  );

  it.effect("keeps an expired start failure until the parent can receive it", () =>
    Effect.gen(function* () {
      const start = {
        snapshotId: "snapshot",
        sha: "test-sha",
        projectId: "project",
        title: "Review the parser",
        text: "Review the parser",
        commandId: "delegate",
        modelSelection: parentModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      } as PendingStart;
      const { parent, sweep, pending } = yield* delivering(machine([]), 0, { start });
      parent.online = false;
      yield* sweep;
      expect(parent.told).toEqual([]);
      expect(pending()["child-thread"]?.startError).toContain("expired");
      parent.online = true;
      yield* sweep;
      expect(parent.told).toEqual([
        expect.objectContaining({ status: "failed", summary: expect.stringContaining("expired") }),
      ]);
      expect(pending()).toEqual({});
    }),
  );
});

describe("remote subagents follow their parent", () => {
  const child = (id: string, parentThreadId: string, changes: object = {}) =>
    ({
      id,
      lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: id },
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      activeRunId: null,
      ...changes,
    }) as unknown as OrchestrationV2ThreadShell;
  const laptop = { environmentId: "env-laptop", label: "laptop" } as FleetSnapshot;
  const studio = { environmentId: "env-studio", label: "studio" } as FleetSnapshot;

  it.effect("settle an idle child once its parent's own machine says it is settled", () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const settled = yield* remoteChildrenToSettle(
        [
          child("of-settled", "settled-parent"),
          child("of-archived", "archived-subagent-parent"),
          child("of-idle", "idle-parent"),
          child("still-running", "settled-parent", { activeRunId: "run-1" }),
          child("already-settled", "settled-parent", { settledOverride: "settled" }),
          // Its parent's machine does not answer: nothing is assumed from older state.
          child("of-unreachable", "parent-on-studio"),
          // A local subagent follows its local parent, never another machine's thread.
          child("local-parent", "x", { lineage: { relationshipToParent: null } }),
          child("of-local", "local-parent"),
        ],
        [laptop, studio],
        (machine, parentIds) => {
          asked.push(`${machine.label}:${parentIds.join(",")}`);
          return machine === studio
            ? Effect.succeed(null)
            : Effect.succeed({
                "settled-parent": "settled",
                "archived-subagent-parent": "archived",
                "idle-parent": "idle",
              } as const);
        },
      );
      expect(settled).toEqual(["of-settled", "of-archived"]);
      expect(asked).toContain(
        "laptop:settled-parent,archived-subagent-parent,idle-parent,parent-on-studio",
      );
    }),
  );

  it.effect("answer a parent's lifecycle from this machine's own threads, subagents too", () => {
    const parent = machine([]);
    return Effect.gen(function* () {
      const handlers = yield* makePeerHandlers;
      const answer = yield* handlers.get("peer/thread-lifecycles")!({
        threadIds: ["subagent-parent"],
      });
      expect(answer).toEqual({ "subagent-parent": "settled" });
    }).pipe(Effect.provide(parent.layer));
  });
});
