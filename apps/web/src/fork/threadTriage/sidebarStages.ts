/**
 * Fork: the sidebar's open threads in stage groups, with project folders inside
 * each stage (FORK.md "Thread triage").
 */
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  groupByThreadTriage,
  type ThreadTriageGroup,
  type TriageOf,
} from "@t3tools/client-runtime/state/thread-triage-order";

import {
  groupSidebarThreadsUnderProjects,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";

export interface SidebarStageBlock<T> {
  /** Null when no open thread is cataloged: the list then has no stage headings. */
  readonly stage: ThreadTriageGroup | null;
  /**
   * The block that lists every project, threads or not, with the drafts and drop
   * targets a project folder holds: the uncataloged one, which new threads join.
   */
  readonly allProjects: boolean;
  readonly groups: ReadonlyArray<{
    readonly project: SidebarProjectSnapshot;
    readonly threads: T[];
  }>;
  readonly ungrouped: T[];
}

/** `threads` arrive in list order (stage, then urgency and importance). */
export function groupSidebarStages<
  T extends { environmentId: EnvironmentId; projectId: ProjectId },
>(
  threads: readonly T[],
  triageOf: TriageOf<T>,
  projects: readonly SidebarProjectSnapshot[],
): SidebarStageBlock<T>[] {
  const stages = groupByThreadTriage(threads, triageOf);
  if (stages.every(({ group }) => group === "uncataloged")) {
    return [
      { stage: null, allProjects: true, ...groupSidebarThreadsUnderProjects(threads, projects) },
    ];
  }
  return [
    ...stages.flatMap(({ group, threads: members }) => {
      if (group === "uncataloged") return [];
      const grouped = groupSidebarThreadsUnderProjects(members, projects);
      return [
        {
          stage: group,
          allProjects: false,
          groups: grouped.groups.filter((folder) => folder.threads.length > 0),
          ungrouped: grouped.ungrouped,
        },
      ];
    }),
    {
      stage: "uncataloged",
      allProjects: true,
      ...groupSidebarThreadsUnderProjects(
        stages.find(({ group }) => group === "uncataloged")?.threads ?? [],
        projects,
      ),
    },
  ];
}

/** A stage block's own key for a project folder; the all-projects block keeps the plain key. */
export const sidebarStageProjectKey = (
  block: Pick<SidebarStageBlock<unknown>, "stage" | "allProjects">,
  projectKey: string,
) => (block.allProjects ? projectKey : `${block.stage}:${projectKey}`);

type TriageItem = {
  readonly kind: string;
  readonly triageRank?: number | undefined;
  readonly triageStage?: ThreadTriageGroup | undefined;
};

/** Open threads reorder by hand only among threads of one stage, urgency and importance. */
export function crossesTriageRank(active: TriageItem, over: TriageItem): boolean {
  if (over.kind === "thread") return over.triageRank !== active.triageRank;
  return (
    over.kind === "project" &&
    over.triageStage !== undefined &&
    over.triageStage !== active.triageStage
  );
}

/** The id of a stage's heading among the sidebar's markers. */
export const sidebarStageHeaderKey = (stage: ThreadTriageGroup) => `stage:${stage}`;
