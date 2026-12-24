// oxlint-disable effecttsgo/global-date-in-effect, effecttsgo/global-timers-in-effect, effecttsgo/node-builtin-import -- stamps fork records with wall-clock time; paces fork publishing with plain timers; uses Node built-ins outside the Effect runtime
/**
 * Fork: publishes this server's open and settled threads to the hub. Snapshots are rebuilt
 * from projections, never the live-tail event stream, so a restart publishes a full snapshot under
 * a new incarnation; events only trigger a republish. A failed publish waits for the heartbeat.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { publicTitle } from "../claudeOnly.ts";
import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { liveWork } from "../liveWork.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import {
  FleetOperationError,
  HEARTBEAT_MS,
  fleetRequest,
  readFleetConfig,
  type FleetConfig,
} from "./config.ts";
import { eligibilityOf, loadOf, readCiJobs } from "./load.ts";
import { pendingPlacements } from "./pendingTasks.ts";
import { carriesCode } from "./gitServices.ts";
import type { FleetLifecycle, FleetSnapshot, FleetThread } from "./model.ts";

const incarnation = NodeCrypto.randomUUID();
let seq = 0;
let config: FleetConfig | null = null;
let latest: FleetSnapshot | null = null;
let wake: (() => void) | null = null;
/** An event arrived since the loop last looked. */
let dirty = false;

interface PublisherServices {
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly resolver: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
  readonly environment: ServerEnvironment.ServerEnvironment["Service"];
  /** For Auto placement; a server without them publishes no load and takes no Auto child. */
  readonly placement: {
    readonly hostResources: HostResources.HostResources["Service"];
    readonly settings: ServerSettings.ServerSettingsService["Service"];
    readonly providers: ProviderRegistry["Service"];
    readonly sql: SqlClient.SqlClient;
  } | null;
}

export const fleetConfig = () => config;
export const configureFleet = (next: FleetConfig | null) => {
  config = next;
};
/** This server's latest snapshot, for tools answering locally. */
export const localSnapshot = () => latest;

const millis = (value: DateTime.Utc | null | undefined) =>
  value === null || value === undefined ? null : DateTime.toEpochMillis(value);

export function lifecycleOf(shell: OrchestrationV2ThreadShell): FleetLifecycle {
  if (shell.archivedAt !== null) return "archived";
  if (
    shell.settledOverride === "settled" ||
    (shell.settledAt !== null && shell.settledOverride !== "active")
  ) {
    return "settled";
  }
  return shell.activeRunId !== null ? "running" : "idle";
}

/**
 * Events that can change a thread's lifecycle, branch or checkout. Message
 * and turn-item updates stream during a turn and are left to the heartbeat.
 */
const LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  "run.created",
  "run.updated",
  "thread.created",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.metadata-updated",
  "thread.tags-updated",
]);

/** A checkout's repository does not change; resolving it can be slow (remote lookups). */
const repoKeys = new Map<string, string>();

/** Rebuild the snapshot from this server's projections. */
const buildSnapshot = Effect.fn("fork.fleet.buildSnapshot")(function* (
  services: PublisherServices,
) {
  const { orchestrator, projects, resolver, environment } = services;
  const descriptor = yield* environment.getDescriptor;
  const environmentId = descriptor.environmentId;
  let complete = true;
  const [active, projectShells] = yield* Effect.all([
    orchestrator.getShellSnapshot({ location: "active" }),
    projects.listShells(),
  ]).pipe(
    Effect.catch(() => {
      complete = false;
      return Effect.succeed([{ threads: [] }, []] as const);
    }),
  );
  const roots = new Map(projectShells.map((project) => [project.id, project.workspaceRoot]));
  const shells = active.threads.filter(
    (shell) => shell.deletedAt === null && shell.lineage.relationshipToParent !== "subagent",
  );
  const threads: FleetThread[] = [];
  for (const shell of shells) {
    const path = shell.worktreePath ?? roots.get(shell.projectId) ?? null;
    // A missing identity is retried (a new worktree may not be a git checkout yet).
    if (path !== null && !repoKeys.has(path)) {
      const identity = yield* resolver
        .resolve(path)
        .pipe(Effect.timeoutOption(HEARTBEAT_MS), Effect.map(Option.getOrNull));
      if (identity !== null) repoKeys.set(path, repositoryGroupingKeyOf(identity));
    }
    const times = [
      millis(shell.latestRunStartedAt),
      millis(shell.latestRunCompletedAt),
      millis(shell.latestUserMessageAt),
    ].filter((value): value is number => value !== null);
    threads.push({
      environmentId,
      threadId: shell.id,
      title: publicTitle(shell),
      projectId: shell.projectId,
      repoKey: path === null ? null : (repoKeys.get(path) ?? null),
      branch: shell.branch,
      checkoutKey: path === null ? null : `${environmentId}:${path}`,
      lifecycle: lifecycleOf(shell),
      runtimeMode: shell.runtimeMode,
      providerInstanceId: shell.providerInstanceId,
      model: shell.modelSelection.model,
      lastActivityAt: times.length === 0 ? null : Math.max(...times),
    });
  }
  // Every project counts for Auto, not only those with active threads (an idle machine has none).
  const projectRepoKeys: Array<{ readonly projectId: ProjectId; readonly repoKey: string }> = [];
  for (const project of projectShells) {
    if (project.repositoryIdentity != null) {
      projectRepoKeys.push({
        projectId: project.id,
        repoKey: repositoryGroupingKeyOf(project.repositoryIdentity),
      });
      continue;
    }
    if (!repoKeys.has(project.workspaceRoot)) {
      const identity = yield* resolver
        .resolve(project.workspaceRoot)
        .pipe(Effect.timeoutOption(HEARTBEAT_MS), Effect.map(Option.getOrNull));
      if (identity !== null) repoKeys.set(project.workspaceRoot, repositoryGroupingKeyOf(identity));
    }
    const key = repoKeys.get(project.workspaceRoot);
    if (key !== undefined) projectRepoKeys.push({ projectId: project.id, repoKey: key });
  }
  const placement = yield* placementFacts(services.placement, descriptor, projectRepoKeys);
  seq += 1;
  return {
    environmentId,
    label: descriptor.label,
    baseUrl: config!.selfUrl,
    incarnation,
    seq,
    complete,
    threads,
    ...placement,
  } satisfies FleetSnapshot;
});

/** Load and eligibility for Auto placement; left out when any part cannot be read. */
const placementFacts = Effect.fn("fork.fleet.placementFacts")(function* (
  services: PublisherServices["placement"],
  descriptor: Parameters<typeof eligibilityOf>[0]["descriptor"],
  projects: Parameters<typeof eligibilityOf>[0]["projects"],
) {
  if (services === null || !carriesCode()) return {};
  return yield* Effect.gen(function* () {
    const [pressure, resources, settings, providers, work, busyCiJobs] = yield* Effect.all([
      services.hostResources.readPressure,
      services.hostResources.read,
      services.settings.getSettings,
      services.providers.getProviders,
      liveWork.pipe(Effect.provideService(SqlClient.SqlClient, services.sql)),
      Effect.promise(readCiJobs),
    ]);
    return {
      load: loadOf({
        pressure,
        resources,
        liveWork: work,
        busyCiJobs,
        placements: pendingPlacements(config!.userdataDir),
      }),
      eligibility: eligibilityOf({ descriptor, settings, projects, providers }),
    };
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logDebug("fleet placement facts failed", { cause }).pipe(Effect.as({})),
    ),
  );
});

const lifecycleKey = (snapshot: FleetSnapshot) =>
  snapshot.threads
    .map((thread) => `${thread.threadId}:${thread.lifecycle}:${thread.title}`)
    .sort()
    .join("|");

/**
 * What servers from before 2026-12-22 still expect: their hub refuses a snapshot without these
 * fields, and their tools read them. Remove it, and `hub/publish` keeping the body as sent, once
 * every machine runs a newer release.
 */
const forOlderServers = (snapshot: FleetSnapshot) => ({
  ...snapshot,
  lastScanAt: null,
  checkouts: [],
  threads: snapshot.threads.map((thread) => ({ ...thread, intents: [], intentsAt: null })),
});

const publish = (snapshot: FleetSnapshot) =>
  Effect.tryPromise({
    try: () =>
      fleetRequest(config!, `${config!.hubUrl}/fork/fleet/hub/publish`, forOlderServers(snapshot)),
    catch: (cause) => new FleetOperationError({ cause }),
  }).pipe(
    Effect.catch((error) => Effect.logDebug("fleet publish failed", { error: String(error) })),
  );

/** The background loop, forked for the server's lifetime. */
export const runPublisher = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  configureFleet(readFleetConfig(NodePath.dirname(serverConfig.environmentIdPath)));
  if (config === null) return;
  // Optional, so test servers built without these stores simply run without the fleet.
  const [orchestratorOption, projectsOption, resolverOption] = yield* Effect.all([
    Effect.serviceOption(Orchestrator.OrchestratorV2),
    Effect.serviceOption(ProjectStore.ProjectStoreV2),
    Effect.serviceOption(RepositoryIdentityResolver.RepositoryIdentityResolver),
  ]);
  const [hostResources, settings, providers, sql] = yield* Effect.all([
    Effect.serviceOption(HostResources.HostResources),
    Effect.serviceOption(ServerSettings.ServerSettingsService),
    Effect.serviceOption(ProviderRegistry),
    Effect.serviceOption(SqlClient.SqlClient),
  ]);
  if (
    Option.isNone(orchestratorOption) ||
    Option.isNone(projectsOption) ||
    Option.isNone(resolverOption)
  ) {
    return;
  }
  const orchestrator = orchestratorOption.value;
  const services: PublisherServices = {
    orchestrator,
    projects: projectsOption.value,
    resolver: resolverOption.value,
    environment: yield* ServerEnvironment.ServerEnvironment,
    placement:
      Option.isSome(hostResources) &&
      Option.isSome(settings) &&
      Option.isSome(providers) &&
      Option.isSome(sql)
        ? {
            hostResources: hostResources.value,
            settings: settings.value,
            providers: providers.value,
            sql: sql.value,
          }
        : null,
  };
  // Subscribe before the first full build, so nothing between them is missed.
  yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter((event) => LIFECYCLE_EVENTS.has(event.type)),
    Stream.runForEach(() =>
      Effect.sync(() => {
        dirty = true;
        wake?.();
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  let lastHeartbeat = 0;
  let previousLifecycle = "";
  while (true) {
    dirty = false;
    const now = Date.now();
    const heartbeatDue = now - lastHeartbeat >= HEARTBEAT_MS;
    const snapshot = yield* buildSnapshot(services).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("fleet snapshot failed", { cause }).pipe(Effect.as(null)),
      ),
    );
    if (snapshot !== null) {
      latest = snapshot;
      const key = lifecycleKey(snapshot);
      if (heartbeatDue || key !== previousLifecycle) {
        yield* publish(snapshot);
        lastHeartbeat = now;
        previousLifecycle = key;
      }
    }
    // Sleep until the next heartbeat or the next domain event, whichever is first.
    if (dirty) continue;
    yield* Effect.callback<void>((resume) => {
      const timer = setTimeout(
        () => resume(Effect.void),
        Math.max(0, HEARTBEAT_MS - (Date.now() - lastHeartbeat)),
      );
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resume(Effect.void);
      };
      return Effect.sync(() => clearTimeout(timer));
    });
  }
});
