// oxlint-disable effecttsgo/global-date, effecttsgo/global-date-in-effect, effecttsgo/node-builtin-import -- stamps fork records with wall-clock time; uses Node built-ins outside the Effect runtime
/**
 * Fork: delegate_task on another machine (FORK.md "Remote subagents"): a subagent thread there,
 * task id `fleet:<environmentId>:<threadId>`. `machine: "auto"` lets the hub place it and starts it
 * from the parent's exact code; its work comes back as a ref before the result counts as delivered.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import { CommandId, MessageId, NodeId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpTarget,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpTaskCancelInput,
  type OrchestratorMcpTaskCancelResult,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { CLAUDE_ONLY_TAG } from "@t3tools/contracts/threadTags";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { publicTitle, refuseHidden } from "../claudeOnly.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import { resolveInteractionMode, resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import { readCaller } from "../../mcp/threadAccess.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  delegatedTaskProgress,
  delegatedTaskReportRuns,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import {
  committedWork,
  holdRef,
  holdSnapshot,
  importedRef,
  nestedRepositories,
  receiveCode,
  refHolds,
  releaseReceived,
  releaseResult,
  releaseSnapshots,
  resolveBase,
  resultRef,
} from "./codeTransfer.ts";
import {
  DEFAULT_WAIT_MS,
  FleetHttpError,
  FleetOperationError,
  MAX_WAIT_MS,
  WAIT_SLICE_MS,
  fleetRequest,
  readFleetConfig,
  type FleetConfig,
} from "./config.ts";
import { captureGitServices, gitServices, type GitServices } from "./gitServices.ts";
import { FLEET_SNAPSHOT_CAPABILITY, type FleetLifecycle, type FleetSnapshot } from "./model.ts";
import { callerModelFacts, PeerSource, peerScope } from "./peer.ts";
import {
  readPending,
  taskEndOf,
  updatePending,
  updateTaskEnd,
  type PendingDelivery,
  type PendingResult,
  type PendingStart,
} from "./pendingTasks.ts";
import type { PlaceAnswer } from "./placement.ts";
import { fleetConfig, lifecycleOf, localSnapshot } from "./publisher.ts";
import { loadView } from "./view.ts";

type Result = OrchestratorMcpDelegateTaskResult;

const fail = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

const TASK_ID_PREFIX = "fleet:";
const MAX_MESSAGE_CHARS = 100_000;
/** How long a machine follows a task it runs, and holds code for one it gave away. */
const FOLLOWED_DAYS = 7;
const FOLLOWED_MS = FOLLOWED_DAYS * 24 * 60 * 60 * 1_000;

export const isRemoteTaskId = (taskId: string) => taskId.startsWith(TASK_ID_PREFIX);

const remoteTaskId = (environmentId: string, threadId: string) =>
  NodeId.make(`${TASK_ID_PREFIX}${environmentId}:${threadId}`);

function parseRemoteTaskId(taskId: string) {
  const rest = taskId.slice(TASK_ID_PREFIX.length);
  const separator = rest.indexOf(":");
  if (separator <= 0 || separator === rest.length - 1) return null;
  return { environmentId: rest.slice(0, separator), threadId: rest.slice(separator + 1) };
}

const isTerminal = (status: Result["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted";

// ── Wire ────────────────────────────────────────────────────────────────

const PeerDelegate = Schema.Struct({
  source: PeerSource,
  /** Idempotency: the same source thread and key launch one thread. */
  key: Schema.String,
  repoKey: Schema.String,
  baseRef: Schema.NullOr(Schema.String),
  title: Schema.String,
  task: Schema.String,
  target: Schema.optional(OrchestratorMcpTarget),
  parentModelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** Auto: the hub's placement key, published here until the result is delivered. */
  placementKey: Schema.optional(Schema.String),
  /** Auto: the parent's code, held there as `snapshotId`; the child starts from `sha`. */
  start: Schema.optional(Schema.Struct({ snapshotId: Schema.String, sha: Schema.String })),
});
const PeerTask = Schema.Struct({
  source: PeerSource,
  threadId: ThreadId,
  waitMs: Schema.optional(Schema.Number),
  /** A terminal result read by the parent needs no automatic delivery. */
  acknowledge: Schema.optional(Schema.Boolean),
});
const PeerProviders = Schema.Struct({ source: PeerSource, search: Schema.optional(Schema.String) });
const PeerTaskCancel = Schema.Struct({
  source: PeerSource,
  threadId: ThreadId,
  reason: Schema.optional(Schema.String),
});
const PeerTaskResult = Schema.Struct({
  machine: Schema.String,
  parentThreadId: ThreadId,
  taskId: Schema.String,
  title: Schema.String,
  link: Schema.String,
  status: Schema.String,
  summary: Schema.NullOr(Schema.String),
  key: Schema.String,
  /** The child's work, absent from older child machines. */
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  head: Schema.optional(Schema.String),
  snapshotHead: Schema.optional(Schema.NullOr(Schema.String)),
});

const PeerThreadLifecycles = Schema.Struct({ threadIds: Schema.Array(ThreadId) });

type PeerReply<A> =
  | { readonly ok: true; readonly result: A }
  | {
      readonly ok: false;
      readonly failure: { code: OrchestratorMcpFailure["code"]; message: string };
    };

const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(() => fail("invalid_request", "Invalid fleet task request.")),
    );

/**
 * An Auto child's thread id. The parent derives the same id to name the code it holds for the
 * child, so it can release it once the child's work is back.
 */
function autoChildThreadId(sourceEnvironmentId: string, sourceThreadId: string, key: string) {
  const hex = NodeCrypto.createHash("sha256")
    .update(`${sourceEnvironmentId}\n${sourceThreadId}\n${key}\nauto`)
    .digest("hex");
  return ThreadId.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`,
  );
}

/** The child's work as the wire carries it. */
const workFields = (work: PendingResult | null) =>
  work === null
    ? {}
    : {
        branch: work.branch,
        head: work.head,
        ...(work.snapshotHead === null ? {} : { snapshotHead: work.snapshotHead }),
      };

// ── Parent machine: the MCP tools ───────────────────────────────────────

/** The fleet machine `machine` names, or null when it is this one. */
export const resolveMachine = Effect.fn("remoteTasks.resolveMachine")(function* (machine: string) {
  const config = fleetConfig();
  if (config === null) {
    return yield* fail("invalid_request", "The fleet is not configured on this machine.");
  }
  const view = yield* Effect.promise(() => loadView(config, localSnapshot()));
  const wanted = machine.trim().toLowerCase();
  const entry = view.entries.find(
    ({ snapshot }) =>
      snapshot.environmentId.toLowerCase() === wanted || snapshot.label.toLowerCase() === wanted,
  );
  if (entry === undefined) {
    const known = view.entries.map(({ snapshot }) => snapshot.label).join(", ") || "none";
    return yield* fail(
      "invalid_request",
      `No fleet machine is called ${machine} (hub ${view.hub}; known: ${known}).`,
    );
  }
  return entry.snapshot.environmentId === localSnapshot()?.environmentId ? null : entry.snapshot;
});

const callingThread = Effect.gen(function* () {
  const { scope, caller } = yield* readCaller();
  if (scope.thread === undefined || caller === undefined) {
    return yield* fail(
      "thread_credential_required",
      "Reaching another machine needs an agent running inside a T3 thread.",
    );
  }
  const source = {
    environmentId: scope.environmentId,
    label: localSnapshot()?.label ?? scope.environmentId,
    threadId: caller.id,
    title: publicTitle(caller),
    runtimeMode: caller.runtimeMode,
    ...callerModelFacts(scope, caller),
  } satisfies PeerSource;
  return { caller, source };
});

const isFleetHttpError = Schema.is(FleetHttpError);

/** POST to a peer and unwrap its reply. */
const ask = <A>(target: Pick<FleetSnapshot, "baseUrl" | "label">, path: string, body: unknown) =>
  Effect.tryPromise({
    try: () => fleetRequest(fleetConfig()!, `${target.baseUrl}/fork/fleet/${path}`, body),
    catch: (cause) => new FleetOperationError({ cause }),
  }).pipe(
    Effect.mapError((error) => {
      const cause = error.cause;
      const ambiguous = isFleetHttpError(cause) && cause.ambiguous;
      return fail(
        "orchestration_error",
        `${target.label} did not answer${ambiguous ? " (the request may have been applied; retrying with the same clientRequestId is safe)" : ""}: ${String(cause ?? error)}`,
      );
    }),
    Effect.flatMap((reply) => {
      const typed = reply as PeerReply<A>;
      return typed.ok
        ? Effect.succeed(typed.result)
        : Effect.fail(fail(typed.failure.code, `${target.label}: ${typed.failure.message}`));
    }),
  );

/** The checkout a thread works in here: its worktree, or its project's folder. */
const checkoutOf = Effect.fn("remoteTasks.checkoutOf")(function* (thread: {
  readonly worktreePath: string | null;
  readonly projectId: string;
}) {
  if (thread.worktreePath !== null) return thread.worktreePath;
  const projects = gitServices()?.projects;
  const shells =
    projects === undefined ? [] : yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
  const project = shells.find((shell) => shell.id === thread.projectId);
  if (project === undefined) {
    return yield* fail("invalid_request", "This thread's project folder is not known here.");
  }
  return project.workspaceRoot;
});

/** The fleet's key for a thread's repository, from its checkout: subagents are not published. */
export const repoKeyOf = Effect.fn("remoteTasks.repoKeyOf")(function* (
  thread: Parameters<typeof checkoutOf>[0],
) {
  const cwd = yield* checkoutOf(thread);
  const services = gitServices();
  const identity =
    services === null
      ? null
      : yield* services.repositories.resolve(cwd).pipe(Effect.orElseSucceed(() => null));
  if (identity === null) {
    return yield* fail(
      "invalid_request",
      `No git repository with a remote could be read in ${cwd}, so another machine cannot find it.`,
    );
  }
  return repositoryGroupingKeyOf(identity);
});

/**
 * Every terminal path (the wake, `task_status`, a wait) takes a finished child's result here:
 * its work is fetched into `refs/fleet/<environmentId>/<threadId>` of the parent's checkout and
 * the code held for the child is let go, and only then is the result acknowledged. A failed fetch
 * leaves it unacknowledged, so the next read or delivery retries.
 */
interface ImportInput<A> {
  readonly config: FleetConfig;
  readonly child: Pick<FleetSnapshot, "baseUrl" | "label" | "environmentId">;
  readonly parentCheckout: string;
  readonly result: Pick<Result, "childThreadId" | "head" | "snapshotHead">;
  readonly acknowledge: (ref: string | undefined) => Effect.Effect<A, OrchestratorMcpFailure>;
}

export const importThenAcknowledge = Effect.fn("remoteTasks.importThenAcknowledge")(function* <A>(
  input: ImportInput<A>,
) {
  const { config, child: target, parentCheckout, result } = input;
  const sha = result.snapshotHead ?? result.head;
  if (result.childThreadId === null) return yield* input.acknowledge(undefined);
  const childThreadId = result.childThreadId;
  const ref = importedRef(target.environmentId, childThreadId);
  yield* Effect.tryPromise({
    try: async () => {
      // Another path may have imported it already and let the child drop its copy.
      if (sha !== undefined && !(await refHolds(parentCheckout, ref, sha))) {
        await receiveCode({
          config,
          url: `${target.baseUrl}/fork/fleet/peer/result`,
          body: { threadId: childThreadId },
          repo: parentCheckout,
          expected: sha,
        });
        await holdRef(parentCheckout, ref, sha);
        await releaseReceived(parentCheckout, sha);
      }
      // An Auto child's code is held under its thread id; nothing else matches it.
      await releaseSnapshots(config.userdataDir, {
        snapshotId: childThreadId,
        maxAgeMs: FOLLOWED_MS,
        now: Date.now(),
      });
    },
    catch: (cause) =>
      fail(
        "orchestration_error",
        `Could not fetch the task's work from ${target.label} (the result stays undelivered; reading it again retries): ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  });
  return yield* input.acknowledge(sha === undefined ? undefined : ref);
});

/** Delivered results whose work this process is fetching, by delivery key. */
const importing = new Set<string>();

/** What the parent answers a delivery whose work it fetches outside the request. */
export const IMPORTING = { importing: true } as const;

/**
 * The parent's side of an automatic delivery that carries work: answered at once, the work
 * fetched outside the request (a bundle can take longer than one fleet request may last), and
 * only then is the parent woken and the child told it may let the result go. Until then the
 * child keeps the result and offers it again each sweep, which retries a failed fetch.
 */
export const importInBackground = Effect.fn("remoteTasks.importInBackground")(function* <A>(
  key: string,
  input: ImportInput<A>,
) {
  if (!importing.has(key)) {
    importing.add(key);
    yield* importThenAcknowledge(input).pipe(
      Effect.catchCause((cause) => Effect.logDebug("fleet result import failed", { key, cause })),
      Effect.ensuring(Effect.sync(() => importing.delete(key))),
      Effect.forkDetach,
    );
  }
  return IMPORTING;
});

/** A terminal remote result read by the parent: work fetched here, then acknowledged there. */
const takeResult = Effect.fn("remoteTasks.takeResult")(function* (
  target: FleetSnapshot,
  source: PeerSource,
  parentCheckout: string,
  result: Result,
) {
  const config = fleetConfig();
  if (config === null) return result;
  return yield* importThenAcknowledge({
    config,
    child: target,
    parentCheckout,
    result,
    acknowledge: (ref) =>
      ask<Result>(target, "peer/task", {
        source,
        threadId: result.childThreadId,
        acknowledge: true,
      }).pipe(Effect.as(ref === undefined ? result : { ...result, ref })),
  });
});

/** Wait on the child machine in slices until the task ends or the budget runs out. */
const waitRemote = Effect.fn("remoteTasks.waitRemote")(function* (
  target: FleetSnapshot,
  source: PeerSource,
  parentCheckout: string,
  threadId: ThreadId,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = deadline - Date.now();
    const started = Date.now();
    const result = yield* ask<Result>(target, "peer/task", {
      source,
      threadId,
      waitMs: Math.max(0, Math.min(WAIT_SLICE_MS, remaining)),
    });
    if (isTerminal(result.status)) return yield* takeResult(target, source, parentCheckout, result);
    if (Date.now() >= deadline) return { ...result, waitTimedOut: true };
    // A run not created yet returns at once; do not spin on it.
    if (Date.now() - started < 1_000) yield* Effect.sleep(Duration.seconds(1));
  }
});

export const delegate = Effect.fn("remoteTasks.delegate")(function* (
  target: FleetSnapshot,
  input: OrchestratorMcpDelegateTaskInput,
  auto?: {
    readonly placementKey: string;
    readonly start: { readonly snapshotId: string; readonly sha: string };
  },
) {
  const { caller, source } = yield* callingThread;
  const runtimeMode = yield* OrchestratorMcpService.resolveDelegatedRuntimeMode(
    caller.runtimeMode,
    input.runtimeMode,
  );
  const interactionMode = yield* resolveInteractionMode(
    caller.interactionMode,
    input.interactionMode,
  );
  const repoKey = yield* repoKeyOf(caller);
  // An Auto child starts from the parent's exact code instead. With no base to name, the child's
  // machine uses the remote's default branch.
  const baseRef =
    auto !== undefined
      ? null
      : yield* checkoutOf(caller).pipe(
          Effect.flatMap((cwd) =>
            Effect.tryPromise({
              try: () => resolveBase(cwd),
              catch: (cause) => new FleetOperationError({ cause }),
            }),
          ),
          Effect.orElseSucceed(() => null),
        );
  const task =
    input.role === undefined || input.role === "general"
      ? input.task
      : `Act as the ${input.role} sub-agent for this task.\n\n${input.task}`;
  const accepted = yield* ask<Result>(target, "peer/delegate", {
    source,
    key: input.clientRequestId ?? NodeCrypto.randomUUID(),
    repoKey,
    baseRef,
    title: input.title ?? (task.length > 80 ? `${task.slice(0, 77)}...` : task),
    task,
    ...(input.target === undefined ? {} : { target: input.target }),
    parentModelSelection: caller.modelSelection,
    runtimeMode,
    interactionMode,
    ...auto,
  });
  // Nothing here tells a subagent's own parent about this child, so its turn stays open for it:
  // ending the turn would hand the parent an unfinished report.
  const isSubagent = caller.lineage.relationshipToParent === "subagent";
  if (input.mode !== "wait" && !isSubagent) return accepted;
  const timeoutMs = isSubagent
    ? MAX_WAIT_MS
    : Math.min(MAX_WAIT_MS, Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_MS));
  if (accepted.childThreadId === null) return accepted;
  const parentCheckout = yield* checkoutOf(caller);
  return yield* waitRemote(target, source, parentCheckout, accepted.childThreadId, timeoutMs);
});

/**
 * This checkout's exact code as a commit for an Auto child, refusing uncommitted work in the
 * thread's other repositories: those T3 tracks for it, including one checked out inside its
 * folder after the thread started (`WorkspaceFolders.forThread`).
 */
export const packCheckout = Effect.fn("remoteTasks.packCheckout")(function* (
  services: Pick<GitServices, "handoffGit" | "workspaceFolders">,
  input: {
    readonly cwd: string;
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
    readonly snapshotId: string;
  },
) {
  const workspace = yield* services.workspaceFolders
    .forThread({ projectId: input.projectId, worktreePath: input.worktreePath })
    .pipe(
      Effect.mapError((error) =>
        fail("invalid_request", `Auto could not list this thread's repositories: ${error.detail}`),
      ),
    );
  const nested = yield* Effect.tryPromise({
    try: () => nestedRepositories(input.cwd),
    catch: (cause) =>
      fail(
        "invalid_request",
        `Auto could not list repositories inside this checkout: ${String(cause)}`,
      ),
  });
  const tracked = workspace.folders
    .filter((folder) => folder.isGitRepository)
    .map(({ path, name }) => ({ path, name }));
  const known = new Set(tracked.map((folder) => folder.path));
  const packed = yield* services.handoffGit
    .snapshot({
      cwd: input.cwd,
      snapshotId: input.snapshotId,
      trackedFolders: [...tracked, ...nested.filter((folder) => !known.has(folder.path))],
    })
    .pipe(
      Effect.mapError((error) =>
        fail("invalid_request", `Auto could not pack this checkout: ${error.message}`),
      ),
    );
  if (packed.dirtyTrackedFolders.length > 0) {
    return yield* fail(
      "invalid_request",
      `Auto carries this checkout's uncommitted work but not other repositories': ${packed.dirtyTrackedFolders.join(", ")} has uncommitted changes. Commit them there, or run this task without machine "auto".`,
    );
  }
  return packed;
});

/** This checkout's exact code as a commit held for the child. */
const packForChild = Effect.fn("remoteTasks.packForChild")(function* (
  caller: { readonly worktreePath: string | null; readonly projectId: ProjectId },
  snapshotId: string,
) {
  const config = fleetConfig();
  const services = gitServices();
  if (services === null || config === null) {
    return yield* fail("invalid_request", "This server cannot carry code to another machine.");
  }
  const packed = yield* packCheckout(services, {
    cwd: yield* checkoutOf(caller),
    projectId: caller.projectId,
    worktreePath: caller.worktreePath,
    snapshotId,
  });
  yield* Effect.tryPromise({
    try: () =>
      holdSnapshot(config.userdataDir, snapshotId, {
        repo: packed.topLevel,
        sha: packed.snapshot,
        createdAt: Date.now(),
      }),
    catch: (cause) =>
      fail("orchestration_error", `Auto could not hold this checkout's code: ${String(cause)}`),
  });
  return packed.snapshot;
});

export const hubPost = <A>(path: string, body: unknown) =>
  Effect.tryPromise({
    try: () => {
      const config = fleetConfig()!;
      return fleetRequest(config, `${config.hubUrl}/fork/fleet/${path}`, body) as Promise<A>;
    },
    catch: (cause) => fail("orchestration_error", `The fleet hub did not answer: ${String(cause)}`),
  });

/**
 * `machine: "auto"`: the hub reserves a machine with headroom, this checkout's exact code is
 * held for the child, and the child is started there (this machine included) from that code.
 */
export const delegateAuto = Effect.fn("remoteTasks.delegateAuto")(function* (
  input: OrchestratorMcpDelegateTaskInput,
) {
  const config = fleetConfig();
  if (config === null) {
    return yield* fail("invalid_request", "The fleet is not configured on this machine.");
  }
  const { caller, source } = yield* callingThread;
  const repoKey = yield* repoKeyOf(caller);
  const key = input.clientRequestId ?? NodeCrypto.randomUUID();
  const placementKey = `${source.environmentId}:${source.threadId}:${key}`;
  const target = input.target;
  const placed = yield* hubPost<PlaceAnswer>("hub/place", {
    key: placementKey,
    repoKey,
    ...(target?.providerInstanceId !== undefined
      ? { providerInstanceId: target.providerInstanceId }
      : target?.driverKind !== undefined
        ? { driver: target.driverKind }
        : { providerInstanceId: caller.modelSelection.instanceId }),
  });
  if (!placed.ok) return yield* fail("provider_unavailable", placed.reason);
  const snapshotId = autoChildThreadId(source.environmentId, source.threadId, key);
  const giveBack = Effect.promise(() =>
    releaseSnapshots(config.userdataDir, {
      snapshotId,
      maxAgeMs: FOLLOWED_MS,
      now: Date.now(),
    }).catch(() => undefined),
  ).pipe(Effect.andThen(hubPost("hub/place", { release: placementKey }).pipe(Effect.ignore)));
  return yield* Effect.gen(function* () {
    const view = yield* Effect.promise(() => loadView(config, localSnapshot()));
    const machine = view.entries.find(
      ({ snapshot }) => snapshot.environmentId === placed.environmentId,
    )?.snapshot;
    if (machine === undefined) {
      return yield* fail("orchestration_error", `${placed.label} left the fleet index.`);
    }
    if (!(machine.eligibility?.capabilities ?? []).includes(FLEET_SNAPSHOT_CAPABILITY)) {
      return yield* fail("invalid_request", `${machine.label} cannot start from this code yet.`);
    }
    const sha = yield* packForChild(caller, snapshotId);
    // The instance the hub admitted, not whichever instance of the driver the machine lists first.
    const admitted =
      placed.providerInstanceId === undefined
        ? target
        : { ...target, providerInstanceId: ProviderInstanceId.make(placed.providerInstanceId) };
    return yield* delegate(
      machine,
      { ...input, clientRequestId: key, ...(admitted === undefined ? {} : { target: admitted }) },
      { placementKey, start: { snapshotId, sha } },
    );
  }).pipe(Effect.tapError(() => giveBack));
});

/** Another machine's provider instances and models, as orchestrator_capabilities lists them. */
export const providers = Effect.fn("remoteTasks.providers")(function* (
  target: FleetSnapshot,
  search: string | undefined,
) {
  const { source } = yield* callingThread;
  return yield* ask<OrchestratorMcpCapabilitiesResult["providers"]>(target, "peer/providers", {
    source,
    ...(search === undefined ? {} : { search }),
  });
});

const ownerOf = Effect.fn("remoteTasks.ownerOf")(function* (taskId: string) {
  const parsed = parseRemoteTaskId(taskId);
  if (parsed === null) return yield* fail("task_not_found", `Task ${taskId} is malformed.`);
  const target =
    (yield* resolveMachine(parsed.environmentId)) ??
    // An Auto child placed on this machine runs the fleet path too.
    localSnapshot();
  if (target === null) return yield* fail("task_not_found", `Task ${taskId} is not known here.`);
  return { target, threadId: ThreadId.make(parsed.threadId) };
});

export const status = Effect.fn("remoteTasks.status")(function* (taskId: string) {
  const { caller, source } = yield* callingThread;
  const { target, threadId } = yield* ownerOf(taskId);
  const result = yield* ask<Result>(target, "peer/task", { source, threadId });
  if (!isTerminal(result.status)) return result;
  return yield* takeResult(target, source, yield* checkoutOf(caller), result);
});

export const cancel = Effect.fn("remoteTasks.cancel")(function* (
  input: OrchestratorMcpTaskCancelInput,
) {
  const { source } = yield* callingThread;
  const { target, threadId } = yield* ownerOf(input.taskId);
  const cancelled = yield* ask<OrchestratorMcpTaskCancelResult>(target, "peer/task-cancel", {
    source,
    threadId,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });
  // The child dropped its delivery: no result will come to let go of the code held for it.
  const config = fleetConfig();
  if (config !== null) {
    yield* Effect.promise(() =>
      releaseSnapshots(config.userdataDir, {
        snapshotId: threadId,
        maxAgeMs: FOLLOWED_MS,
        now: Date.now(),
      }).catch(() => undefined),
    );
  }
  return cancelled;
});

// ── Both machines: the peer routes ──────────────────────────────────────

/** Auto children whose start is in progress in this process. */
const starting = new Set<string>();
/** Set when the peer routes are built: starts a pending Auto child (the delivery sweep retries). */
let startHook: ((threadId: ThreadId) => Effect.Effect<void, OrchestratorMcpFailure>) | null = null;

type Threads = ThreadManagementService.ThreadManagementService["Service"];

/**
 * Child side: where a task stands, judged as T3 judges a local one. An agent that waits for a
 * command it started ends its turn long before the work is done, so the task ends with the run
 * that leaves nothing running or awaited (`resultRun`). That first result stands, whatever the
 * child does before or after the parent takes it.
 */
const taskProgress = Effect.fn("remoteTasks.taskProgress")(function* (
  threads: Threads,
  userdataDir: string | null,
  threadId: ThreadId,
) {
  const records = yield* threads.getThreadRecords(
    threadId,
    ["runs", "messages", "subagents", "providerThreads", "runtimeRequests"],
    { messageRoles: ["user"], omitSettledSubagents: true },
  );
  const at = (workState: Result["workState"], resultRun?: OrchestrationV2Run) => ({
    records,
    workState,
    resultRun,
  });
  const entry = userdataDir === null ? undefined : readPending(userdataDir)[threadId];
  const end = userdataDir === null ? {} : taskEndOf(userdataDir, threadId);
  const taken = records.runs.find((run) => run.id === end.resultRunId);
  if (taken !== undefined) return at("result_available", taken);
  const { state, resultRun, onlyAwaitsUserRun } = delegatedTaskProgress(records, {
    unsettled: entry !== undefined,
  });
  const ended = state === "result_available" || (end.cancelled === true && onlyAwaitsUserRun);
  if (!ended || resultRun === undefined) return at(state);
  // A turn cut by a restart may still be continued.
  if (yield* threads.delegatedTaskResultPending(threadId)) return at("working");
  if (userdataDir !== null) updateTaskEnd(userdataDir, threadId, { resultRunId: resultRun.id });
  return at("result_available", resultRun);
});

/** Child side: what a run reported, or the task's report before it when it ended without a word. */
const reportOf = Effect.fn("remoteTasks.reportOf")(function* (
  threads: Threads,
  threadId: ThreadId,
  records: Effect.Success<ReturnType<typeof taskProgress>>["records"],
  run: OrchestrationV2Run,
) {
  const runs = delegatedTaskReportRuns(records, run);
  const runIds = [run, ...runs].map((candidate) => candidate.id);
  const said = yield* threads.getThreadRecords(
    threadId,
    ["messages", "turnItems", "providerTurns"],
    {
      messageRoles: ["assistant"],
      messageRunIds: runIds,
      turnItemRunIds: runIds,
      providerTurnAttemptIds: run.activeAttemptId == null ? [] : [run.activeAttemptId],
      turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
    },
  );
  return subagentResultForRun(
    { ...said, messages: [...records.messages, ...said.messages], runs },
    run,
  ).text;
});

/**
 * Child side: the child's branch tip plus a commit of what it left uncommitted, held under a ref
 * for the parent and fixed in the pending record. A tree that cannot be snapshotted (a merge
 * conflict) still sends its tip; when nothing can be held this fails and nothing is delivered.
 */
export const workBack = Effect.fn("remoteTasks.workBack")(function* (
  userdataDir: string | null,
  threadId: string,
  shell: { readonly worktreePath: string | null },
) {
  const stored = userdataDir === null ? undefined : readPending(userdataDir)[threadId];
  if (stored?.result !== undefined) return stored.result;
  const taken = userdataDir === null ? undefined : taskEndOf(userdataDir, threadId).work;
  if (taken !== undefined) return taken;
  const services = gitServices();
  const cwd = shell.worktreePath;
  if (cwd === null || services === null) return null;
  const result = yield* services.handoffGit
    .snapshot({ cwd, snapshotId: `result-${threadId}` })
    .pipe(
      Effect.map(({ topLevel, branch, tip, snapshot, uncommitted }): PendingResult => ({
        repo: topLevel,
        branch,
        head: tip,
        snapshotHead: uncommitted ? snapshot : null,
      })),
      Effect.catch(() =>
        Effect.tryPromise({
          try: () => committedWork(cwd),
          catch: (cause) => new FleetOperationError({ cause }),
        }).pipe(
          Effect.map(({ topLevel, branch, tip }): PendingResult => ({
            repo: topLevel,
            branch,
            head: tip,
            snapshotHead: null,
          })),
        ),
      ),
      Effect.tap((work) =>
        Effect.tryPromise({
          try: () => holdRef(work.repo, resultRef(threadId), work.snapshotHead ?? work.head),
          catch: (cause) => new FleetOperationError({ cause }),
        }),
      ),
      Effect.mapError((error) =>
        fail(
          "orchestration_error",
          `Could not hold the task's work in ${cwd} (the result stays undelivered until it can be): ${error.message}`,
        ),
      ),
    );
  if (stored !== undefined && userdataDir !== null) {
    updatePending(userdataDir, (pending) => {
      if (pending[threadId] !== undefined) pending[threadId] = { ...pending[threadId], result };
    });
  }
  return result;
});

/** Child side: a delivered or dropped task's record, and the work ref held for it, let go. */
const forgetPending = (userdataDir: string, threadIds: ReadonlyArray<string>) => {
  const held: Array<{ readonly repo: string; readonly threadId: string }> = [];
  updatePending(userdataDir, (pending) => {
    for (const threadId of threadIds) {
      const work = pending[threadId]?.result;
      if (work !== undefined) {
        updateTaskEnd(userdataDir, threadId, { work });
        held.push({ repo: work.repo, threadId });
      }
      delete pending[threadId];
    }
  });
  return Effect.forEach(held, ({ repo, threadId }) =>
    Effect.promise(() => releaseResult(repo, threadId).catch(() => undefined)),
  );
};

export type PeerHandlers = ReadonlyMap<
  string,
  (body: unknown) => Effect.Effect<unknown, OrchestratorMcpFailure>
>;

/** Built once with the route layer, which captures the services. */
export const makePeerHandlers = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  // Optional, so test servers built without these services run without remote tasks.
  const [launchesOption, projectsOption, resolverOption] = yield* Effect.all([
    Effect.serviceOption(ThreadLaunch.ThreadLaunchService),
    Effect.serviceOption(ProjectStore.ProjectStoreV2),
    Effect.serviceOption(RepositoryIdentityResolver.RepositoryIdentityResolver),
  ]);
  if (
    Option.isNone(launchesOption) ||
    Option.isNone(projectsOption) ||
    Option.isNone(resolverOption)
  ) {
    const none: PeerHandlers = new Map();
    return none;
  }
  const launches = launchesOption.value;
  const projects = projectsOption.value;
  const resolver = resolverOption.value;
  const gitOption = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const handoffGitOption = yield* Effect.serviceOption(HandoffGit.HandoffGit);
  const workspaceFoldersOption = yield* Effect.serviceOption(WorkspaceFolders.WorkspaceFolders);
  if (Option.isSome(handoffGitOption) && Option.isSome(workspaceFoldersOption)) {
    captureGitServices({
      handoffGit: handoffGitOption.value,
      workspaceFolders: workspaceFoldersOption.value,
      projects,
      repositories: resolver,
    });
  }
  const unavailable = () => fail("orchestration_error", "Thread state is unavailable.");

  const project = Effect.fn("remoteTasks.project")(function* (repoKey: string) {
    const shells = yield* projects.listShells().pipe(Effect.mapError(unavailable));
    for (const shell of shells) {
      const identity =
        shell.repositoryIdentity ??
        (yield* resolver.resolve(shell.workspaceRoot).pipe(Effect.orElseSucceed(() => null)));
      if (identity !== null && repositoryGroupingKeyOf(identity) === repoKey) return shell;
    }
    return yield* fail("invalid_request", `No project here is a checkout of ${repoKey}.`);
  });

  const modelSelection = Effect.fn("remoteTasks.modelSelection")(function* (
    scope: ReturnType<typeof peerScope>,
    target: OrchestratorMcpTarget | undefined,
    parent: ModelSelection,
  ) {
    // Capabilities list a short model list; searching for the requested model finds it.
    const { providers } = yield* service.capabilities(
      scope,
      target?.model === undefined ? {} : { search: target.model },
    );
    const instanceId =
      target?.providerInstanceId ??
      (target?.driverKind === undefined
        ? parent.instanceId
        : providers.find((provider) => provider.driverKind === target.driverKind)
            ?.providerInstanceId);
    const provider = providers.find((candidate) => candidate.providerInstanceId === instanceId);
    if (provider === undefined) {
      const known = providers.map((candidate) => candidate.providerInstanceId).join(", ");
      return yield* fail(
        "provider_unavailable",
        `No provider instance ${instanceId ?? target?.driverKind} here; available: ${known}.`,
      );
    }
    const sameAsParent = provider.providerInstanceId === parent.instanceId;
    const model =
      target?.model ?? (sameAsParent ? parent.model : provider.models[0]?.id) ?? undefined;
    if (
      model === undefined ||
      (provider.models.length > 0 &&
        !provider.models.some((candidate) => candidate.id === model) &&
        (provider.omittedModels ?? 0) === 0)
    ) {
      return yield* fail(
        "model_unavailable",
        `Model ${model ?? "(none)"} is not offered by ${provider.providerInstanceId} here.`,
      );
    }
    const options =
      target?.options ?? (sameAsParent && model === parent.model ? parent.options : undefined);
    return {
      instanceId: provider.providerInstanceId,
      model,
      ...(options === undefined ? {} : { options }),
    } as ModelSelection;
  });

  const userdataDir = () => {
    const config = fleetConfig();
    return config === null ? null : config.userdataDir;
  };

  /** The task as the parent sees it. */
  const taskView = Effect.fn("remoteTasks.taskView")(function* (
    threadId: ThreadId,
    waitTimedOut = false,
  ) {
    const descriptor = yield* environment.getDescriptor;
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (shell === null || shell.deletedAt !== null) {
      return yield* fail("task_not_found", `Thread ${threadId} is not on this machine.`);
    }
    const { records, workState, resultRun } = yield* taskProgress(
      threads,
      userdataDir(),
      threadId,
    ).pipe(Effect.mapError(unavailable));
    const ordered = records.runs.toSorted((left, right) => left.ordinal - right.ordinal);
    const run = ordered[0];
    const latest = ordered.findLast((candidate) =>
      ThreadManagementService.isTerminalRunStatus(candidate.status),
    );
    const runStatus = OrchestratorMcpService.taskStatusForRun(resultRun ?? run);
    const status =
      resultRun !== undefined || runStatus === "queued" || runStatus === "starting"
        ? runStatus
        : "running";
    const reported = (candidate: OrchestrationV2Run) =>
      reportOf(threads, threadId, records, candidate).pipe(Effect.mapError(unavailable));
    const latestSummary = latest === undefined ? null : yield* reported(latest);
    const latestStatus =
      latest === undefined ? null : OrchestratorMcpService.taskStatusForRun(latest);
    const taskId = remoteTaskId(descriptor.environmentId, threadId);
    return {
      taskId,
      childThreadId: threadId,
      childRunId: run?.id ?? null,
      childNodeId: taskId,
      status,
      workState,
      hasPendingChildRuns: ordered
        .slice(1)
        .some((candidate) => !ThreadManagementService.isTerminalRunStatus(candidate.status)),
      latestTerminalRunId: latest?.id ?? null,
      latestTerminalStatus:
        latestStatus !== null && isTerminal(latestStatus)
          ? (latestStatus as NonNullable<Result["latestTerminalStatus"]>)
          : null,
      latestTerminalSummary: latestSummary,
      latestTerminalResultContextTransferId: null,
      providerInstanceId: shell.modelSelection.instanceId,
      model: shell.modelSelection.model,
      summary:
        resultRun === undefined
          ? null
          : resultRun.id === latest?.id
            ? latestSummary
            : yield* reported(resultRun),
      resultContextTransferId: null,
      // Answered on that machine; the parent cannot reach its requests from here.
      hasPendingQuestion:
        resultRun === undefined &&
        records.runtimeRequests.some(
          (request) =>
            request.kind === "user_input" &&
            request.status === "pending" &&
            request.responseCapability.type === "live",
        ),
      // Approvals are held on that machine too; nothing here can answer them.
      pendingApproval: null,
      waitTimedOut,
      machine: descriptor.label,
      link: formatThreadLink({ environmentId: descriptor.environmentId, threadId }, shell.title),
      ...workFields(
        resultRun === undefined ? null : yield* workBack(userdataDir(), threadId, shell),
      ),
    } satisfies Result;
  });

  /** An Auto child still fetching the parent's code, or that could not start. */
  const startingView = Effect.fn("remoteTasks.startingView")(function* (
    threadId: ThreadId,
    entry: PendingDelivery & { readonly start: PendingStart },
  ) {
    const descriptor = yield* environment.getDescriptor;
    const taskId = remoteTaskId(descriptor.environmentId, threadId);
    const failed = entry.startError !== undefined;
    return {
      taskId,
      childThreadId: threadId,
      childRunId: null,
      childNodeId: taskId,
      status: failed ? "failed" : "starting",
      workState: failed ? "result_available" : "working",
      hasPendingChildRuns: false,
      latestTerminalRunId: null,
      latestTerminalStatus: failed ? "failed" : null,
      latestTerminalSummary: entry.startError ?? null,
      latestTerminalResultContextTransferId: null,
      providerInstanceId: entry.start.modelSelection.instanceId,
      model: entry.start.modelSelection.model,
      summary: entry.startError ?? null,
      resultContextTransferId: null,
      hasPendingQuestion: false,
      pendingApproval: null,
      waitTimedOut: false,
      machine: descriptor.label,
      link: formatThreadLink(
        { environmentId: descriptor.environmentId, threadId },
        entry.start.title,
      ),
    } satisfies Result;
  });

  const notStarted = (threadId: string) => {
    const dir = userdataDir();
    const entry = dir === null ? undefined : readPending(dir)[threadId];
    return entry?.start === undefined ? null : { ...entry, start: entry.start };
  };

  /** Child side of Auto: fetch the parent's code, then launch the thread on that exact commit. */
  const startChild = Effect.fn("remoteTasks.startChild")(function* (threadId: ThreadId) {
    const config = fleetConfig();
    const entry = notStarted(threadId);
    if (config === null || entry === null || entry.startError !== undefined) return;
    if (starting.has(threadId)) return;
    starting.add(threadId);
    const { start, source } = entry;
    const outcome = yield* Effect.gen(function* () {
      const view = yield* Effect.promise(() => loadView(config, localSnapshot()));
      const parentMachine = view.entries.find(
        ({ snapshot }) => snapshot.environmentId === source.environmentId,
      )?.snapshot;
      // Not in the index right now: a later sweep tries again.
      if (parentMachine === undefined) return null;
      const target = (yield* projects.listShells().pipe(Effect.mapError(unavailable))).find(
        (shell) => shell.id === start.projectId,
      );
      if (target === undefined) {
        return yield* fail("invalid_request", "The project the task was placed in is gone here.");
      }
      const repo = target.workspaceRoot;
      yield* Effect.tryPromise({
        try: () =>
          receiveCode({
            config,
            url: `${parentMachine.baseUrl}/fork/fleet/peer/snapshot`,
            body: { snapshotId: start.snapshotId },
            repo,
            expected: start.sha,
          }),
        catch: (cause) =>
          fail(
            "orchestration_error",
            `Could not fetch the parent's code: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
      });
      yield* launches
        .launch({
          commandId: CommandId.make(start.commandId),
          threadId,
          projectId: target.id,
          title: start.title,
          modelSelection: start.modelSelection,
          runtimeMode: start.runtimeMode,
          interactionMode: start.interactionMode,
          workspaceStrategy: { type: "worktree", baseRef: start.sha, startFromOrigin: false },
          remoteParentThreadId: ThreadId.make(source.threadId),
          ...(source.claudeOnly === true ? { tags: [CLAUDE_ONLY_TAG] } : {}),
          initialMessage: {
            messageId: MessageId.make(start.commandId),
            text: start.text,
            attachments: [],
          },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError((error) =>
            fail("orchestration_error", `Could not start the task: ${error.message}`),
          ),
        );
      yield* Effect.promise(() => releaseReceived(repo, start.sha).catch(() => undefined));
      return "launched" as const;
    }).pipe(
      Effect.catch((error) => Effect.succeed({ error: error.message })),
      Effect.ensuring(Effect.sync(() => starting.delete(threadId))),
    );
    if (outcome === null) return;
    updatePending(config.userdataDir, (pending) => {
      const current = pending[threadId];
      if (current === undefined) return;
      const { start: _, ...rest } = current;
      pending[threadId] = outcome === "launched" ? rest : { ...current, startError: outcome.error };
    });
  });
  startHook = startChild;

  // With no base from the parent, the project checkout's HEAD here may be weeks
  // old (nothing pulls it), so start from the remote's default branch instead.
  const defaultBranchStart = Effect.fn("remoteTasks.defaultBranchStart")(function* (cwd: string) {
    const fallback = { baseRef: "HEAD", startFromOrigin: false };
    if (Option.isNone(gitOption)) return fallback;
    const git = gitOption.value;
    const remote = yield* git.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
    if (remote === null) return fallback;
    const branch = yield* git
      .resolveDefaultBranchName(cwd, remote)
      .pipe(Effect.orElseSucceed(() => null));
    return branch === null ? fallback : { baseRef: `${remote}/${branch}`, startFromOrigin: true };
  });

  const acceptDelegation = Effect.fn("remoteTasks.acceptDelegation")(function* (body: unknown) {
    const input = yield* decode(PeerDelegate)(body);
    const descriptor = yield* environment.getDescriptor;
    const scope = peerScope(descriptor.environmentId, input.source);
    // The parent's own modes are the ceiling, as for any peer request.
    yield* resolveRuntimeMode(input.source.runtimeMode, input.runtimeMode);
    const target = yield* project(input.repoKey);
    const selection = yield* modelSelection(scope, input.target, input.parentModelSelection);
    const commandId = CommandId.make(
      `fleet-delegate:${NodeCrypto.createHash("sha256")
        .update(`${input.source.environmentId}\n${input.source.threadId}\n${input.key}`)
        .digest("hex")
        .slice(0, 32)}`,
    );
    if (input.start !== undefined) {
      // Auto: answer now; the child fetches the parent's code and launches in the background.
      const threadId = autoChildThreadId(
        input.source.environmentId,
        input.source.threadId,
        input.key,
      );
      const dir = userdataDir();
      if (dir === null) return yield* fail("invalid_request", "The fleet is not configured here.");
      const start: PendingStart = {
        snapshotId: input.start.snapshotId,
        sha: input.start.sha,
        projectId: target.id,
        title: input.title,
        text: `[Delegated task from ${input.source.label}, thread "${input.source.title}". Your final message is sent back to that thread as the task result. You run in a fresh worktree of the parent's exact code (its HEAD, unpushed commits and uncommitted edits, as commit ${input.start.sha.slice(0, 12)}). Commit your work on this branch; whatever you leave uncommitted is carried back too.]\n\n${input.task}`,
        commandId,
        modelSelection: selection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      };
      updatePending(dir, (pending) => {
        pending[threadId] ??= {
          source: input.source,
          createdAt: Date.now(),
          ...(input.placementKey === undefined ? {} : { placementKey: input.placementKey }),
          start,
        };
      });
      const entry = notStarted(threadId);
      if (entry === null) return yield* taskView(threadId);
      yield* startChild(threadId).pipe(Effect.ignore, Effect.forkDetach);
      return yield* startingView(threadId, entry);
    }
    const workspaceStrategy = {
      type: "worktree" as const,
      ...(input.baseRef !== null
        ? { baseRef: input.baseRef, startFromOrigin: true }
        : yield* defaultBranchStart(target.workspaceRoot)),
    };
    const launched = yield* launches
      .launch({
        commandId,
        projectId: target.id,
        title: input.title,
        modelSelection: selection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        workspaceStrategy,
        remoteParentThreadId: ThreadId.make(input.source.threadId),
        ...(input.source.claudeOnly === true ? { tags: [CLAUDE_ONLY_TAG] } : {}),
        initialMessage: {
          messageId: MessageId.make(commandId),
          text: `[Delegated task from ${input.source.label}, thread "${input.source.title}". Your final message is sent back to that thread as the task result. You run in a fresh worktree of ${workspaceStrategy.baseRef}: the parent's uncommitted or unpushed work is not here.]\n\n${input.task}`,
          attachments: [],
        },
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(
        Effect.mapError((error) =>
          fail("orchestration_error", `Could not start the task: ${error.message}`),
        ),
      );
    const threadId = launched.projection.thread.id;
    const dir = userdataDir();
    if (dir !== null) {
      updatePending(dir, (pending) => {
        pending[threadId] ??= { source: input.source, createdAt: Date.now() };
      });
    }
    return yield* taskView(threadId);
  });

  const readTask = Effect.fn("remoteTasks.readTask")(function* (body: unknown) {
    const input = yield* decode(PeerTask)(body);
    const { environmentId } = yield* environment.getDescriptor;
    const waiting = notStarted(input.threadId);
    // An acknowledgement comes from the parent's server, which tells no agent what it gets back.
    if (input.acknowledge !== true) {
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(unavailable));
      const target = shell ?? {
        id: input.threadId,
        tags: waiting?.source.claudeOnly === true ? [CLAUDE_ONLY_TAG] : [],
      };
      yield* refuseHidden(peerScope(environmentId, input.source), target);
    }
    if (waiting !== null) {
      const dir = userdataDir();
      if (input.acknowledge === true && waiting.startError !== undefined && dir !== null) {
        updatePending(dir, (pending) => {
          delete pending[input.threadId];
        });
      }
      return yield* startingView(input.threadId, waiting);
    }
    let timedOut = false;
    if (input.waitMs !== undefined && input.waitMs > 0) {
      const descriptor = yield* environment.getDescriptor;
      const waited = yield* service.waitForThread(
        peerScope(descriptor.environmentId, input.source),
        { threadId: input.threadId, timeoutMs: input.waitMs, untilDelegatedWorkSettled: true },
      );
      timedOut = waited.timedOut;
    }
    const result = yield* taskView(input.threadId, timedOut);
    const dir = userdataDir();
    if (input.acknowledge === true && isTerminal(result.status) && dir !== null) {
      yield* forgetPending(dir, [input.threadId]);
    }
    return result;
  });

  const cancelTask = Effect.fn("remoteTasks.cancelTask")(function* (body: unknown) {
    const input = yield* decode(PeerTaskCancel)(body);
    const descriptor = yield* environment.getDescriptor;
    const interrupted = yield* service.interruptThread(
      peerScope(descriptor.environmentId, input.source),
      {
        threadId: input.threadId,
        // Between turns only the command it waits for is running; an interrupt would leave that.
        stop: true,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    );
    const taskId = remoteTaskId(descriptor.environmentId, input.threadId);
    const dir = userdataDir();
    if (dir !== null) updateTaskEnd(dir, input.threadId, { cancelled: true });
    const status = (yield* taskView(input.threadId)).status;
    if (dir !== null) yield* forgetPending(dir, [input.threadId]);
    return {
      taskId,
      status:
        interrupted.status === "interrupt_requested" || !isTerminal(status)
          ? "cancel_requested"
          : (status as Exclude<OrchestratorMcpTaskCancelResult["status"], "cancel_requested">),
    } satisfies OrchestratorMcpTaskCancelResult;
  });

  const listProviders = Effect.fn("remoteTasks.listProviders")(function* (body: unknown) {
    const input = yield* decode(PeerProviders)(body);
    const descriptor = yield* environment.getDescriptor;
    return (yield* service.capabilities(
      peerScope(descriptor.environmentId, input.source),
      input.search === undefined ? {} : { search: input.search },
    )).providers;
  });

  /** Parent machine: the lifecycle of each named thread here, subagents included. */
  const threadLifecycles = Effect.fn("remoteTasks.threadLifecycles")(function* (body: unknown) {
    const input = yield* decode(PeerThreadLifecycles)(body);
    const answer: Record<string, FleetLifecycle> = {};
    for (const threadId of input.threadIds) {
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (shell !== null && shell.deletedAt === null) answer[threadId] = lifecycleOf(shell);
    }
    return answer;
  });

  /** Parent machine: a child elsewhere finished; wake the parent thread with its result. */
  const acceptResult = Effect.fn("remoteTasks.acceptResult")(function* (body: unknown) {
    const input = yield* decode(PeerTaskResult)(body);
    const descriptor = yield* environment.getDescriptor;
    const parent = yield* threads
      .getThreadShell(input.parentThreadId)
      .pipe(Effect.mapError(unavailable));
    if (parent === null || parent.deletedAt !== null) {
      return yield* fail("thread_not_found", `Thread ${input.parentThreadId} is gone.`);
    }
    const owner = parseRemoteTaskId(input.taskId);
    const config = fleetConfig();
    // The parent's wake is what acknowledges a delivered result: the child drops it on this reply.
    const wake = (ref: string | undefined) => {
      const work =
        ref === undefined
          ? ""
          : `\nIts work is at ${ref} here${input.snapshotHead == null ? "" : " (its last commit holds what it left uncommitted)"}; read it with git log ${ref}.`;
      const summary = input.summary ?? "(no final message)";
      const message = `[Remote task on ${input.machine} ${input.status}: ${input.link}, taskId ${input.taskId}]${work}\n\n${
        summary.length > MAX_MESSAGE_CHARS
          ? `${summary.slice(0, MAX_MESSAGE_CHARS)}\n\n[truncated; read the rest with t3_fleet_thread_read]`
          : summary
      }`;
      // The parent's own result: delivered within the parent's own modes.
      return service.sendToThread(
        peerScope(descriptor.environmentId, {
          environmentId: descriptor.environmentId,
          label: input.machine,
          threadId: input.taskId,
          title: input.title,
          runtimeMode: parent.runtimeMode,
        }),
        { threadId: input.parentThreadId, message, mode: "auto", clientRequestId: input.key },
      );
    };
    if (owner === null || config === null) return yield* wake(undefined);
    const childMachine =
      input.head === undefined
        ? { baseUrl: "", label: input.machine, environmentId: owner.environmentId }
        : (yield* Effect.promise(() => loadView(config, localSnapshot()))).entries.find(
            ({ snapshot }) => snapshot.environmentId === owner.environmentId,
          )?.snapshot;
    if (childMachine === undefined) {
      return yield* fail("orchestration_error", `${input.machine} is not in the fleet index.`);
    }
    const childThreadId = ThreadId.make(owner.threadId);
    if (input.head === undefined) {
      // No work to fetch: the wake is the acknowledgement, given in this reply.
      return yield* importThenAcknowledge({
        config,
        child: childMachine,
        parentCheckout: "",
        result: { childThreadId },
        acknowledge: wake,
      });
    }
    const parentSource = {
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      threadId: parent.id,
      title: parent.title,
      runtimeMode: parent.runtimeMode,
    } satisfies PeerSource;
    return yield* importInBackground(input.key, {
      config,
      child: childMachine,
      parentCheckout: yield* checkoutOf(parent),
      result: {
        childThreadId,
        head: input.head,
        ...(input.snapshotHead == null ? {} : { snapshotHead: input.snapshotHead }),
      },
      // Woken, then the child is told the result was taken (as task_status does).
      acknowledge: (ref) =>
        wake(ref).pipe(
          Effect.andThen(
            ask<Result>(childMachine, "peer/task", {
              source: parentSource,
              threadId: childThreadId,
              acknowledge: true,
            }),
          ),
        ),
    });
  });

  return new Map<string, (body: unknown) => Effect.Effect<unknown, OrchestratorMcpFailure>>([
    ["peer/delegate", acceptDelegation],
    ["peer/providers", listProviders],
    ["peer/task", readTask],
    ["peer/task-cancel", cancelTask],
    ["peer/task-result", acceptResult],
    ["peer/thread-lifecycles", threadLifecycles],
  ]) satisfies PeerHandlers;
});

// ── Child machine: delivering results and following the parent ─────────

type ParentLifecycles = Readonly<Record<string, FleetLifecycle>>;

/**
 * Idle subagents here whose parent, on another machine, is settled or archived
 * there (a running child is settled on a later sweep, once its turn ends).
 * Each machine answers for its own threads, subagents included; a machine that
 * does not answer leaves its children as they are until a later sweep.
 */
export const remoteChildrenToSettle = Effect.fn("remoteTasks.remoteChildrenToSettle")(function* (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  machines: ReadonlyArray<FleetSnapshot>,
  ask: (
    machine: FleetSnapshot,
    parentIds: ReadonlyArray<string>,
  ) => Effect.Effect<ParentLifecycles | null>,
) {
  const local = new Set<string>(shells.map((shell) => shell.id));
  const children = shells.filter(
    (shell) =>
      shell.lineage.relationshipToParent === "subagent" &&
      shell.lineage.parentThreadId !== null &&
      !local.has(shell.lineage.parentThreadId) &&
      shell.deletedAt === null &&
      lifecycleOf(shell) === "idle",
  );
  if (children.length === 0) return [];
  const parentIds = [...new Set(children.map((shell) => shell.lineage.parentThreadId!))];
  const answers = yield* Effect.forEach(machines, (machine) => ask(machine, parentIds), {
    concurrency: "unbounded",
  });
  const ended = new Set(
    answers.flatMap((answer) =>
      Object.entries(answer ?? {}).flatMap(([threadId, lifecycle]) =>
        lifecycle === "settled" || lifecycle === "archived" ? [threadId] : [],
      ),
    ),
  );
  return children
    .filter((shell) => ended.has(shell.lineage.parentThreadId!))
    .map((shell) => shell.id);
});

/**
 * One pass over this machine's remote tasks, which sends each finished one's result to its parent
 * thread. It also runs on every terminal run of such a task. Null without a fleet.
 */
export const makeDelivery = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const config = readFleetConfig(NodePath.dirname(serverConfig.environmentIdPath));
  if (config === null) return null;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const lock = yield* Semaphore.make(1);

  const deliverOne = Effect.fn("remoteTasks.deliverOne")(
    function* (threadId: string, entry: PendingDelivery) {
      const descriptor = yield* environment.getDescriptor;
      const post = Effect.fn("remoteTasks.postResult")(function* (body: Record<string, unknown>) {
        const view = yield* Effect.promise(() => loadView(config, localSnapshot()));
        const parentMachine = view.entries.find(
          ({ snapshot }) => snapshot.environmentId === entry.source.environmentId,
        )?.snapshot;
        if (parentMachine === undefined) return null;
        const reply = (yield* Effect.tryPromise({
          try: () =>
            fleetRequest(config, `${parentMachine.baseUrl}/fork/fleet/peer/task-result`, {
              machine: descriptor.label,
              parentThreadId: entry.source.threadId,
              taskId: remoteTaskId(descriptor.environmentId, threadId),
              ...body,
            }),
          catch: (cause) => new FleetOperationError({ cause }),
        })) as PeerReply<unknown>;
        // The parent is fetching the work: it acknowledges the result once that is done.
        if (reply.ok) {
          return (reply.result as Partial<typeof IMPORTING> | null)?.importing === true
            ? null
            : ("drop" as const);
        }
        // A refusal (parent gone, modes) will not change on retry.
        return reply.failure.code !== "orchestration_error" ? ("drop" as const) : null;
      });
      const link = (title: string) =>
        formatThreadLink(
          { environmentId: descriptor.environmentId, threadId: ThreadId.make(threadId) },
          title,
        );
      if (entry.start !== undefined) {
        if (starting.has(threadId)) return null;
        const startError =
          entry.startError ??
          (Date.now() - entry.createdAt > FOLLOWED_MS
            ? "The parent's code did not arrive before the task expired."
            : undefined);
        if (startError !== undefined) {
          if (entry.startError === undefined) {
            updatePending(config.userdataDir, (pending) => {
              const current = pending[threadId];
              if (current !== undefined) pending[threadId] = { ...current, startError };
            });
          }
          return yield* post({
            title: entry.start.title,
            link: link(entry.start.title),
            status: "failed",
            summary: startError,
            key: `fleet-task-start:${descriptor.environmentId}:${threadId}`,
          });
        }
        // Still waiting for the parent's code: (re)start it outside the sweep's lock.
        if (startHook !== null) {
          yield* startHook(ThreadId.make(threadId)).pipe(Effect.ignore, Effect.forkDetach);
        }
        return null;
      }
      const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
      if (shell === null || shell.deletedAt !== null) return "drop" as const;
      const { records, resultRun } = yield* taskProgress(threads, config.userdataDir, shell.id);
      if (resultRun === undefined) {
        if (Date.now() - entry.createdAt <= FOLLOWED_MS) return null;
        return yield* post({
          title: shell.title,
          link: link(shell.title),
          status: `still working after ${FOLLOWED_DAYS} days`,
          summary: "Its result will not arrive by itself any more; task_status still reads it.",
          key: `fleet-task-overdue:${descriptor.environmentId}:${threadId}`,
        });
      }
      const work = yield* workBack(config.userdataDir, threadId, shell);
      return yield* post({
        title: shell.title,
        link: link(shell.title),
        status: OrchestratorMcpService.taskStatusForRun(resultRun),
        summary: yield* reportOf(threads, shell.id, records, resultRun),
        key: `fleet-task-result:${descriptor.environmentId}:${threadId}:${resultRun.id}`,
        ...workFields(work),
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("fleet remote task delivery failed", { threadId, cause }).pipe(
            Effect.as(null),
          ),
        ),
      ),
  );

  /** Settle each remote child whose parent was settled or archived on its machine. */
  const followParents = Effect.gen(function* () {
    const { threads: shells } = yield* orchestrator.getShellSnapshot({ location: "active" });
    const descriptor = yield* environment.getDescriptor;
    // The index only supplies addresses; each parent's state comes from its own machine.
    const view = yield* Effect.promise(() => loadView(config, localSnapshot()));
    const machines = view.entries
      .map(({ snapshot }) => snapshot)
      .filter((snapshot) => snapshot.environmentId !== descriptor.environmentId);
    const ask = (machine: FleetSnapshot, threadIds: ReadonlyArray<string>) =>
      Effect.tryPromise({
        try: () =>
          fleetRequest(config, `${machine.baseUrl}/fork/fleet/peer/thread-lifecycles`, {
            threadIds,
          }),
        catch: (cause) => new FleetOperationError({ cause }),
      }).pipe(
        Effect.flatMap((reply) => {
          const typed = reply as PeerReply<ParentLifecycles>;
          return typed.ok ? Effect.succeed(typed.result) : Effect.fail(typed.failure);
        }),
        // No answer is no evidence: its children stay as they are this sweep.
        Effect.orElseSucceed(() => null),
      );
    for (const threadId of yield* remoteChildrenToSettle(shells, machines, ask)) {
      yield* threads
        .closeThread({
          action: "settle",
          threadId,
          commandId: CommandId.make(`fleet-parent-settled:${NodeCrypto.randomUUID()}`),
          byOwnAgent: false,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("settling a remote child failed", { threadId, cause }),
          ),
        );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logDebug("following remote parents failed", { cause })),
  );

  const sweep = lock.withPermits(1)(
    Effect.gen(function* () {
      yield* followParents;
      const pending = readPending(config.userdataDir);
      const done: string[] = [];
      for (const [threadId, entry] of Object.entries(pending)) {
        if ((yield* deliverOne(threadId, entry)) === "drop") done.push(threadId);
      }
      if (done.length > 0) yield* forgetPending(config.userdataDir, done);
    }),
  );

  yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter(
      (event) =>
        event.type === "run.updated" &&
        ThreadManagementService.isTerminalRunStatus(event.payload.status) &&
        Object.hasOwn(readPending(config.userdataDir), event.payload.threadId),
    ),
    Stream.runForEach(() => sweep),
    Effect.ignore,
    Effect.forkScoped,
  );
  return sweep;
});

/** Delivery for as long as the server runs: a pass every 30 s covers retries and restarts. */
export const runDelivery = Effect.gen(function* () {
  const sweep = yield* makeDelivery;
  if (sweep !== null) yield* sweep.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(30))));
});
