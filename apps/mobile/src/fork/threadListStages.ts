/**
 * Fork: the phone's open threads by stage (FORK.md "Thread triage"). With
 * project folders, each project's threads split by stage inside its folder;
 * without them the stages head the open list. The order and headings come from
 * `@t3tools/client-runtime/state/thread-triage-order`, shared with the web sidebar.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ThreadListV2ProjectFolder } from "@t3tools/client-runtime/state/thread-list";
import {
  stageHeadings,
  stripTriageOf,
  threadTriageGroup,
  threadTriageRank,
  type ThreadTriageGroup,
  type TriageOf,
} from "@t3tools/client-runtime/state/thread-triage-order";

export interface ThreadListStageHeading {
  /** The list index of the stage's first row. */
  readonly index: number;
  readonly stage: ThreadTriageGroup;
  readonly count: number;
  /** The project folder it heads a stage of; absent in the open list without folders. */
  readonly folderKey?: string;
}

type Row = { readonly thread: EnvironmentThreadShell };

/** Headings for the open rows `items[start, end)`, which are in stage order. */
export function threadListStageHeadings(
  items: ReadonlyArray<Row>,
  start: number,
  end: number,
  triageOf: TriageOf<EnvironmentThreadShell>,
  folderKey?: string,
): ThreadListStageHeading[] {
  return stageHeadings(items.slice(start, end), (row) =>
    threadTriageGroup(triageOf(row.thread)),
  ).map((heading) => ({
    index: start + heading.index,
    stage: heading.group,
    count: heading.count,
    ...(folderKey === undefined ? {} : { folderKey }),
  }));
}

/** Folder mode: each project folder's shown rows by stage. */
export function folderStageHeadings(
  items: ReadonlyArray<Row>,
  folders: ReadonlyArray<ThreadListV2ProjectFolder>,
  triageOf: TriageOf<EnvironmentThreadShell>,
): ThreadListStageHeading[] {
  return folders.flatMap((folder) =>
    threadListStageHeadings(
      items,
      folder.startIndex,
      folder.startIndex + folder.rowCount,
      triageOf,
      folder.key,
    ),
  );
}

/** Inserts each heading before its first row, above a thread group heading that starts there. */
export function withStageHeadings<Item extends { readonly type: string; readonly key: string }>(
  items: readonly Item[],
  headingByRowKey: ReadonlyMap<string, Item>,
): Item[] {
  if (headingByRowKey.size === 0) return [...items];
  const result: Item[] = [];
  for (const item of items) {
    const heading = headingByRowKey.get(item.key);
    if (heading) {
      const groupHeading = result.at(-1)?.type === "v2-group" ? result.pop() : undefined;
      result.push(heading, ...(groupHeading ? [groupHeading] : []));
    }
    result.push(item);
  }
  return result;
}

/**
 * One project's rows, in stage order, with a stage heading before each stage's
 * first row; `stageOf` reads the stage from the open list's headings.
 */
export function withProjectStageHeadings<Item>(
  rows: readonly Item[],
  stageOf: (row: Item) => ThreadTriageGroup,
  heading: (stage: ThreadTriageGroup, count: number) => Item,
): Item[] {
  const starts = new Map(stageHeadings(rows, stageOf).map((entry) => [entry.index, entry]));
  return rows.flatMap((row, index) => {
    const start = starts.get(index);
    return start ? [heading(start.group, start.count), row] : [row];
  });
}

/** Open threads move by hand only among threads of one stage, urgency and importance. */
export function sameTriageRankRows<T extends EnvironmentThreadShell>(
  rows: readonly T[],
  thread: EnvironmentThreadShell,
  threads: readonly EnvironmentThreadShell[],
): T[] {
  const triageOf = stripTriageOf(threads);
  const rank = threadTriageRank(triageOf(thread));
  return rows.filter((row) => threadTriageRank(triageOf(row)) === rank);
}

/** A row's move group key, split by catalog rank so moves stay inside one rank. */
export function triageRankKey(
  threads: readonly EnvironmentThreadShell[],
  key: (thread: EnvironmentThreadShell) => string,
): (thread: EnvironmentThreadShell) => string {
  const triageOf = stripTriageOf(threads);
  return (thread) => `${key(thread)}\u0000${threadTriageRank(triageOf(thread))}`;
}
