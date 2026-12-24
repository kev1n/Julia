import type { OrchestrationV2AppThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

export interface ChatStripMember {
  readonly id: ThreadId;
  readonly chatGroupId?: ThreadId | undefined;
  readonly lineage?: Pick<
    OrchestrationV2AppThreadLineage,
    "parentThreadId" | "relationshipToParent" | "sideChat"
  >;
}

/**
 * The tab strip a chat belongs to. The server stamps `chatGroupId` on every
 * thread it creates; older threads lack it, so they fall back to their own id,
 * except an older fork, which opened as a tab of its parent.
 */
export function chatStripId(
  thread: ChatStripMember,
  findThread: (id: ThreadId) => ChatStripMember | undefined = () => undefined,
): ThreadId {
  let current = thread;
  const seen = new Set<ThreadId>();
  while (
    current.chatGroupId === undefined &&
    current.lineage?.relationshipToParent === "fork" &&
    current.lineage.parentThreadId !== null &&
    !seen.has(current.id)
  ) {
    seen.add(current.id);
    const parentId = current.lineage.parentThreadId;
    const parent = findThread(parentId);
    if (parent === undefined) return parentId;
    current = parent;
  }
  return current.chatGroupId ?? current.id;
}

/** Subagents and side chats open inside their parent's view, never as tabs. */
export function isChatStripTab(thread: ChatStripMember): boolean {
  return thread.lineage?.relationshipToParent !== "subagent" && thread.lineage?.sideChat !== true;
}

/** The tabs of the strip `id` belongs to, or gave its name before that tab was archived or deleted. */
export function chatStripTabs<T extends ChatStripMember>(
  threads: ReadonlyArray<T>,
  id: ThreadId,
): ReadonlyArray<T> {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const stripOf = (thread: T) => chatStripId(thread, (threadId) => byId.get(threadId));
  const own = byId.get(id);
  const stripId = own === undefined ? id : stripOf(own);
  return threads.filter((thread) => isChatStripTab(thread) && stripOf(thread) === stripId);
}

/** The tabs of each chat that has several, chats and tabs in the order given. */
export function multiTabStrips<T extends ChatStripMember>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<ReadonlyArray<T>> {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const strips = Map.groupBy(threads.filter(isChatStripTab), (thread) =>
    chatStripId(thread, (id) => byId.get(id)),
  );
  return [...strips.values()].filter((tabs) => tabs.length > 1);
}

/** A draft belongs to an existing tab strip when its strip id differs from its own thread id. */
export function isChatTabDraft(draft: {
  readonly threadId: ThreadId;
  readonly chatGroupId?: ThreadId | undefined;
}): boolean {
  return draft.chatGroupId !== undefined && draft.chatGroupId !== draft.threadId;
}
