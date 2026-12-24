/**
 * Fork: where a `t3_thread_launch` that names no environment runs (FORK.md "Auto for launched
 * threads"). A new worktree of a remote branch needs nothing of this machine, so the hub places it
 * like an Auto task and it goes to that machine over the environment link, as a launch with its
 * `environmentId` does.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- randomUUID names a reservation nothing replays
import * as NodeCrypto from "node:crypto";

import { EnvironmentId, GitRefName } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type * as Tool from "effect/ai/Tool";

import { runtimeModeRank } from "../../mcp/delegatedTaskModes.ts";
import { fencingLinkOrigin } from "../../mcp/linkOrigin.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { loadCaller } from "../../mcp/threadAccess.ts";
import type { ProjectToolkit } from "../../mcp/toolkits/project/tools.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import type { PlaceAnswer, PlaceRequest } from "./placement.ts";
import { fleetConfig } from "./publisher.ts";
import { hubPost } from "./remoteTasks.ts";

type LaunchInput = Tool.Parameters<typeof ProjectToolkit.tools.t3_thread_launch>;
type WorktreeStrategy = Extract<
  NonNullable<LaunchInput["workspaceStrategy"]>,
  { readonly type: "worktree" }
>;

const startsHere = (cause: unknown) =>
  Effect.logWarning("A launched thread was not placed and starts here", { cause });

/** Asks the hub for a machine; null without a fleet or an answer. Tests replace it. */
export const LaunchHub = Context.Reference<
  (request: PlaceRequest) => Effect.Effect<PlaceAnswer | null>
>("t3/fork/fleet/launchPlacement/LaunchHub", {
  defaultValue: () => (request) =>
    fleetConfig() === null
      ? Effect.succeed(null)
      : hubPost<PlaceAnswer>("hub/place", request).pipe(
          Effect.tapError(startsHere),
          Effect.orElseSucceed(() => null),
        ),
});

interface Placement {
  /** Undefined starts it here. */
  readonly environmentId?: EnvironmentId;
  readonly machine?: string;
  /** What the launch says there instead of what it said here. */
  readonly there?: Pick<LaunchInput, "projectId" | "modelSelection" | "workspaceStrategy">;
}
const HERE: Placement = {};

/**
 * Where each launch with a `clientRequestId` went, so a retry goes there too, however long after
 * the hub's reservation ended. The launch there then replays the first one. Calls with one key run
 * one at a time, so a second call finds where the first went. Kept in memory: the key includes the
 * caller's provider session, which does not outlive this process either.
 */
const launches = new Map<string, { readonly lock: Semaphore.Semaphore; placement?: Placement }>();

/**
 * The worktree's base as another machine can fetch it: `<remote>/<branch>` of the primary remote,
 * or no name for its default branch. Null when the base is only here.
 */
const remoteBase = Effect.fn("launchPlacement.remoteBase")(function* (
  cwd: string,
  baseRef: WorktreeStrategy["baseRef"],
  startFromOrigin: boolean,
) {
  if (baseRef === undefined) return {};
  const git = yield* GitVcsDriver.GitVcsDriver;
  const base = yield* git.resolveWorktreeBaseRemote({ cwd, refName: baseRef });
  if (base === null || base.remoteName !== (yield* git.resolvePrimaryRemoteName(cwd))) return null;
  const name = `${base.remoteName}/${base.branchName}`;
  if (baseRef !== name && !startFromOrigin) return null;
  const exists = (revision: string) =>
    git.resolveCommit({ cwd, revision }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  // Never pushed, or a commit rather than a branch.
  if (!(yield* exists(`refs/remotes/${name}`)) && (yield* exists(baseRef))) return null;
  return { baseRef: GitRefName.make(name) };
});

/** The linked machines where a thread may run in `mode`. */
const linkedMachines = Effect.fn("launchPlacement.linkedMachines")(function* (
  links: PeerLinks.PeerLinks["Service"],
  mode: RuntimeMode,
) {
  if (links.disabled !== undefined) return [];
  const found = yield* Effect.forEach(yield* links.names, (name) => links.get(name.environmentId));
  return found.flatMap(
    Option.match({
      onNone: () => [],
      onSome: ({ environmentId, access }) =>
        access !== "read-only" && runtimeModeRank(access) >= runtimeModeRank(mode)
          ? [environmentId]
          : [],
    }),
  );
});

const choose = Effect.fn("launchPlacement.choose")(function* (
  input: LaunchInput,
  strategy: WorktreeStrategy,
  key: string,
) {
  const context = yield* loadCaller();
  const { scope, caller } = context;
  const remotes = yield* Effect.all([
    Effect.serviceOption(PeerLinks.PeerLinks),
    Effect.serviceOption(RemoteDelegation.RemoteDelegation),
    Effect.serviceOption(RepositoryIdentityResolver.RepositoryIdentityResolver),
  ]).pipe(Effect.map(Option.all));
  if (
    scope.thread === undefined ||
    caller === undefined ||
    Option.isNone(remotes) ||
    // Tool switches name this machine's servers and skills, and do not travel.
    caller.toolOverrides !== undefined ||
    // Work a narrower link started may not use this machine's links.
    fencingLinkOrigin(context) !== undefined
  )
    return HERE;
  const [links, delegation, repositories] = remotes.value;
  const facts = yield* Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const project = yield* projects.getById(input.projectId ?? caller.projectId);
    if (Option.isNone(project)) return null;
    const cwd = project.value.workspaceRoot;
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    // An omitted startFromOrigin follows the setting, as the launch itself does.
    const startFromOrigin =
      strategy.startFromOrigin ??
      resolveProjectSettings(settings, project.value.id, project.value).settings
        .newWorktreesStartFromOrigin;
    const base = yield* remoteBase(cwd, strategy.baseRef, startFromOrigin);
    const repository = yield* repositories.resolve(cwd);
    const machines = yield* linkedMachines(links, input.runtimeMode ?? caller.runtimeMode);
    return base === null || repository === null || machines.length === 0
      ? null
      : { base, repoKey: repositoryGroupingKeyOf(repository), machines };
  }).pipe(
    Effect.tapError(startsHere),
    Effect.orElseSucceed(() => null),
  );
  if (facts === null) return HERE;
  const answer = yield* (yield* LaunchHub)({
    key: `${scope.environmentId}:${key}`,
    repoKey: facts.repoKey,
    providerInstanceId: (input.modelSelection ?? caller.modelSelection).instanceId,
    among: [scope.environmentId, ...facts.machines],
  });
  if (answer?.ok === false && answer.underPressure === true) {
    return yield* new OrchestratorMcpFailure({
      code: "provider_unavailable",
      message:
        "Every machine that can take this thread is under pressure. No thread was created. Start it later, or pass environmentId to start it on that machine anyway.",
    });
  }
  // No fleet, no answer, or no machine with Auto on that has the project and provider.
  if (answer === null || !answer.ok) return HERE;
  if (answer.environmentId === scope.environmentId) return { machine: answer.label };
  const environmentId = EnvironmentId.make(answer.environmentId);
  const inherited = yield* delegation
    .inheritedLaunch({ ...scope, thread: scope.thread }, environmentId, caller, facts.repoKey)
    .pipe(Effect.mapError((error) => failedOn(answer.label, error)));
  return {
    environmentId,
    machine: answer.label,
    there: {
      projectId: inherited.projectId,
      modelSelection: input.modelSelection ?? inherited.modelSelection,
      workspaceStrategy: { ...strategy, ...facts.base, startFromOrigin: true },
    },
  } satisfies Placement;
});

const failedOn = (machine: string, error: OrchestratorMcpFailure) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: `The fleet placed this thread on ${machine}: ${error.message}`,
  });

/** `run` starts the launch in a linked environment, or here without one. */
export const placeLaunch = Effect.fn("launchPlacement.placeLaunch")(function* <A extends object, R>(
  input: LaunchInput,
  run: (
    environmentId: EnvironmentId | undefined,
    input: LaunchInput,
  ) => Effect.Effect<A, OrchestratorMcpFailure, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const strategy = input.workspaceStrategy;
  if (
    scope.linkedEnvironments === false ||
    strategy?.type !== "worktree" ||
    // Folders of the project here, which the project there may not have.
    strategy.repositories !== undefined ||
    input.scratch === true ||
    (input.attachments?.length ?? 0) > 0 ||
    input.delegatedFrom !== undefined ||
    input.workflowRun !== undefined
  )
    return yield* run(undefined, input);
  const key = `${scope.requestNamespace}:${input.clientRequestId ?? NodeCrypto.randomUUID()}`;
  const launch = launches.get(key) ?? { lock: Semaphore.makeUnsafe(1) };
  if (input.clientRequestId !== undefined) launches.set(key, launch);
  return yield* Effect.gen(function* () {
    // Kept before the launch, whose answer may be lost.
    launch.placement ??= yield* choose(input, strategy, key);
    const { environmentId, machine, there } = launch.placement;
    if (environmentId === undefined || machine === undefined) {
      const launched = yield* run(undefined, input);
      return { ...launched, ...(machine === undefined ? {} : { machine }) };
    }
    return yield* run(environmentId, { ...input, ...there }).pipe(
      Effect.map((launched) => ({ ...launched, machine, environmentId })),
      Effect.catch((error) => {
        if (error.code !== "model_unavailable") return Effect.fail(failedOn(machine, error));
        // Its provider CLI may be older than the one here. The refusal created no thread.
        launch.placement = HERE;
        return run(undefined, input);
      }),
    );
  }).pipe(launch.lock.withPermits(1));
});
