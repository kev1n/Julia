/** Fork: answering one ask, and the asks each machine reads from outside T3 (FORK.md "Captains"). */
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type * as Persistence from "../platform/persistence.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Each read runs the machine's own commands, so a client asks no more often than this. */
const OUTSIDE_ASKS_REFRESH_MS = 60_000;

export function createForkAskAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const outsideAsks = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:fork-asks:outside",
    tag: WS_METHODS.forkListOutsideAsks,
    refreshIntervalMs: OUTSIDE_ASKS_REFRESH_MS,
  });
  return {
    outsideAsks,
    answerThreadAsk: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-asks:answer-thread",
      tag: WS_METHODS.forkAnswerThreadAsk,
    }),
    answerOutsideAsk: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-asks:answer-outside",
      tag: WS_METHODS.forkAnswerOutsideAsk,
      onSettled: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(outsideAsks({ environmentId, input: {} }))),
    }),
  };
}
