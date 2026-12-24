import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarDropTarget, type SidebarListItem } from "../../components/Sidebar.logic";
import { orderByThreadTriage } from "@t3tools/client-runtime/state/thread-triage-order";
import {
  buildSidebarProjectSnapshots,
  groupSidebarThreadsUnderProjects,
} from "../../sidebarProjectGrouping";
import {
  isStageExpanded,
  sidebarListItemKey,
  stageExpansionKey,
  visibleInStageGroups,
  withStageHeadersAmongRows,
  withStageRows,
} from "./sidebarStages";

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
      { threads: group.threads, visibleThreads: group.threads, expanded: true },
      true,
      (r: Row) => r.triage,
      (r) => r.id,
      (stage) => [`[${stage}]`],
    ),
  ]);

describe("open threads with project folders", () => {
  it("keeps each project once, with its threads split by stage inside it", () => {
    expect(
      layout([
        row("later-a", "a", "waiting"),
        row("plain-a", "a"),
        row("doing-b", "b", "doing"),
        row("waiting-b", "b", "waiting_on_user"),
        row("doing-a", "a", "doing"),
        row("plain-b", "b"),
      ]),
    ).toEqual([
      "<a>",
      "[doing]",
      "doing-a",
      "[uncataloged]",
      "plain-a",
      "[waiting]",
      "later-a",
      "<b>",
      "[waiting_on_user]",
      "waiting-b",
      "[doing]",
      "doing-b",
      "[uncataloged]",
      "plain-b",
      "<empty>",
    ]);
  });

  it("adds no stage headings to a project with nothing cataloged", () => {
    expect(layout([row("one", "a"), row("two", "b", "done")])).toEqual([
      "<a>",
      "one",
      "<b>",
      "[done]",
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
  // A collapsed stage has no rows, and keeps its heading in place.
  expect(
    withStageHeadersAmongRows([header("doing"), header("done")], [rowOf("x", "done")]).map((item) =>
      "key" in item ? item.key : `${item.marker}:${item.stage ?? ""}`,
    ),
  ).toEqual(["stage-header:doing", "stage-header:done", "x"]);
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
  // An ask makes the row a line taller, which moves the rows below it.
  const asking = { kind: "thread", key: "one", section: "active", triageRank: 0 } as const;
  expect(keyOf([{ ...asking, hasAsk: true }])).not.toBe(keyOf([asking]));
});

describe("collapsing a stage group in a project folder", () => {
  const rows = [row("doing-1", "a", "doing"), row("doing-2", "a", "doing"), row("plain", "a")];
  const list = (visible: readonly Row[], expanded = true) =>
    withStageRows(
      { threads: rows, visibleThreads: visible, expanded },
      true,
      (r: Row) => r.triage,
      (r) => r.id,
      (stage) => [`[${stage}]`],
    );

  it("keeps the heading of a collapsed stage and lists only the rows left visible", () => {
    // The sidebar leaves the open thread visible in a collapsed stage, as in a collapsed folder.
    expect(list([rows[1]!, rows[2]!])).toEqual(["[doing]", "doing-2", "[uncataloged]", "plain"]);
    expect(list([rows[2]!])).toEqual(["[doing]", "[uncataloged]", "plain"]);
  });

  it("follows the folder: a collapsed folder heads only its open thread", () => {
    expect(list([rows[0]!], false)).toEqual(["[doing]", "doing-1"]);
  });

  it("keeps collapse per project and stage in the folders' expansion state, expanded by default", () => {
    expect(stageExpansionKey("a", "doing")).not.toBe(stageExpansionKey("b", "doing"));
    expect(stageExpansionKey("a", "doing")).not.toBe(stageExpansionKey("a", "done"));
    expect(isStageExpanded({}, "a", "doing")).toBe(true);
    // A legacy "all folders collapsed" default does not collapse stage groups.
    expect(isStageExpanded({ __default__: false }, "a", "doing")).toBe(true);
    expect(isStageExpanded({ [stageExpansionKey("a", "doing")]: false }, "a", "doing")).toBe(false);
    expect(isStageExpanded({ [stageExpansionKey("a", "doing")]: false }, "b", "doing")).toBe(true);
  });
});

it("hides a collapsed stage's rows in a folder but keeps the open thread", () => {
  const rows = [row("doing-1", "a", "doing"), row("doing-2", "a", "doing"), row("plain", "a")];
  const collapsed = { [stageExpansionKey("a", "doing")]: false };
  const visible = (open: string | null, stages = true) =>
    visibleInStageGroups(
      rows,
      stages,
      collapsed,
      "a",
      (r) => r.triage,
      (r) => r.id === open,
    ).map((r) => r.id);
  expect(visible(null)).toEqual(["plain"]);
  expect(visible("doing-2")).toEqual(["doing-2", "plain"]);
  expect(visible(null, false)).toEqual(["doing-1", "doing-2", "plain"]);
});

it("ignores a saved stage collapse in a project that shows no stage headings", () => {
  const rows = [row("one", "a"), row("two", "a")];
  const collapsed = { [stageExpansionKey("a", "uncataloged")]: false };
  expect(
    visibleInStageGroups(
      rows,
      true,
      collapsed,
      "a",
      (r) => r.triage,
      () => false,
    ).map((r) => r.id),
  ).toEqual(["one", "two"]);
});
