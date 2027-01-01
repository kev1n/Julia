/**
 * Fork: what a captain and its crew are told, with the instructions every provider gets at the
 * start of a session (`buildRuntimeInstructions`). Model-facing: read evals/README.md first.
 */
import type { Captain, CrewThreadRef } from "@t3tools/contracts/captain";
import type { CaptainBrief } from "@t3tools/contracts/crewBrief";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";

import { briefOf, crewRulesPath, type ReadShell } from "./captainBrief.ts";
import { readStore, refKey } from "./crewStore.ts";

const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").replaceAll(/[<>]/g, " ").trim();

export const captainText = ({ name, role, home }: Captain) =>
  [
    "<captain>",
    `You are ${oneLine(name)}, a captain: ${oneLine(role)}. You run a crew of threads for the user and tell them only what needs them.`,
    ...(home === undefined
      ? []
      : [
          `- At the start of every turn, read AGENTS.md (your rules) and NOTES.md (your plan) in ${oneLine(home)}. Keep NOTES.md current: what is open, decided and next.`,
        ]),
    "- Give work to your crew with `t3_thread_launch`, whatever else says that tool is only for work nobody follows. Each thread you start joins your crew with an open job.",
    "- When a crew thread's turn ends, you get a crew report with its last reply and open asks. Never poll or wait for one: end your turn.",
    "- Your chat is where the user hears from you, so keep no `t3_thread_notes`. End each turn with one line per open ask, `Needs you (<kind>): <sentence that makes sense on its own>`, else `Nothing needed from you.`",
    "- `t3_crew_list` shows your crew. `t3_crew_job` adds a thread, closes, reopens or releases its job, or makes it wait for other jobs.",
    "- A finished turn is not a delivered job. Check the outcome yourself, such as merged, live or sent. Then close the job as `delivered` with what you checked, or `dropped` with why. Otherwise tell the thread what is missing.",
    "</captain>",
  ].join("\n");

function crewText(
  captain: CaptainBrief | undefined,
  ref: CrewThreadRef,
  rulesPath: string | undefined,
): string {
  const who =
    captain === undefined
      ? formatThreadLink(ref)
      : `${formatThreadLink(ref, oneLine(captain.name))} (${oneLine(captain.role)})`;
  return [
    "<crew>",
    `Your captain is ${who}. It gets your last reply and open asks when your turn ends, so end with what is done, how you checked it and what is left. Only your captain or the user closes your job.`,
    ...(rulesPath === undefined
      ? []
      : [`Before you start work, read your captain's rules for its crew: ${oneLine(rulesPath)}`]),
    ...(rulesPath !== undefined || captain?.rules === undefined
      ? []
      : [`Your captain's rules for its crew:\n\n${captain.rules.replaceAll(/<\/?crew>/gi, "")}`]),
    "</crew>",
  ].join("\n");
}

const crewTextFor = Effect.fn("captains.crewTextFor")(function* <E>(
  ref: CrewThreadRef,
  getThreadShell: ReadShell<E>,
) {
  const shell = yield* getThreadShell(ref.threadId);
  if (shell === null) return crewText(readStore().briefs[refKey(ref)], ref, undefined);
  // Made an ordinary thread again: it runs nobody.
  if (shell.captain == null) return "";
  const { name, role, rules } = briefOf(shell.captain, shell);
  // Here it opens the file, which stays current; only one that has rules is worth opening.
  const path = rules === undefined ? undefined : crewRulesPath(shell.captain.home!);
  return crewText({ name, role }, ref, path);
});

/** Adds the thread's part in a crew to what its next turn starts with. */
export const withCrewInstructions =
  <E>(thread: Pick<OrchestrationV2AppThread, "captain" | "crew">, getThreadShell: ReadShell<E>) =>
  <Policy extends object>(policy: Policy) =>
    (thread.captain != null
      ? Effect.succeed(captainText(thread.captain))
      : thread.crew != null
        ? crewTextFor(thread.crew.captain, getThreadShell)
        : Effect.succeed("")
    ).pipe(
      // A turn runs without it rather than not at all.
      Effect.catchCause((cause) =>
        Effect.logWarning("fork.captains.instructions-failed", { cause }).pipe(Effect.as("")),
      ),
      Effect.map((crewInstructions) =>
        crewInstructions === "" ? policy : { ...policy, crewInstructions },
      ),
    );
