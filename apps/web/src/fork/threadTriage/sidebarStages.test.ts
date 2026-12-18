import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ThreadTriage,
} from "@t3tools/contracts";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarDropTarget, type SidebarListItem } from "../../components/Sidebar.logic";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { groupSidebarStages } from "./sidebarStages";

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
const shape = (blocks: ReturnType<typeof groupSidebarStages<Row>>) =>
  blocks.map((block) => ({
    stage: block.stage,
    allProjects: block.allProjects,
    folders: block.groups.map((group) => [
      group.project.title,
      group.threads.map((thread) => thread.id),
    ]),
  }));

describe("groupSidebarStages", () => {
  it("keeps today's single list of every project when nothing is cataloged", () => {
    const blocks = groupSidebarStages([row("1", "b"), row("2", "a")], (r) => r.triage, projects);
    expect(shape(blocks)).toEqual([
      {
        stage: null,
        allProjects: true,
        folders: [
          ["a", ["2"]],
          ["b", ["1"]],
          ["empty", []],
        ],
      },
    ]);
  });

  it("puts project folders inside each stage, then every project under Uncataloged", () => {
    const rows = [
      row("waiting-b", "b", "waiting_on_user"),
      row("doing-a", "a", "doing"),
      row("doing-b", "b", "doing"),
      row("plain-a", "a"),
    ];
    expect(shape(groupSidebarStages(rows, (r) => r.triage, projects))).toEqual([
      { stage: "waiting_on_user", allProjects: false, folders: [["b", ["waiting-b"]]] },
      {
        stage: "doing",
        allProjects: false,
        folders: [
          ["a", ["doing-a"]],
          ["b", ["doing-b"]],
        ],
      },
      {
        stage: "uncataloged",
        allProjects: true,
        folders: [
          ["a", ["plain-a"]],
          ["b", []],
          ["empty", []],
        ],
      },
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
    { kind: "marker", marker: "stage-header", projectKey: "stage:doing" },
    thread("doing-1", 9),
    thread("doing-2", 9),
    thread("doing-low", 11),
    { kind: "marker", marker: "stage-header", projectKey: "stage:uncataloged" },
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
      resolveSidebarDropTarget(items, "doing-2", "sidebar-marker-stage-header:stage:doing"),
    ).toBeNull();
  });
});
