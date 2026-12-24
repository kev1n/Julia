/**
 * Fork: the one ranking Auto uses for a machine, shared by the composer and the fleet hub's
 * placement of agents' tasks and threads: a fair share by size (fewest running agents for its total
 * memory, counting the one to place), then most available memory, then fewest busy CI jobs, then
 * most free disk. Ties keep the caller's order.
 */
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";

/** The weight Auto uses for a machine that has no saved preference: laptops stay out. */
export function defaultAutoWeight(kind: EnvironmentMachineKind): number {
  return kind === "laptop" ? 0 : 50;
}

/** A machine's saved Auto weight (`autoWeight` in its server settings), or its kind's default. */
export function autoWeight(saved: number | null | undefined, kind: EnvironmentMachineKind): number {
  return saved ?? defaultAutoWeight(kind);
}

export interface MachineFacts {
  readonly environmentId: string;
  readonly label: string;
  readonly totalMemoryBytes: number;
  readonly availableMemoryBytes: number;
  /** Null where nobody counted them (the composer). */
  readonly busyCiJobs: number | null;
  readonly runningThreadCount: number;
  /** Null on servers that do not report free disk. */
  readonly freeDiskBytes: number | null;
}

export type MachineDecision =
  | { readonly kind: "chosen"; readonly environmentId: string; readonly reason: string }
  | { readonly kind: "none"; readonly reason: string };

/** Fewer first; an unknown count sorts as if equal, so it never decides. */
function compareFewer(left: number | null, right: number | null): number {
  return left === null || right === null ? 0 : left - right;
}

function compareDisk(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

/**
 * How full the machine is with one more agent. Whole GiB, because Linux reports slightly different
 * totals on equal machines, which would decide before their available memory could.
 */
const agentsForSize = (facts: MachineFacts) =>
  (facts.runningThreadCount + 1) / Math.round(facts.totalMemoryBytes / 1024 ** 3);

function compareMachines(left: MachineFacts, right: MachineFacts): number {
  return (
    agentsForSize(left) - agentsForSize(right) ||
    right.availableMemoryBytes - left.availableMemoryBytes ||
    compareFewer(left.busyCiJobs, right.busyCiJobs) ||
    compareDisk(left.freeDiskBytes, right.freeDiskBytes)
  );
}

/** Best first. */
export function rankMachines<T extends MachineFacts>(candidates: ReadonlyArray<T>): T[] {
  return candidates
    .map((facts, index) => ({ facts, index }))
    .sort((left, right) => compareMachines(left.facts, right.facts) || left.index - right.index)
    .map(({ facts }) => facts);
}

/** Why the winner beat the runner-up, naming the first rule that separated them. */
function reasonOver(winner: MachineFacts, runnerUp: MachineFacts | undefined): string {
  if (!runnerUp) return "only eligible machine";
  if (agentsForSize(winner) !== agentsForSize(runnerUp)) return "fewest agents for its size";
  if (winner.availableMemoryBytes !== runnerUp.availableMemoryBytes) return "most free memory";
  if (compareFewer(winner.busyCiJobs, runnerUp.busyCiJobs) !== 0) return "fewest busy CI jobs";
  if (compareDisk(winner.freeDiskBytes, runnerUp.freeDiskBytes) !== 0) return "most free disk";
  return `tied with ${runnerUp.label}`;
}

export function chooseAutoMachine(candidates: ReadonlyArray<MachineFacts>): MachineDecision {
  const [winner, runnerUp] = rankMachines(candidates);
  if (!winner) return { kind: "none", reason: "No eligible machine is online" };
  return {
    kind: "chosen",
    environmentId: winner.environmentId,
    reason: reasonOver(winner, runnerUp),
  };
}
