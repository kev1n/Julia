import { expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "../environment/scoped.ts";
import {
  groupWorkspaceChatSessions,
  workspaceChatKey,
  workspaceChatTabs,
  type WorkspaceChatSection,
} from "./workspaceChatSessions.ts";

const root = { relationshipToParent: null, parentThreadId: null } as {
  relationshipToParent: "fork" | "subagent" | null;
  parentThreadId: ThreadId | null;
  sideChat?: boolean;
};

it("groups chats by their tab strip, never by a shared checkout", () => {
  const local = EnvironmentId.make("local");
  const strip = { environmentId: local, id: ThreadId.make("a"), lineage: root };
  const own = { ...strip, id: ThreadId.make("b") };
  const tab = { ...strip, id: ThreadId.make("c"), chatGroupId: ThreadId.make("a") };
  const threads = [strip, own, tab];
  expect(workspaceChatKey(tab, threads)).toBe(workspaceChatKey(strip, threads));
  expect(workspaceChatKey(own, threads)).not.toBe(workspaceChatKey(strip, threads));
  expect(
    workspaceChatKey({ ...tab, environmentId: EnvironmentId.make("remote") }, threads),
  ).not.toBe(workspaceChatKey(strip, threads));
});

it("keeps a fork made before chats carried a strip in its parent's strip", () => {
  const local = EnvironmentId.make("local");
  const parent = { environmentId: local, id: ThreadId.make("parent"), lineage: root };
  const fork = {
    environmentId: local,
    id: ThreadId.make("fork"),
    lineage: { relationshipToParent: "fork" as const, parentThreadId: parent.id },
  };
  const forkOfFork = {
    ...fork,
    id: ThreadId.make("fork of fork"),
    lineage: { relationshipToParent: "fork" as const, parentThreadId: fork.id },
  };
  const threads = [parent, fork, forkOfFork];
  expect(workspaceChatKey(fork, threads)).toBe(workspaceChatKey(parent, threads));
  expect(workspaceChatKey(forkOfFork, threads)).toBe(workspaceChatKey(parent, threads));
  // An archived parent is gone from the list; its forks still share one strip.
  expect(workspaceChatKey(fork, [fork, forkOfFork])).toBe(
    workspaceChatKey(forkOfFork, [fork, forkOfFork]),
  );
});

function chat(id: string, overrides: Partial<ReturnType<typeof chatDefaults>> = {}) {
  return { ...chatDefaults(id), ...overrides };
}

function chatDefaults(id: string) {
  return {
    environmentId: EnvironmentId.make("local"),
    projectId: ProjectId.make("repo"),
    id: ThreadId.make(id),
    chatGroupId: ThreadId.make("strip") as ThreadId | undefined,
    lineage: root,
    title: id,
    worktreePath: "/repo/feature" as string | null,
    createdAt: "2026-10-07T10:00:00Z",
    updatedAt: "2026-10-07T10:00:00Z",
    latestUserMessageAt: null as string | null,
    section: "active" as WorkspaceChatSection,
  };
}

it("keeps a stable session name and newest send when switching to an older tab", () => {
  const first = chat("Original task");
  const second = chat("Follow-up", {
    createdAt: "2026-10-07T11:00:00Z",
    latestUserMessageAt: "2026-10-07T12:00:00Z",
  });
  const [session] = groupWorkspaceChatSessions(
    [second, first],
    scopeThreadRef(first.environmentId, first.id),
    (thread) => thread.section,
  );
  expect(session).toMatchObject({
    title: "Original task",
    thread: first,
    // The sidebar sorts by this, so selecting a tab leaves the row in place.
    latest: second,
    chats: [first, second],
    latestSentAt: second.latestUserMessageAt,
  });
  const [inactive] = groupWorkspaceChatSessions([first, second], null, (thread) => thread.section);
  expect(inactive?.key).toBe(session?.key);
  expect(inactive?.thread).toBe(second);
});

it("moves the session on a send in any tab, not on an assistant update or tab selection", () => {
  const original = chat("original", { latestUserMessageAt: "2026-10-07T11:00:00Z" });
  const followup = chat("followup", { createdAt: "2026-10-07T10:30:00Z" });
  const other = chat("other", {
    chatGroupId: ThreadId.make("other"),
    latestUserMessageAt: "2026-10-07T12:00:00Z",
  });
  const group = (threads: (typeof original)[]) =>
    groupWorkspaceChatSessions(
      threads,
      scopeThreadRef(original.environmentId, original.id),
      (thread) => thread.section,
    );
  expect(group([original, followup, other]).map((session) => session.title)).toEqual([
    "other",
    "original",
  ]);
  expect(
    group([{ ...original, updatedAt: "2026-10-07T14:00:00Z" }, followup, other]).map(
      (session) => session.title,
    ),
  ).toEqual(["other", "original"]);
  expect(
    group([original, { ...followup, latestUserMessageAt: "2026-10-07T13:00:00Z" }, other]).map(
      (session) => session.title,
    ),
  ).toEqual(["original", "other"]);
});

it("keeps all tabs together across lifecycle shelves and settles only when all are settled", () => {
  const settled = chat("settled", { section: "settled" });
  const working = chat("working", { section: "working" });
  const active = chat("active");
  const group = (threads: (typeof active)[]) =>
    groupWorkspaceChatSessions(threads, null, (thread) => thread.section);
  expect(group([settled, working, active])).toMatchObject([
    { section: "active", chats: expect.any(Array) },
  ]);
  expect(group([settled, working])[0]?.section).toBe("working");
  expect(group([settled, { ...working, section: "snoozed" }])[0]?.section).toBe("snoozed");
  expect(group([settled, { ...working, section: "settled" }])[0]?.section).toBe("settled");
  expect(group([settled, { ...working, section: "pinned" }, active])[0]?.section).toBe("pinned");
});

it("does not merge chats that only share an environment, project or checkout", () => {
  const first = chat("first");
  const threads = [
    first,
    chat("same strip", { worktreePath: "/repo/elsewhere" }),
    chat("remote", { environmentId: EnvironmentId.make("remote") }),
    chat("own strip", { chatGroupId: undefined }),
    chat("agent-made", { chatGroupId: ThreadId.make("agent-made") }),
  ];
  const sessions = groupWorkspaceChatSessions(threads, null, (thread) => thread.section);
  expect(sessions).toHaveLength(4);
  expect(
    sessions.find((session) => session.key === workspaceChatKey(first, threads))?.chats,
  ).toHaveLength(2);
});

it("keeps a new-thread fork separate, and its tab forks together", () => {
  const source = chat("source");
  const tab = chat("tab fork");
  const thread = chat("thread fork", { chatGroupId: ThreadId.make("thread fork") });
  const nestedTab = chat("nested tab", { chatGroupId: thread.chatGroupId });
  const nestedThread = chat("nested thread", { chatGroupId: ThreadId.make("nested thread") });
  const all = [source, tab, thread, nestedTab, nestedThread];
  const groups = groupWorkspaceChatSessions(all, null, (item) => item.section);
  expect(groups).toHaveLength(3);
  expect(groups.find((group) => group.key === workspaceChatKey(source, all))?.chats).toEqual([
    source,
    tab,
  ]);
  expect(groups.find((group) => group.key === workspaceChatKey(thread, all))?.chats).toEqual([
    nestedTab,
    thread,
  ]);
  expect(workspaceChatKey(nestedThread, all)).not.toBe(workspaceChatKey(thread, all));
});

it("lists one strip's open chats, leaving out archived chats, subagents, side chats and other strips", () => {
  const tab = (id: string, overrides: Partial<ReturnType<typeof chatDefaults>> = {}) => ({
    ...chat(id, overrides),
    archivedAt: null as string | null,
  });
  const first = tab("first");
  const second = tab("second", { createdAt: "2026-10-07T11:00:00Z" });
  const threads = [
    second,
    first,
    { ...tab("archived"), archivedAt: "2026-10-07T12:00:00Z" },
    tab("subagent", { lineage: { ...root, relationshipToParent: "subagent" } }),
    tab("side chat", { lineage: { ...root, sideChat: true } }),
    tab("other strip", { chatGroupId: ThreadId.make("other") }),
  ];
  expect(workspaceChatTabs(threads, first)).toEqual([first, second]);
});
