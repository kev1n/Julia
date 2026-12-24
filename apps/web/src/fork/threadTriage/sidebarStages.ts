/**
 * Fork: inside each project folder of the sidebar's open threads, the threads
 * list by stage under small headings (FORK.md "Thread triage").
 */
import {
  stageHeadings,
  threadTriageGroup,
  type ThreadTriageGroup,
  type TriageOf,
} from "@t3tools/client-runtime/state/thread-triage-order";

/** A project's stage group in the expansion state project folders keep; default expanded. */
export const stageExpansionKey = (projectKey: string, stage: ThreadTriageGroup) =>
  `sidebar:active:${projectKey}:stage:${stage}`;

export const isStageExpanded = (
  expandedById: Readonly<Record<string, boolean>>,
  projectKey: string,
  stage: ThreadTriageGroup,
) => expandedById[stageExpansionKey(projectKey, stage)] ?? true;

/**
 * A collapsed stage group, like a collapsed folder, still lists the open thread.
 * Collapse applies only where the project shows stage headings.
 */
export function visibleInStageGroups<T>(
  threads: T[],
  stages: boolean,
  expandedById: Readonly<Record<string, boolean>>,
  projectKey: string,
  triageOf: TriageOf<T>,
  isOpen: (thread: T) => boolean,
): T[] {
  // Without a cataloged thread the project shows no headings, so nothing can reopen a group.
  if (!stages || threads.every((thread) => !triageOf(thread))) return threads;
  return threads.filter(
    (thread) =>
      isOpen(thread) ||
      isStageExpanded(expandedById, projectKey, threadTriageGroup(triageOf(thread))),
  );
}

/**
 * A project folder's rows, in stage order, with `heading(stage)` before each
 * stage's first row when `stages` is on. Headings follow every thread of an
 * open folder, so a collapsed stage keeps its heading; rows are the folder's
 * visible ones. No headings while none of them is cataloged.
 */
export function withStageRows<T, Out>(
  group: {
    readonly threads: readonly T[];
    readonly visibleThreads: readonly T[];
    readonly expanded: boolean;
  },
  stages: boolean,
  triageOf: TriageOf<T>,
  row: (thread: T) => Out,
  heading: (stage: ThreadTriageGroup) => readonly Out[],
): Out[] {
  if (!stages) return group.visibleThreads.map(row);
  const listed = group.expanded ? group.threads : group.visibleThreads;
  const visible = new Set(group.visibleThreads);
  const starts = new Map(
    stageHeadings(listed, (thread) => threadTriageGroup(triageOf(thread))).map((entry) => [
      entry.index,
      entry.group,
    ]),
  );
  return listed.flatMap((thread, index) => {
    const stage = starts.get(index);
    return [...(stage ? heading(stage) : []), ...(visible.has(thread) ? [row(thread)] : [])];
  });
}

type TriageItem = {
  readonly kind: string;
  readonly triageRank?: number | undefined;
};

/** Open threads reorder by hand only among threads of one stage, urgency and importance. */
export const crossesTriageRank = (active: TriageItem, over: TriageItem): boolean =>
  over.kind === "thread" && over.triageRank !== active.triageRank;

type ProjectChild = {
  readonly kind: string;
  readonly marker?: string;
  readonly stage?: ThreadTriageGroup | undefined;
  readonly triageStage?: ThreadTriageGroup | undefined;
};

/**
 * A project folder's children while a row is dragged: its other markers first,
 * then each stage heading, in order, with that stage's rows under it (none
 * under a collapsed stage).
 */
export function withStageHeadersAmongRows<Marker extends ProjectChild, Row extends ProjectChild>(
  markers: readonly Marker[],
  rows: readonly Row[],
): Array<Marker | Row> {
  const headers = markers.filter((marker) => marker.marker === "stage-header");
  const others = markers.filter((marker) => marker.marker !== "stage-header");
  if (headers.length === 0) return [...others, ...rows];
  const headed = new Set(headers.map((header) => header.stage));
  return [
    ...others,
    ...headers.flatMap((header) => [
      header,
      ...rows.filter((row) => row.triageStage === header.stage),
    ]),
    ...rows.filter((row) => !headed.has(row.triageStage)),
  ];
}

type KeyedItem =
  | {
      readonly kind: "marker";
      readonly marker: string;
      readonly projectKey?: string | undefined;
      readonly stage?: ThreadTriageGroup | undefined;
    }
  | {
      readonly kind: "thread" | "group" | "project";
      readonly key: string;
      readonly section: string;
      readonly triageRank?: number | undefined;
      readonly hasAsk?: boolean;
    };

/**
 * One list item's part of the key the sidebar keeps its list by. A row's rank
 * and a heading's stage are in it, so a changed catalog replaces the list the
 * drag checks read even when the order stays the same. So is a row's ask line,
 * whose height the list's motion has to measure again.
 */
export const sidebarListItemKey = (item: KeyedItem): string =>
  item.kind === "marker"
    ? item.stage === undefined
      ? item.marker
      : `${item.marker}:${item.projectKey ?? ""}:${item.stage}`
    : `${item.section}:${item.key}${
        item.kind === "thread" && item.triageRank !== undefined ? `:${item.triageRank}` : ""
      }${item.kind === "thread" && item.hasAsk ? ":ask" : ""}`;
