// oxlint-disable effecttsgo/node-builtin-import -- reads the captain's own files with Node built-ins outside the Effect runtime
/** Fork: who a captain is, for the threads of its crew. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Captain, CrewThreadRef } from "@t3tools/contracts/captain";
import type { CaptainBrief } from "@t3tools/contracts/crewBrief";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import { isClaudeOnly } from "../claudeOnly.ts";
import { readStore, refKey } from "./crewStore.ts";

export const crewRulesPath = (home: string) => NodePath.join(home, "CREW.md");

const readRules = (home: string | undefined) => {
  if (home === undefined) return "";
  try {
    return NodeFS.readFileSync(crewRulesPath(home), "utf8").trim();
  } catch {
    return "";
  }
};

export function briefOf(
  captain: Captain,
  thread: Pick<OrchestrationV2AppThread, "tags">,
): CaptainBrief {
  const rules = readRules(captain.home);
  return {
    name: captain.name,
    role: captain.role,
    ...(rules === "" ? {} : { rules }),
    ...(isClaudeOnly(thread) ? { claudeOnly: true } : {}),
  };
}

export type ReadShell<E> = (
  threadId: ThreadId,
) => Effect.Effect<OrchestrationV2ThreadShell | null, E>;

/** From the captain's thread when it is here, else what its machine last said of it. */
export const briefFor = Effect.fn("captains.briefFor")(function* <E>(
  captain: CrewThreadRef,
  here: EnvironmentId,
  getThreadShell: ReadShell<E>,
) {
  if (captain.environmentId !== here) return readStore().briefs[refKey(captain)];
  const shell = yield* getThreadShell(captain.threadId).pipe(Effect.orElseSucceed(() => null));
  return shell?.captain == null ? undefined : briefOf(shell.captain, shell);
});
