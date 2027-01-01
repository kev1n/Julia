/** Fork: how a thread's notes and its catalog hold together (FORK.md "Thread notes"). */
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadTriage } from "@t3tools/contracts/threadTriage";

type Notes = NonNullable<
  Extract<OrchestrationV2Command, { readonly type: "thread.metadata.update" }>["notes"]
>;

const UNCATALOGED: ThreadTriage = { urgency: "medium", importance: "medium", stage: "doing" };

/** New notes bring the whole list of asks with them. */
export const withNotes = (thread: OrchestrationV2AppThread, { page, needs }: Notes) => ({
  notes: page,
  triage: { ...(thread.triage ?? UNCATALOGED), needs },
});

/** Only new notes take an ask off a thread that keeps notes; its agent cataloging it anew does not. */
export const recataloged = (thread: OrchestrationV2AppThread, triage: ThreadTriage): ThreadTriage =>
  thread.notes && thread.triage?.needs ? { needs: thread.triage.needs, ...triage } : triage;
