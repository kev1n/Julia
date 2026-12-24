import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { makeThreadShellFixture } from "../test-fixtures";
import { buildHomeProjectScopes } from "../features/home/homeThreadList";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  getThreadListOrderedSection,
} from "../features/threads/threadList";
import {
  groupThreadSidebarItems,
  type GroupedSidebarRow,
} from "../features/threads/threadSidebarGroups";
import { collapseStageRows, sameTriageRankRows } from "./threadListStages";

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
  row.type === "list-thread"
    ? row.item.thread.id
    : row.type === "list-stage"
      ? `[${row.stage}]`
      : row.type === "project-header"
        ? `<${row.scope.title}>`
        : row.type;

describe("phone thread list stages", () => {
  const layout = buildThreadListItems({ threads, environmentId, searchQuery: "", now: NOW });
  const items = buildThreadListRowItems({
    items: layout.items,
    pendingTasks: [],
    stageHeadings: layout.stageHeadings ?? [],
  });

  it("heads the open threads by stage, most urgent first, and leaves pins alone", () => {
    expect(items.map(rowLabel)).toEqual([
      "pin",
      "[waiting_on_user]",
      "waiting-q",
      "[doing]",
      "doing-q",
      "doing-p",
      "[done]",
      "done-q",
      "[uncataloged]",
      "plain-p",
    ]);
  });

  it("shows what a thread asks in Waiting on you only, from the tab that put its row there", () => {
    const asking = {
      ...triage("waiting_on_user"),
      needs: [{ kind: "money", text: "Approve it?" }],
    };
    const chat = [
      thread("tab-1", "p", { triage: triage("done") }),
      thread("tab-2", "p", { chatGroupId: ThreadId.make("tab-1"), triage: asking }),
    ];
    const asks = (selectedThreadKey: string) =>
      buildThreadListItems({
        threads: [
          ...chat,
          thread("pin", "p", { pinnedAt: NOW, triage: asking }),
          thread("woken", "p", { triage: { ...asking, stage: "doing" } }),
        ],
        environmentId,
        searchQuery: "",
        now: NOW,
        selectedThreadKey,
      }).items.map((item) => [item.thread.id, item.asks]);
    expect(asks(`${environmentId}:tab-1`)).toEqual([
      ["pin", undefined],
      ["tab-1", asking.needs],
      ["woken", undefined],
    ]);
  });

  it("lists Waiting below Uncataloged", () => {
    const withLater = [...threads, thread("later-p", "p", { triage: triage("waiting", "high") })];
    const later = buildThreadListItems({
      threads: withLater,
      environmentId,
      searchQuery: "",
      now: NOW,
    });
    const rows = buildThreadListRowItems({
      items: later.items,
      pendingTasks: [],
      stageHeadings: later.stageHeadings ?? [],
    });
    expect(rows.map(rowLabel).slice(-4)).toEqual([
      "[uncataloged]",
      "plain-p",
      "[waiting]",
      "later-p",
    ]);
  });

  it("keeps each project once, with its threads split by stage inside it", () => {
    expect(
      groupThreadSidebarItems({
        items,
        scopes,
        collapsedKeys: new Set(),
        selectedThreadKey: null,
      }).map(rowLabel),
    ).toEqual([
      "pin",
      "<p>",
      "[doing]",
      "doing-p",
      "[uncataloged]",
      "plain-p",
      "<q>",
      "[waiting_on_user]",
      "waiting-q",
      "[doing]",
      "doing-q",
      "[done]",
      "done-q",
    ]);
  });

  it("plans moves against the same order, and only within one stage, urgency and importance", () => {
    const ordered = getThreadListOrderedSection({ threads, section: "active", now: NOW });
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

  it("keeps each project folder once in folder mode, split by stage inside", () => {
    const folderLayout = buildThreadListItems({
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
    const folderItems = buildThreadListRowItems({
      items: folderLayout.items,
      pendingTasks: [],
      projectFolders: folderLayout.projectFolders,
      stageHeadings: folderLayout.stageHeadings ?? [],
    });
    expect(
      folderItems.map((row) =>
        row.type === "list-project-folder" ? `<${row.folderKey}>` : rowLabel(row),
      ),
    ).toEqual([
      "pin",
      "<p>",
      "[doing]",
      "doing-p",
      "[uncataloged]",
      "plain-p",
      "<q>",
      "[waiting_on_user]",
      "waiting-q",
      "[doing]",
      "doing-q",
      "[done]",
      "done-q",
    ]);
    const keys = folderItems.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("adds no headings while nothing is cataloged", () => {
    const plain = [thread("a", "p"), thread("b", "q")];
    const plainLayout = buildThreadListItems({
      threads: plain,
      environmentId,
      searchQuery: "",
      now: NOW,
    });
    expect(plainLayout.stageHeadings).toEqual([]);
  });
});

describe("collapsing a stage group", () => {
  const layout = buildThreadListItems({ threads, environmentId, searchQuery: "", now: NOW });
  const grouped = groupThreadSidebarItems({
    items: buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [],
      stageHeadings: layout.stageHeadings ?? [],
    }),
    scopes,
    collapsedKeys: new Set(),
    selectedThreadKey: null,
  });
  const qDoing = `active:${scopes[1]!.key}:stage:doing`;

  it("hides that project's stage rows, keeps the selected one, and leaves other projects alone", () => {
    expect(collapseStageRows(grouped, new Set([qDoing]), null).map(rowLabel)).toEqual([
      "pin",
      "<p>",
      "[doing]",
      "doing-p",
      "[uncataloged]",
      "plain-p",
      "<q>",
      "[waiting_on_user]",
      "waiting-q",
      "[doing]",
      "[done]",
      "done-q",
    ]);
    expect(
      collapseStageRows(grouped, new Set([qDoing]), `${environmentId}:doing-q`).map(rowLabel),
    ).toContain("doing-q");
  });

  it("marks each heading expanded or not, keyed by project and stage, with no count", () => {
    const headings = collapseStageRows(grouped, new Set([qDoing]), null).filter(
      (row) => row.type === "list-stage",
    );
    expect(headings.map((row) => [row.collapseKey, row.expanded])).toEqual([
      [`active:${scopes[0]!.key}:stage:doing`, true],
      [`active:${scopes[0]!.key}:stage:uncataloged`, true],
      [`active:${scopes[1]!.key}:stage:waiting_on_user`, true],
      [qDoing, false],
      [`active:${scopes[1]!.key}:stage:done`, true],
    ]);
    expect(headings.every((row) => !("count" in row))).toBe(true);
  });

  it("keys a heading of the list without folders by its first row's project", () => {
    const flat = buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [],
      stageHeadings: layout.stageHeadings ?? [],
    });
    const key = `active:${environmentId}:q:stage:waiting_on_user`;
    expect(collapseStageRows(flat, new Set([key]), null).map(rowLabel)).not.toContain("waiting-q");
  });
});

it("hides a thread group heading and its threads inside a collapsed stage", () => {
  const rowFor = (id: string) => ({
    type: "list-thread" as const,
    item: { thread: thread(id, "p") },
  });
  const items = [
    {
      type: "list-stage" as const,
      key: "s-doing",
      stage: "doing" as const,
      collapseKey: "k:doing",
    },
    { type: "list-group" as const, key: "g1" },
    rowFor("in-group"),
    rowFor("in-group-2"),
    { type: "list-stage" as const, key: "s-done", stage: "done" as const, collapseKey: "k:done" },
    rowFor("done-row"),
  ];
  const labels = (selected: string | null) =>
    collapseStageRows(items, new Set(["k:doing"]), selected).map((row) =>
      "item" in row ? row.item.thread.id : row.key,
    );
  expect(labels(null)).toEqual(["s-doing", "s-done", "done-row"]);
  expect(labels(`${environmentId}:in-group-2`)).toEqual([
    "s-doing",
    "g1",
    "in-group-2",
    "s-done",
    "done-row",
  ]);
});
