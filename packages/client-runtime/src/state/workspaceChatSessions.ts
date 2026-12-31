import { threadRuntimeCanArchive, type EnvironmentThreadShell } from "./models.ts";
import { sortWorkingThreadsBySend } from "./threadInbox.ts";
import { canSnooze, effectiveSnoozed, threadWokeAt } from "./threadSettled.ts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { chatStripId, isChatStripTab, type ChatStripMember } from "@t3tools/shared/chatStrip";

type StripThread = ChatStripMember & Pick<EnvironmentThreadShell, "environmentId">;

/** Keys each chat by its tab strip (`chatStripId`), resolving older forks
 * through `threads`. Membership is explicit: sharing a checkout never makes
 * two chats tabs of each other. */
function workspaceChatKeyer(threads: readonly StripThread[]) {
  const stripOf = workspaceChatStripResolver(threads);
  return (thread: StripThread): string => JSON.stringify([thread.environmentId, stripOf(thread)]);
}

function workspaceChatStripResolver(threads: readonly StripThread[]) {
  const byId = new Map<string, StripThread>();
  for (const thread of threads) byId.set(JSON.stringify([thread.environmentId, thread.id]), thread);
  return (thread: StripThread): ThreadId =>
    chatStripId(thread, (id) => byId.get(JSON.stringify([thread.environmentId, id])));
}

export function workspaceChatKey(thread: StripThread, threads: readonly StripThread[]): string {
  return workspaceChatKeyer(threads)(thread);
}

/** The `chatGroupId` a new tab of `thread`'s strip should carry. */
export function workspaceChatStripId(
  thread: StripThread,
  threads: readonly StripThread[],
): ThreadId {
  return workspaceChatStripResolver(threads)(thread);
}

/** Every open chat in `thread`'s tab strip, oldest first. The strip is one
 * thread to the user, so lifecycle actions move all of it. */
export function workspaceChatTabs<
  T extends WorkspaceChat & Pick<EnvironmentThreadShell, "archivedAt">,
>(threads: readonly T[], thread: StripThread): T[] {
  const keyOf = workspaceChatKeyer(threads);
  const key = keyOf(thread);
  return threads
    .filter((chat) => chat.archivedAt === null && isChatStripTab(chat) && keyOf(chat) === key)
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
}

type WorkspaceChat = StripThread &
  Pick<EnvironmentThreadShell, "title" | "createdAt" | "latestUserMessageAt">;

export type WorkspaceChatSection = "pinned" | "active" | "working" | "snoozed" | "settled";
const sectionPriority: Record<WorkspaceChatSection, number> = {
  pinned: 0,
  active: 1,
  working: 2,
  snoozed: 3,
  settled: 4,
};

/** A session stays visible until all its chats leave the inbox. Closed tabs
 * still belong to it, just as they do in the tab strip's reopen menu. */
export function groupWorkspaceChatSessions<T extends WorkspaceChat>(
  threads: readonly T[],
  activeThread: ScopedThreadRef | null,
  sectionForThread: (thread: T) => WorkspaceChatSection,
) {
  const stripOf = workspaceChatStripResolver(threads);
  const buckets = new Map<string, { readonly stripId: ThreadId; readonly members: T[] }>();
  for (const thread of threads) {
    const stripId = stripOf(thread);
    const key = JSON.stringify([thread.environmentId, stripId]);
    const bucket = buckets.get(key);
    if (bucket) bucket.members.push(thread);
    else buckets.set(key, { stripId, members: [thread] });
  }
  return [...buckets]
    .map(([key, { stripId, members }]) => {
      const chats = [...members].sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      );
      const first = chats[0]!;
      const latest = chats.reduce((left, right) =>
        (right.latestUserMessageAt ?? right.createdAt) >
        (left.latestUserMessageAt ?? left.createdAt)
          ? right
          : left,
      );
      const thread =
        chats.find(
          (chat) =>
            chat.environmentId === activeThread?.environmentId && chat.id === activeThread.threadId,
        ) ?? latest;
      const section = chats
        .map(sectionForThread)
        .reduce((left, right) => (sectionPriority[right] < sectionPriority[left] ? right : left));
      return {
        key,
        stripId,
        title: first.title,
        primary: first,
        chats,
        thread,
        latest,
        section,
        latestSentAt: latest.latestUserMessageAt ?? latest.createdAt,
      };
    })
    .sort(
      (left, right) =>
        right.latestSentAt.localeCompare(left.latestSentAt) || left.key.localeCompare(right.key),
    );
}

/**
 * The tab whose sort metadata anchors a session's row position so switching
 * tabs never jumps the row in the sidebar on web or mobile.
 */
export function sessionSortAnchor<
  T extends Pick<EnvironmentThreadShell, "pinnedAt" | "pinOrderKey" | "activeOrderKey"> &
    Parameters<typeof sortWorkingThreadsBySend>[0][number],
>(
  session: {
    readonly section: WorkspaceChatSection;
    readonly chats: readonly T[];
    readonly latest: T;
  },
  sortByLastMessage = false,
): T {
  // A lone chat is its own anchor; reading its order key would cost the sidebar a sort pass.
  if (session.chats.length <= 1) return session.latest;
  // Fork: `latest` counts messages agents sent, and a dragged tab would win below.
  if (sortByLastMessage && session.section === "active") {
    return sortWorkingThreadsBySend(session.chats)[0] ?? session.latest;
  }
  if (session.section === "pinned" && session.latest.pinnedAt == null) {
    return session.chats.findLast((chat) => chat.pinnedAt != null) ?? session.latest;
  }
  if (session.section === "active" && session.latest.activeOrderKey == null) {
    return session.chats.findLast((chat) => chat.activeOrderKey != null) ?? session.latest;
  }
  return session.latest;
}

/** Unified strip-level lifecycle state across all tabs in a session. */
export function workspaceChatStripState(
  tabs: readonly EnvironmentThreadShell[],
  options: { readonly now: string; readonly configLoaded: boolean },
) {
  const { now, configLoaded } = options;
  const isPinned = tabs.some((tab) => tab.pinnedAt != null);
  const isSettled =
    configLoaded && tabs.length > 0 && tabs.every((tab) => tab.settledOverride === "settled");
  const snoozedTabs = configLoaded ? tabs.filter((tab) => effectiveSnoozed(tab, { now })) : [];
  const isSnoozed =
    configLoaded &&
    !isPinned &&
    snoozedTabs.length > 0 &&
    tabs.every((tab) => tab.settledOverride === "settled" || effectiveSnoozed(tab, { now }));
  let snoozedUntil: string | null = null;
  for (const tab of snoozedTabs) {
    if (tab.snoozedUntil == null) continue;
    if (snoozedUntil === null || tab.snoozedUntil < snoozedUntil) snoozedUntil = tab.snoozedUntil;
  }
  let wokeAt: string | null = null;
  for (const tab of tabs) {
    const tabWokeAt = threadWokeAt(tab, { now });
    if (tabWokeAt !== null && (wokeAt === null || tabWokeAt > wokeAt)) wokeAt = tabWokeAt;
  }
  const nonSettled = tabs.filter((tab) => tab.settledOverride !== "settled");
  const canSnoozeNow = nonSettled.length > 0 && nonSettled.every((tab) => canSnooze(tab, { now }));
  const isRunning = tabs.some((tab) => !threadRuntimeCanArchive(tab.runtime));
  return {
    isPinned,
    isSettled,
    isSnoozed,
    snoozedUntil,
    wokeAt,
    canSnoozeNow,
    isRunning,
  };
}

export type WorkspaceChatSession = ReturnType<
  typeof groupWorkspaceChatSessions<EnvironmentThreadShell>
>[number];
