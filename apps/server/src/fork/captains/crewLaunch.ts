/**
 * Fork: a thread that a captain starts, or one of its crew starts, joins the crew as it is made
 * (`t3_thread_launch` and `create_threads`), on whichever machine it starts.
 */
import { type CrewJob, type CrewThreadRef } from "@t3tools/contracts/captain";
import { type CrewLaunch } from "@t3tools/contracts/crewBrief";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { briefFor, type ReadShell } from "./captainBrief.ts";
import { CrewFleet } from "./crewFleet.ts";
import { keepBrief } from "./crewStore.ts";

type Starter = Pick<OrchestrationV2AppThread, "id" | "captain" | "crew">;

const captainFor = (starter: Starter, here: EnvironmentId): CrewThreadRef | undefined =>
  starter.captain != null
    ? { environmentId: here, threadId: starter.id }
    : (starter.crew?.captain ?? undefined);

/** The job of a thread that `starter` starts here. */
export const crewOfStarter = (
  starter: Starter | undefined,
  here: EnvironmentId,
): { readonly crew?: CrewJob } => {
  const captain = starter === undefined ? undefined : captainFor(starter, here);
  return captain === undefined ? {} : { crew: { captain, state: "open" } };
};

/** Whether what it launches joins a crew. The captain's report is then the one word of its end. */
export const startsCrew = (starter: Starter) => starter.captain != null || starter.crew != null;

/** What goes with a launch in a linked environment. */
export const crewForLinkedLaunch = Effect.fn("captains.crewForLinkedLaunch")(function* <E>(
  getThreadShell: ReadShell<E>,
  starter: Starter,
  here: EnvironmentId,
) {
  const captain = captainFor(starter, here);
  if (captain === undefined) return {};
  if (!(yield* (yield* CrewFleet).isOn)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "This thread's crew cannot reach other machines: the fleet is not set up here. No thread was created. Pass this machine's environmentId to start it here.",
    });
  }
  const brief = yield* briefFor(captain, here, getThreadShell);
  return { crew: { captain, ...(brief === undefined ? {} : { brief }) } satisfies CrewLaunch };
});

/** The job of a thread launched here: by a thread here, or by one in the environment that called. */
export const crewOfLaunch = (
  scope: Pick<McpInvocationScope, "environmentId" | "client">,
  starter: Starter | undefined,
  sent: CrewLaunch | undefined,
): { readonly crew?: CrewJob } => {
  // Only a linked environment's word for it counts, as for `delegatedFrom`.
  if (scope.client?.linked !== true || sent === undefined) {
    return crewOfStarter(starter, scope.environmentId);
  }
  if (sent.brief !== undefined) keepBrief(sent.captain, sent.brief);
  return { crew: { captain: sent.captain, state: "open" } };
};
