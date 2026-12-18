import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ThreadTriage,
} from "@t3tools/contracts";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarDropTarget, type SidebarListItem } from "../../components/Sidebar.logic";
import { orderByThreadTriage } from "@t3tools/client-runtime/state/thread-triage-order";
import {
  buildSidebarProjectSnapshots,
  groupSidebarThreadsUnderProjects,
} from "../../sidebarProjectGrouping";
import { sidebarListItemKey, withStageHeadersAmongRows, withStageRows } from "./sidebarStages";

const environmentId = EnvironmentId.make("environment-local");
const project = (id: string) => ({
  id: ProjectId.make(id),
  environmentId,
  title: id,
  workspaceRoot: `/repo/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  createdAt: "2026-03-09T10:00:00.000Z",
  updatedAt: "2026-03-09T10:00:00.000Z",
  scripts: [],
});
const projects = buildSidebarProjectSnapshots({
  projects: [project("a"), project("b"), project("empty")],
  settings: { sidebarProjectGroupingMode: "separate", sidebarProjectGroupingOverrides: {} },
  primaryEnvironmentId: environmentId,
  resolveEnvironmentLabel: () => null,
});
const triage = (stage: ThreadTriage["stage"]): ThreadTriage => ({
  stage,
  urgency: "medium",
  importance: "medium",
});
type Row = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly id: string;
  readonly triage?: ThreadTriage;
};
const row = (id: string, projectId: string, stage?: ThreadTriage["stage"]): Row => ({
  environmentId,
  projectId: ProjectId.make(projectId),
  id,
  ...(stage ? { triage: triage(stage) } : {}),
});
// The open list arrives in stage order (partitionThreadList); the sidebar groups it by project
// as upstream does, then heads each project's stages.
const layout = (rows: readonly Row[]) =>
  groupSidebarThreadsUnderProjects(
    orderByThreadTriage(rows, (r) => r.triage),
    projects,
  ).groups.flatMap((group) => [
    `<${group.project.title}>`,
    ...withStageRows(
      group.threads,
      (r) => r.triage,
      (r) => r.id,
      (stage, count) => [`[${stage} ${count}]`],
    ),
  ]);

describe("open threads with project folders", () => {
  it("keeps each project once, with its threads split by stage inside it", () => {
    expect(
      layout([
        row("plain-a", "a"),
        row("doing-b", "b", "doing"),
        row("waiting-b", "b", "waiting_on_user"),
        row("doing-a", "a", "doing"),
        row("plain-b", "b"),
      ]),
    ).toEqual([
      "<a>",
      "[doing 1]",
      "doing-a",
      "[uncataloged 1]",
      "plain-a",
      "<b>",
      "[waiting_on_user 1]",
      "waiting-b",
      "[doing 1]",
      "doing-b",
      "[uncataloged 1]",
      "plain-b",
      "<empty>",
    ]);
  });

  it("adds no stage headings to a project with nothing cataloged", () => {
    expect(layout([row("one", "a"), row("two", "b", "done")])).toEqual([
      "<a>",
      "one",
      "<b>",
      "[done 1]",
      "two",
      "<empty>",
    ]);
  });
});

describe("dragging open threads between stages", () => {
  const thread = (key: string, rank: number, stage: ThreadListSection = "active") =>
    ({
      kind: "thread",
      key,
      section: stage,
      projectKey: "a",
      triageRank: rank,
    }) satisfies SidebarListItem;
  const items: SidebarListItem[] = [
    { kind: "marker", marker: "pinned-header", sharedPins: true },
    { kind: "marker", marker: "pinned-divider" },
    { kind: "marker", marker: "active-placeholder" },
    { kind: "marker", marker: "stage-header", projectKey: "a", stage: "doing" },
    thread("doing-1", 9),
    thread("doing-2", 9),
    thread("doing-low", 11),
    { kind: "marker", marker: "stage-header", projectKey: "a", stage: "uncataloged" },
    thread("plain", 36),
  ];

  it("reorders only among threads of the same stage, urgency and importance", () => {
    expect(resolveSidebarDropTarget(items, "doing-2", "doing-1")?.activeOrder).toEqual([
      "doing-2",
      "doing-1",
      "doing-low",
      "plain",
    ]);
    expect(resolveSidebarDropTarget(items, "doing-2", "doing-low")).toBeNull();
    expect(resolveSidebarDropTarget(items, "doing-2", "plain")).toBeNull();
    expect(resolveSidebarDropTarget(items, "plain", "doing-1")).toBeNull();
    expect(
      resolveSidebarDropTarget(items, "doing-2", "sidebar-marker-stage-header:a:doing"),
    ).toBeNull();
  });
});

it("keeps stage headings above their rows while a row is dragged", () => {
  type Marker = { kind: string; marker: string; stage?: "doing" | "done" };
  const header = (stage: "doing" | "done"): Marker => ({
    kind: "marker",
    marker: "stage-header",
    stage,
  });
  const rowOf = (key: string, stage: "doing" | "done") => ({
    kind: "thread",
    key,
    triageStage: stage,
  });
  expect(
    withStageHeadersAmongRows(
      [{ kind: "marker", marker: "draft-block" } as Marker, header("doing"), header("done")],
      [rowOf("d1", "doing"), rowOf("d2", "doing"), rowOf("x", "done")],
    ).map((item) => ("key" in item ? item.key : `${item.marker}:${item.stage ?? ""}`)),
  ).toEqual(["draft-block:", "stage-header:doing", "d1", "d2", "stage-header:done", "x"]);
});

it("renews the kept sidebar list when a row's catalog changes but its order does not", () => {
  const listOf = (firstRank: number): SidebarListItem[] => [
    { kind: "marker", marker: "pinned-header", sharedPins: true },
    { kind: "marker", marker: "pinned-divider" },
    { kind: "marker", marker: "stage-header", projectKey: "a", stage: "doing" },
    { kind: "thread", key: "one", section: "active", projectKey: "a", triageRank: firstRank },
    { kind: "thread", key: "two", section: "active", projectKey: "a", triageRank: 13 },
  ];
  const keyOf = (items: SidebarListItem[]) => items.map(sidebarListItemKey).join("\n");
  // Both Doing at medium urgency, then the first is raised to high: same order, new rank.
  expect(keyOf(listOf(10))).not.toBe(keyOf(listOf(13)));
  expect(resolveSidebarDropTarget(listOf(13), "two", "one")).not.toBeNull();
  expect(resolveSidebarDropTarget(listOf(10), "two", "one")).toBeNull();
  expect(
    keyOf([{ kind: "marker", marker: "stage-header", projectKey: "a", stage: "doing" }]),
  ).not.toBe(keyOf([{ kind: "marker", marker: "stage-header", projectKey: "a", stage: "done" }]));
});
