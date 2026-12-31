import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import { describe, expect, it } from "vite-plus/test";

import { sessionSortAnchor } from "./workspaceChatSessions.ts";
import { partitionThreadList } from "./threadList.ts";
import {
  stageHeadings,
  orderByThreadTriage,
  stripTriageOf,
  threadTriageGroup,
} from "./threadTriageOrder.ts";

const environmentId = EnvironmentId.make("environment-1");
const triage = (
  stage: ThreadTriage["stage"],
  urgency: ThreadTriage["urgency"] = "medium",
  importance: ThreadTriage["importance"] = "medium",
): ThreadTriage => ({ stage, urgency, importance });

type Row = { readonly id: string; readonly triage?: ThreadTriage | null };
const ids = (rows: readonly Row[]) => rows.map((row) => row.id);

describe("orderByThreadTriage", () => {
  it("lists by stage, then urgency, then importance, and keeps the order given on ties", () => {
    const rows: Row[] = [
      { id: "waiting-for-time", triage: triage("waiting", "high", "high") },
      { id: "uncataloged" },
      { id: "done", triage: triage("done", "high", "high") },
      { id: "doing-low", triage: triage("doing", "low") },
      { id: "waiting-on-user", triage: triage("waiting_on_user", "low", "low") },
      { id: "doing-high-a", triage: triage("doing", "high", "low") },
      { id: "shipping", triage: triage("shipping") },
      { id: "doing-high-important", triage: triage("doing", "high", "high") },
      { id: "doing-high-b", triage: triage("doing", "high", "low") },
    ];
    expect(ids(orderByThreadTriage(rows, (row) => row.triage))).toEqual([
      "waiting-on-user",
      "doing-high-important",
      "doing-high-a",
      "doing-high-b",
      "doing-low",
      "shipping",
      "done",
      "uncataloged",
      "waiting-for-time",
    ]);
  });
});

describe("stageHeadings", () => {
  it("heads each stage of rows in stage order, and nothing while none is cataloged", () => {
    const groupOf = (row: Row) => threadTriageGroup(row.triage);
    expect(
      stageHeadings(
        [
          { id: "c", triage: triage("waiting_on_user") },
          { id: "b", triage: triage("done") },
          { id: "d", triage: triage("done") },
          { id: "a" },
        ],
        groupOf,
      ),
    ).toEqual([
      { index: 0, group: "waiting_on_user" },
      { index: 1, group: "done" },
      { index: 3, group: "uncataloged" },
    ]);
    expect(stageHeadings([{ id: "a" }, { id: "b" }], groupOf)).toEqual([]);
  });
});

describe("stripTriageOf", () => {
  it("gives every tab of a chat its most pressing tab's catalog", () => {
    const strip = ThreadId.make("strip");
    const tabs = [
      { environmentId, id: strip, triage: triage("done", "high", "high") },
      {
        environmentId,
        id: ThreadId.make("tab-2"),
        chatGroupId: strip,
        triage: triage("waiting_on_user", "low", "low"),
      },
      {
        environmentId,
        id: ThreadId.make("tab-3"),
        chatGroupId: strip,
        triage: triage("waiting_on_user", "medium", "low"),
      },
      { environmentId, id: ThreadId.make("tab-4"), chatGroupId: strip },
      { environmentId, id: ThreadId.make("alone") },
    ];
    const triageOf = stripTriageOf(tabs);
    for (const tab of tabs.slice(0, 4)) {
      expect(triageOf(tab)).toEqual(triage("waiting_on_user", "medium", "low"));
    }
    expect(threadTriageGroup(triageOf(tabs[4]!))).toBe("uncataloged");
  });

  it("lists a chat with a Waiting tab and an uncataloged tab as uncataloged", () => {
    const strip = ThreadId.make("waiting-strip");
    const tabs = [
      { environmentId, id: strip, triage: triage("waiting", "high", "high") },
      { environmentId, id: ThreadId.make("waiting-strip-tab"), chatGroupId: strip },
    ];
    const triageOf = stripTriageOf(tabs);
    for (const tab of tabs) expect(threadTriageGroup(triageOf(tab))).toBe("uncataloged");
  });
});

it("partitionThreadList lists open threads by stage and leaves pinned threads alone", () => {
  const base = {
    environmentId,
    projectId: "project",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "root" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    settledOverride: null,
    pinnedAt: null,
    activeOrderKey: null,
    latestUserMessageAt: null,
  };
  const thread = (id: string, extra: object = {}) =>
    ({ ...base, id: ThreadId.make(id), ...extra }) as unknown as Parameters<
      typeof partitionThreadList
    >[0]["threads"][number];
  const partition = partitionThreadList({
    now: "2026-06-01T00:00:00.000Z",
    threads: [
      thread("plain"),
      thread("done", { triage: triage("done") }),
      thread("pinned", { pinnedAt: "2026-05-01T00:00:00.000Z", triage: triage("doing") }),
      thread("waiting", { triage: triage("waiting_on_user") }),
    ],
  });
  expect(partition.activeThreads.map((row) => row.id)).toEqual(["waiting", "done", "plain"]);
  expect(partition.pinnedThreads.map((row) => row.id)).toEqual(["pinned"]);
});

it("partitionThreadList by last message ignores stages, Working and messages agents sent", () => {
  const thread = (id: string, authoredAt: string | null, extra: object = {}) =>
    ({
      environmentId,
      projectId: "project",
      id: ThreadId.make(id),
      archivedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      settledOverride: null,
      pinnedAt: null,
      activeOrderKey: null,
      latestUserMessageAt: authoredAt,
      latestUserAuthoredMessageAt: authoredAt,
      ...extra,
    }) as unknown as Parameters<typeof partitionThreadList>[0]["threads"][number];
  const partition = partitionThreadList({
    now: "2026-06-01T00:00:00.000Z",
    sortByLastMessage: true,
    workingShelfEnabled: true,
    isWorking: (row) => row.id === "working",
    threads: [
      thread("waiting", "2026-05-01T00:00:00.000Z", { triage: triage("waiting_on_user", "high") }),
      thread("agent-wrote", "2026-04-01T00:00:00.000Z", {
        latestUserMessageAt: "2026-05-30T00:00:00.000Z",
      }),
      thread("done", "2026-05-03T00:00:00.000Z", { triage: triage("done") }),
      thread("working", "2026-05-04T00:00:00.000Z", { triage: triage("doing") }),
    ],
  });
  expect(partition.activeThreads.map((row) => row.id)).toEqual([
    "working",
    "done",
    "waiting",
    "agent-wrote",
  ]);
  expect(partition.workingThreads).toEqual([]);
});

it("a chat with several tabs sorts by the tab the user last wrote in", () => {
  const tab = (id: string, authoredAt: string, extra: object = {}) => ({
    id: ThreadId.make(id),
    environmentId,
    createdAt: "2026-01-01T00:00:00.000Z",
    latestRun: null,
    latestUserAuthoredMessageAt: authoredAt,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    ...extra,
  });
  const dragged = tab("dragged", "2026-05-01T00:00:00.000Z", { activeOrderKey: "a0" });
  const written = tab("written", "2026-05-03T00:00:00.000Z");
  const agentWrote = tab("agent-wrote", "2026-05-02T00:00:00.000Z");
  const session = {
    section: "active" as const,
    chats: [dragged, written, agentWrote],
    latest: agentWrote,
  };
  expect(sessionSortAnchor(session).id).toBe("dragged");
  expect(sessionSortAnchor(session, true).id).toBe("written");
});
