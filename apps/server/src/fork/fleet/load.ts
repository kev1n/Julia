// oxlint-disable effecttsgo/node-builtin-import -- counts CI processes with a plain `ps` outside the Effect runtime
/**
 * Fork: the load and eligibility a server publishes for Auto placement (`placement.ts`).
 * Pressure grades are T3's own (`HostResources`); running agents come from the same projections
 * as `liveWork.ts`; busy CI jobs are GitHub Actions `Runner.Worker` processes of any user.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import {
  isProviderAvailable,
  resolveEnvironmentMachineKind,
  type ServerProvider,
} from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import { autoWeight } from "@t3tools/shared/machineChoice";

import type { LiveWorkItem } from "../liveWork.ts";
import { HEARTBEAT_MS } from "./config.ts";
import { FLEET_SNAPSHOT_CAPABILITY, type FleetEligibility, type FleetLoad } from "./model.ts";

/** The executable a GitHub Actions runner starts for each job it is running. */
const CI_JOB_PROCESS = "Runner.Worker";

/** Processes named `Runner.Worker`; `ps` prints a full path on macOS and the name on Linux. */
function countCiJobs(psOutput: string): number {
  return psOutput.split("\n").filter((line) => NodePath.basename(line.trim()) === CI_JOB_PROCESS)
    .length;
}

export const readCiJobs = (): Promise<number> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "ps",
      ["-A", "-o", "comm="],
      // One heartbeat is the limit for any one fleet command (`config.ts`).
      { timeout: HEARTBEAT_MS },
      (error, stdout) => resolve(error === null ? countCiJobs(stdout) : 0),
    );
  });

/** Agent runs (one per thread) and provider-run subagents; commands and tool calls are not agents. */
function countRunningAgents(items: ReadonlyArray<LiveWorkItem>): number {
  const threadsWithRuns = new Set(
    items.filter((item) => item.kind.startsWith("run ")).map((item) => item.threadId),
  );
  return threadsWithRuns.size + items.filter((item) => item.kind === "subagent").length;
}

export function loadOf(input: {
  readonly pressure: HostPressure;
  readonly resources: HostResourcesSnapshot;
  readonly liveWork: ReadonlyArray<LiveWorkItem>;
  readonly busyCiJobs: number;
  readonly placements: {
    readonly launched: ReadonlyArray<string>;
    readonly starting: ReadonlyArray<string>;
  };
}): FleetLoad {
  return {
    memory: input.pressure.memory,
    cpu: input.pressure.cpu,
    io: input.pressure.io,
    disk: input.pressure.disk,
    availableMemoryBytes: input.resources.availableMemoryBytes,
    totalMemoryBytes: input.resources.totalMemoryBytes,
    freeDiskBytes: input.resources.freeDiskBytes ?? input.resources.diskFreeBytes ?? null,
    runningAgents: countRunningAgents(input.liveWork),
    busyCiJobs: input.busyCiJobs,
    placements: [...input.placements.launched],
    starting: [...input.placements.starting],
  };
}

/**
 * The same test the composer's `isAutoCandidate` applies to a provider, for one project: its own
 * settings may turn a provider off (or on) there, and a launch in that project checks the same.
 */
const usableIn = (
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId,
  provider: ServerProvider,
) =>
  resolveProjectProviderInstanceEnabled(settings, projectId, provider.instanceId) &&
  provider.installed &&
  provider.status !== "error" &&
  provider.auth.status !== "unauthenticated" &&
  isProviderAvailable(provider);

export function eligibilityOf(input: {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly settings: Pick<
    ServerSettings,
    "environmentIcon" | "autoWeight" | "providerInstances" | "projectSettingsOverrides"
  >;
  /** Each project here and the repository it is a checkout of, in the order a child picks one. */
  readonly projects: ReadonlyArray<{ readonly projectId: ProjectId; readonly repoKey: string }>;
  readonly providers: ReadonlyArray<ServerProvider>;
}): FleetEligibility {
  const machineKind = resolveEnvironmentMachineKind({
    environment: input.descriptor,
    settings: input.settings,
  });
  // A child starts in the first project of its repository (`remoteTasks.ts` `project`).
  const repositories = new Map<string, FleetEligibility["repositories"][number]>();
  for (const { projectId, repoKey } of input.projects) {
    if (repositories.has(repoKey)) continue;
    repositories.set(repoKey, {
      repoKey,
      providers: input.providers
        .filter((provider) => usableIn(input.settings, projectId, provider))
        .map((provider) => ({ instanceId: provider.instanceId, driver: provider.driver })),
    });
  }
  return {
    machineKind,
    autoWeight: autoWeight(input.settings.autoWeight, machineKind),
    repositories: [...repositories.values()].toSorted((left, right) =>
      left.repoKey.localeCompare(right.repoKey),
    ),
    capabilities: [FLEET_SNAPSHOT_CAPABILITY],
  };
}
