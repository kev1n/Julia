/** Fork: a fleet machine as the hub holds it, for placement tests. */
import { FLEET_SNAPSHOT_CAPABILITY, type FleetEnvironmentEntry, type FleetLoad } from "./model.ts";

export const GB = 1024 ** 3;
export const REPO = "github.com/acme/app";
export const NOW = 1_000_000;

export function machine(
  label: string,
  load: Partial<FleetLoad> = {},
  eligibility: Partial<NonNullable<FleetEnvironmentEntry["snapshot"]["eligibility"]>> = {},
): FleetEnvironmentEntry {
  return {
    receivedAt: NOW,
    snapshot: {
      environmentId: `env-${label}`,
      label,
      baseUrl: `http://${label}:3773`,
      incarnation: "i",
      seq: 1,
      complete: true,
      threads: [],
      load: {
        memory: "none",
        cpu: "none",
        io: "none",
        disk: "none",
        availableMemoryBytes: 16 * GB,
        totalMemoryBytes: 32 * GB,
        freeDiskBytes: 100 * GB,
        runningAgents: 0,
        busyCiJobs: 0,
        placements: [],
        ...load,
      },
      eligibility: {
        machineKind: "mac-mini",
        autoWeight: 50,
        repositories: [
          { repoKey: REPO, providers: [{ instanceId: "claudeAgent", driver: "claudeAgent" }] },
        ],
        capabilities: [FLEET_SNAPSHOT_CAPABILITY],
        ...eligibility,
      },
    },
  };
}

/** Two 17 GB Mac minis and three 40 GB Linux PCs, idle. */
export const twoMinisThreePcs = () => [
  ...["mini-a", "mini-b"].map((label) =>
    machine(label, { totalMemoryBytes: 17 * GB, availableMemoryBytes: 10 * GB }),
  ),
  ...["pc-a", "pc-b", "pc-c"].map((label) =>
    machine(label, { totalMemoryBytes: 40 * GB, availableMemoryBytes: 30 * GB }),
  ),
];
