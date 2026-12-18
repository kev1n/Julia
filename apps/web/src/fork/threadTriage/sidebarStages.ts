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

/**
 * A project's rows, already in stage order, with `heading(stage, count)` before
 * each stage's first row. No headings while none of them is cataloged.
 */
export function withStageRows<T, Out>(
  threads: readonly T[],
  triageOf: TriageOf<T>,
  row: (thread: T) => Out,
  heading: (stage: ThreadTriageGroup, count: number) => readonly Out[],
): Out[] {
  const starts = new Map(
    stageHeadings(threads, (thread) => threadTriageGroup(triageOf(thread))).map((entry) => [
      entry.index,
      entry,
    ]),
  );
  return threads.flatMap((thread, index) => {
    const start = starts.get(index);
    return start ? [...heading(start.group, start.count), row(thread)] : [row(thread)];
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
 * then its rows with each stage heading before that stage's first row.
 */
export function withStageHeadersAmongRows<Marker extends ProjectChild, Row extends ProjectChild>(
  markers: readonly Marker[],
  rows: readonly Row[],
): Array<Marker | Row> {
  const headers = new Map(
    markers.flatMap((marker) =>
      marker.marker === "stage-header" && marker.stage ? [[marker.stage, marker] as const] : [],
    ),
  );
  const placed = new Set<ThreadTriageGroup>();
  return [
    ...markers.filter((marker) => marker.marker !== "stage-header"),
    ...rows.flatMap((row) => {
      const header = row.triageStage ? headers.get(row.triageStage) : undefined;
      if (!header || placed.has(row.triageStage!)) return [row];
      placed.add(row.triageStage!);
      return [header, row];
    }),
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
    };

/**
 * One list item's part of the key the sidebar keeps its list by. A row's rank
 * and a heading's stage are in it, so a changed catalog replaces the list the
 * drag checks read even when the order stays the same.
 */
export const sidebarListItemKey = (item: KeyedItem): string =>
  item.kind === "marker"
    ? item.stage === undefined
      ? item.marker
      : `${item.marker}:${item.projectKey ?? ""}:${item.stage}`
    : `${item.section}:${item.key}${
        item.kind === "thread" && item.triageRank !== undefined ? `:${item.triageRank}` : ""
      }`;
