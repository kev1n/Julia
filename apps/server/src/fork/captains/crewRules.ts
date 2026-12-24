/**
 * Fork: what a thread's captain and crew records may hold, whoever writes them. The orchestrator
 * calls these while it holds the thread's lock. See FORK.md "Captains".
 */
import type { CrewJob, CrewThreadRef } from "@t3tools/contracts/captain";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadTriage } from "@t3tools/contracts/threadTriage";
import type * as DateTime from "effect/DateTime";

type MetadataUpdate = Extract<OrchestrationV2Command, { readonly type: "thread.metadata.update" }>;
type Records = Pick<OrchestrationV2AppThread, "id" | "captain" | "crew">;
type Lineage = Pick<OrchestrationV2AppThread, "lineage">;

export const sameThread = (left: CrewThreadRef, right: CrewThreadRef) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

const isClosed = (job: CrewJob) => job.state !== "open";

/** Why the update may not be applied, or null. */
export function captainRefusal(
  thread: Records & Lineage,
  command: Pick<MetadataUpdate, "captain" | "crew">,
): string | null {
  if (command.captain == null && command.crew == null) return null;
  if (thread.lineage.relationshipToParent === "subagent") {
    return "A thread that another thread delegated to is no captain and in no crew: it reports to that thread.";
  }
  const captain = command.captain === undefined ? thread.captain : command.captain;
  const crew = command.crew === undefined ? thread.crew : command.crew;
  if (captain != null && crew != null) {
    return "A captain cannot be in a crew. Release the thread from its crew, or make it an ordinary thread, first.";
  }
  if (command.crew == null) return null;
  if (command.crew.captain.threadId === thread.id) return "A thread cannot be its own captain.";
  if (isClosed(command.crew) && !command.crew.outcome?.trim()) {
    return command.crew.state === "delivered"
      ? "A delivered job needs an outcome that says what was checked."
      : "A dropped job needs an outcome that says why.";
  }
  return null;
}

/** The job, and for a thread new to a crew the moment from which its runs are reported. */
export const crewChange = (
  thread: Records,
  crew: CrewJob | null,
  now: DateTime.Utc,
): Pick<OrchestrationV2AppThread, "crew" | "crewReportedAt"> =>
  crew !== null && thread.crew == null ? { crew, crewReportedAt: now } : { crew };

type Ask = NonNullable<ThreadTriage["needs"]>[number];

/** The catalog without this one ask; every other ask stays. */
export function withoutAsk(triage: ThreadTriage, ask: Ask): ThreadTriage {
  const needs = triage.needs ?? [];
  const index = needs.findIndex(({ kind, text }) => kind === ask.kind && text === ask.text);
  return index === -1 ? triage : { ...triage, needs: needs.toSpliced(index, 1) };
}
