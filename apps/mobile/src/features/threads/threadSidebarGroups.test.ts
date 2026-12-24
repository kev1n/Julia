import { expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildHomeProjectScopes } from "../home/homeThreadList";
import { buildThreadListItems, buildThreadListRowItems } from "./threadList";
import { groupThreadSidebarItems } from "./threadSidebarGroups";

const environmentId = EnvironmentId.make("local");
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
const threads = [
  { id: "pin-p", projectId: "p", pinnedAt: "2026-01-02T00:00:00.000Z" },
  { id: "pin-q", projectId: "q", pinnedAt: "2026-01-02T00:00:00.000Z" },
  { id: "active-p", projectId: "p", pinnedAt: null },
  { id: "active-q", projectId: "q", pinnedAt: null },
].map((input) =>
  makeThreadShellFixture({
    ...input,
    environmentId,
    id: ThreadId.make(input.id),
    projectId: ProjectId.make(input.projectId),
    title: input.id,
  }),
);
const layout = buildThreadListItems({
  threads,
  environmentId,
  searchQuery: "",
  now: "2026-01-03T00:00:00.000Z",
});
const items = buildThreadListRowItems({
  items: layout.items,
  pendingTasks: [],
  settledCount: 0,
  settledShelfHeaderIndex: null,
});

it("keeps pins on one shelf above the project groups, as on web", () => {
  const grouped = groupThreadSidebarItems({
    items,
    scopes,
    collapsedKeys: new Set(),
    selectedThreadKey: null,
  });
  expect(
    grouped.map((row) =>
      row.type === "project-header"
        ? row.scope.title
        : row.type === "list-thread"
          ? row.item.thread.id
          : row.type,
    ),
  ).toEqual(["pin-p", "pin-q", "p", "active-p", "q", "active-q"]);
});

it("collapses a project's rows in one section, retaining the selected thread", () => {
  const grouped = groupThreadSidebarItems({
    items,
    scopes,
    collapsedKeys: new Set([`active:${scopes[0]!.key}`]),
    selectedThreadKey: "local:pin-p",
  });
  expect(
    grouped.filter((row) => row.type === "list-thread").map((row) => row.item.thread.id),
  ).toEqual(["pin-p", "pin-q", "active-q"]);
  expect(grouped.filter((row) => row.type === "project-header").map((row) => row.count)).toEqual([
    1, 1,
  ]);
});
