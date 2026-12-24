/** Fork: the Auto chip names the machine Auto chose, and its tooltip says why. */
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export function autoPlacementLabel(
  m: MessageResolver,
  input: {
    readonly placement: {
      readonly pending: boolean;
      readonly failed: boolean;
      readonly lastChosen: { readonly environmentId: string; readonly reason: string } | null;
    };
    /** The machine the draft is on once Auto resolved, else null. */
    readonly environmentId: string | null;
    readonly environments: ReadonlyArray<{
      readonly environmentId: string;
      readonly label: string;
    }>;
  },
): { readonly chip: string; readonly detail: string } {
  const { placement, environmentId } = input;
  const machine = input.environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  if (!machine) {
    const status = placement.pending
      ? "checking machines…"
      : placement.failed
        ? "no eligible machine online"
        : "";
    const chip = status ? `Auto · ${status}` : "Auto";
    return { chip, detail: chip };
  }
  const chosen = placement.lastChosen;
  return {
    chip: machine.label,
    detail:
      chosen?.environmentId === environmentId
        ? m(msg`Auto chose ${{ machine: machine.label }}: ${{ reason: chosen.reason }}`)
        : m(msg`Auto chose ${{ machine: machine.label }}`),
  };
}
