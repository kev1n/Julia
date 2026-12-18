/**
 * Fork: Auto's machine for a new thread: connected, hosting the project, provider usable
 * and on for Auto (weight 0, or a laptop with no saved preference, is off). Ranked by
 * `@t3tools/shared/machineChoice`, the rule the fleet hub also places delegated tasks by.
 * Each machine keeps its own weight in its server settings, so the hub reads the same value.
 */
import { type ServerConfig, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { autoWeight } from "@t3tools/shared/machineChoice";

type MachineServerConfig = Parameters<typeof resolveEnvironmentMachineKind>[0] & {
  readonly settings?: Pick<ServerConfig["settings"], "environmentIcon" | "autoWeight">;
};

/** A machine's Auto weight from its own server settings. */
export function machineAutoWeight(serverConfig: MachineServerConfig | null | undefined): number {
  return autoWeight(
    serverConfig?.settings?.autoWeight,
    resolveEnvironmentMachineKind(serverConfig ?? null),
  );
}

export const AUTO_PLACEMENT_DESCRIPTION =
  "New threads start on the eligible machine with the most free memory, then the fewest running threads, then the most free disk, using the provider account with the most session usage left. Laptops are Manual only until you set them; any other preference makes a machine eligible. Each machine keeps its own preference, and agents' Auto delegated tasks follow it too.";
