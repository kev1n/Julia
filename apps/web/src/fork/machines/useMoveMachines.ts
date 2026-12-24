/**
 * Fork: what a started thread's machine picker lists: its own machine and every other connected
 * one. Null while the thread cannot start a move or has nowhere to go. What stands in the way of
 * one machine (no link, no project, a running turn) is for upstream's dialog and server to say.
 */
import { useAtomValue } from "@effect/atom-react";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { EnvironmentOption } from "../../components/BranchToolbar.logic";
import { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import { useQuietThreadShell } from "../../state/entities";
import { canMoveThreadsAtom } from "../../state/threadHandoff";

export function useMoveMachines(
  threadRef: ScopedThreadRef,
  project: EnvironmentProject | null,
): readonly EnvironmentOption[] | null {
  const canMove = useAtomValue(canMoveThreadsAtom(threadRef.environmentId));
  const handoff = useQuietThreadShell(threadRef)?.handoff;
  // A draft's list holds every paired machine, with the ones that are not connected disabled.
  const machines = useLogicalProjectEnvironments(project, false, true);
  const connected = machines.filter((machine) => machine.disabled !== true);
  if (!canMove || !threadCanStartHandoff(handoff) || connected.length < 2) return null;
  return connected.map(({ detail: _detail, ...machine }) => machine);
}
