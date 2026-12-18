import { EnvironmentId, ThreadId, type ThreadTriage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { partitionThreadList } from "./threadList.ts";
import {
  groupByThreadTriage,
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
      { id: "uncataloged" },
      { id: "done", triage: triage("done", "high", "high") },
      { id: "doing-low", triage: triage("doing", "low") },
      { id: "waiting", triage: triage("waiting_on_user", "low", "low") },
      { id: "doing-high-a", triage: triage("doing", "high", "low") },
      { id: "shipping", triage: triage("shipping") },
      { id: "doing-high-important", triage: triage("doing", "high", "high") },
      { id: "doing-high-b", triage: triage("doing", "high", "low") },
    ];
    expect(ids(orderByThreadTriage(rows, (row) => row.triage))).toEqual([
      "waiting",
      "doing-high-important",
      "doing-high-a",
      "doing-high-b",
      "doing-low",
      "shipping",
      "done",
      "uncataloged",
    ]);
  });

  it("groups non-empty stages in list order", () => {
    const rows: Row[] = [
      { id: "a" },
      { id: "b", triage: triage("done") },
      { id: "c", triage: triage("waiting_on_user") },
      { id: "d", triage: triage("done") },
    ];
    expect(
      groupByThreadTriage(rows, (row) => row.triage).map(({ group, threads }) => [
        group,
        ids(threads),
      ]),
    ).toEqual([
      ["waiting_on_user", ["c"]],
      ["done", ["b", "d"]],
      ["uncataloged", ["a"]],
    ]);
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
