import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId, type ThreadTriage } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { makeThreadShellFixture } from "../test-fixtures";
import { buildHomeProjectScopes } from "../features/home/homeThreadList";
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  getThreadListV2OrderedSection,
} from "../features/threads/threadListV2";
import {
  groupThreadSidebarItems,
  type GroupedSidebarRow,
} from "../features/threads/threadSidebarGroups";
import { sameTriageRankRows } from "./threadListStages";

const environmentId = EnvironmentId.make("local");
const NOW = "2026-01-03T00:00:00.000Z";
const projects: EnvironmentProject[] = ["p", "q"].map((id) => ({
  id: ProjectId.make(id),
  environmentId,
  title: id,
  workspaceRoot: `/projects/${id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}));
const scopes = buildHomeProjectScopes({ projects, environmentId, projectGroupingMode: "separate" });
const triage = (
  stage: ThreadTriage["stage"],
  urgency: ThreadTriage["urgency"] = "medium",
): ThreadTriage => ({ stage, urgency, importance: "medium" });
const thread = (id: string, projectId: string, extra: object = {}) =>
  makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    title: id,
    pinnedAt: null,
    ...extra,
  });
const threads = [
  thread("pin", "p", { pinnedAt: "2026-01-02T00:00:00.000Z", triage: triage("doing") }),
  thread("plain-p", "p"),
  thread("done-q", "q", { triage: triage("done") }),
  thread("doing-p", "p", { triage: triage("doing", "low") }),
  thread("waiting-q", "q", { triage: triage("waiting_on_user") }),
  thread("doing-q", "q", { triage: triage("doing", "high") }),
];
const rowLabel = (row: GroupedSidebarRow) =>
  row.type === "v2-thread"
    ? row.item.thread.id
    : row.type === "v2-stage"
      ? `[${row.stage} ${row.count}]`
      : row.type === "project-header"
        ? `<${row.scope.title}>`
        : row.type;

describe("phone thread list stages", () => {
  const layout = buildThreadListV2Items({ threads, environmentId, searchQuery: "", now: NOW });
  const items = buildThreadListV2ListItems({
    items: layout.items,
    pendingTasks: [],
    stageHeadings: layout.stageHeadings ?? [],
  });

  it("heads the open threads by stage, most urgent first, and leaves pins alone", () => {
    expect(items.map(rowLabel)).toEqual([
      "pin",
      "[waiting_on_user 1]",
      "waiting-q",
      "[doing 2]",
      "doing-q",
      "doing-p",
      "[done 1]",
      "done-q",
      "[uncataloged 1]",
      "plain-p",
    ]);
  });

  it("puts project folders inside each stage", () => {
    expect(
      groupThreadSidebarItems({
        items,
        scopes,
        collapsedKeys: new Set(),
        selectedThreadKey: null,
      }).map(rowLabel),
    ).toEqual([
      "pin",
      "[waiting_on_user 1]",
      "<q>",
      "waiting-q",
      "[doing 2]",
      "<p>",
      "doing-p",
      "<q>",
      "doing-q",
      "[done 1]",
      "<q>",
      "done-q",
      "[uncataloged 1]",
      "<p>",
      "plain-p",
    ]);
  });

  it("plans moves against the same order, and only within one stage, urgency and importance", () => {
    const ordered = getThreadListV2OrderedSection({ threads, section: "active", now: NOW });
    expect(ordered.map((row) => row.id)).toEqual([
      "waiting-q",
      "doing-q",
      "doing-p",
      "done-q",
      "plain-p",
    ]);
    const doingP = threads.find((row) => row.id === "doing-p")!;
    expect(sameTriageRankRows(ordered, doingP, threads).map((row) => row.id)).toEqual(["doing-p"]);
  });

  it("puts project folders inside each stage in folder mode", () => {
    const folderLayout = buildThreadListV2Items({
      threads,
      environmentId,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups: projects.map((project) => ({
          key: project.id,
          memberProjectRefs: [{ environmentId, projectId: project.id }],
          keepEmpty: true,
        })),
        collapsedKeys: new Set(),
        showAllKeys: new Set(),
      },
    });
    const folderItems = buildThreadListV2ListItems({
      items: folderLayout.items,
      pendingTasks: [],
      projectFolders: folderLayout.projectFolders,
      stageHeadings: folderLayout.stageHeadings ?? [],
    });
    expect(
      folderItems.map((row) =>
        row.type === "v2-project-folder" ? `<${row.folderKey}>` : rowLabel(row),
      ),
    ).toEqual([
      "pin",
      "[waiting_on_user 1]",
      "<q>",
      "waiting-q",
      "[doing 2]",
      "<p>",
      "doing-p",
      "<q>",
      "doing-q",
      "[done 1]",
      "<q>",
      "done-q",
      "[uncataloged 1]",
      "<p>",
      "plain-p",
      "<q>",
    ]);
    const keys = folderItems.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("adds no headings while nothing is cataloged", () => {
    const plain = [thread("a", "p"), thread("b", "q")];
    const plainLayout = buildThreadListV2Items({
      threads: plain,
      environmentId,
      searchQuery: "",
      now: NOW,
    });
    expect(plainLayout.stageHeadings).toEqual([]);
  });
});
