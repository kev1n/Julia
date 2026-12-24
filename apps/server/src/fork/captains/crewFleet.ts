/**
 * Fork: a captain and its crew may live on any machine of the fleet. A question about a thread goes
 * to the machine that owns it, over the fleet's peer route, or is answered here for its own.
 */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { askPeer } from "../fleet/peer.ts";
import { fleetConfig, localSnapshot } from "../fleet/publisher.ts";
import { loadView } from "../fleet/view.ts";
import { answerHere, type CrewPath } from "./crewHandlers.ts";

const notThere = (environmentId: string) =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: `Machine ${environmentId} does not answer right now.`,
  });

const view = Effect.promise(() => loadView(fleetConfig(), localSnapshot()));

/** The other machines. Tests put a second server here. */
export const CrewFleet = Context.Reference<{
  readonly isOn: Effect.Effect<boolean>;
  readonly machines: Effect.Effect<
    ReadonlyArray<{ readonly environmentId: string; readonly label: string }>
  >;
  readonly ask: (
    environmentId: string,
    path: CrewPath,
    body: unknown,
  ) => Effect.Effect<unknown, OrchestratorMcpFailure>;
}>("t3/fork/captains/CrewFleet", {
  defaultValue: () => ({
    isOn: Effect.sync(() => fleetConfig() !== null),
    machines: view.pipe(Effect.map(({ entries }) => entries.map(({ snapshot }) => snapshot))),
    ask: Effect.fn("CrewFleet.ask")(function* (environmentId, path, body) {
      const config = fleetConfig();
      const machine = (yield* view).entries.find(
        ({ snapshot }) => snapshot.environmentId === environmentId,
      )?.snapshot;
      if (config === null || machine === undefined) {
        return yield* notThere(environmentId);
      }
      return yield* askPeer<unknown>(config, machine, path, body);
    }),
  }),
});

/** Machines that did not answer in this round, so each costs it one timeout and not one a question. */
export const AwayMachines = Context.Reference<Set<string> | null>("t3/fork/captains/AwayMachines", {
  defaultValue: () => null,
});

/** Asks the machine that owns a thread, this one included. */
export const askOwner = Effect.fn("captains.askOwner")(function* (
  environmentId: string,
  path: CrewPath,
  body: unknown,
) {
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  if (environmentId === here) return yield* answerHere(path, body);
  const away = yield* AwayMachines;
  if (away?.has(environmentId)) return yield* notThere(environmentId);
  return yield* (yield* CrewFleet)
    .ask(environmentId, path, body)
    .pipe(
      Effect.tapError((error) =>
        Effect.sync(() => error.code === "orchestration_error" && away?.add(environmentId)),
      ),
    );
});

/** This machine first, then every other one the fleet knows. */
export const allMachines = Effect.gen(function* () {
  const self = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  const others = yield* (yield* CrewFleet).machines;
  return [
    { environmentId: self.environmentId, label: self.label },
    ...others.flatMap(({ environmentId, label }) =>
      environmentId === self.environmentId
        ? []
        : [{ environmentId: EnvironmentId.make(environmentId), label }],
    ),
  ];
});
