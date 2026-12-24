/**
 * Fork: the phone's open threads by stage (FORK.md "Thread triage"). With
 * project folders, each project's threads split by stage inside its folder;
 * without them the stages head the open list. The order and headings come from
 * `@t3tools/client-runtime/state/thread-triage-order`, shared with the web sidebar.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  stageHeadings,
  stripTriageOf,
  threadTriageRank,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";

type Row = { readonly thread: EnvironmentThreadShell };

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
      const groupHeading = result.at(-1)?.type === "list-group" ? result.pop() : undefined;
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
  heading: (stage: ThreadTriageGroup) => Item,
): Item[] {
  const starts = new Map(stageHeadings(rows, stageOf).map((entry) => [entry.index, entry]));
  return rows.flatMap((row, index) => {
    const start = starts.get(index);
    return start ? [heading(start.group), row] : [row];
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

/** A project's stage group in the collapsed keys the project folders keep. */
export const stageCollapseKey = (projectCollapseKey: string, stage: ThreadTriageGroup) =>
  `${projectCollapseKey}:stage:${stage}`;

type ListRow =
  | {
      readonly type: "list-stage";
      readonly key: string;
      readonly stage: ThreadTriageGroup;
      readonly collapseKey?: string;
      readonly expanded?: boolean;
    }
  | { readonly type: "list-thread"; readonly item: Row }
  | { readonly type: string };

/**
 * Collapses each stage group whose key is in `collapsedKeys`, as a collapsed
 * project folder does: its rows are hidden except the selected thread. A
 * heading without a project's key (the open list without folders) takes its
 * first row's project.
 */
export function collapseStageRows<Item extends ListRow>(
  items: readonly Item[],
  collapsedKeys: ReadonlySet<string>,
  selectedThreadKey: string | null,
): readonly Item[] {
  if (!items.some((item) => item.type === "list-stage")) return items;
  const result: Item[] = [];
  let hiding = false;
  // A thread group heading inside a collapsed stage shows only with a thread it keeps.
  let heldGroup: Item | undefined;
  items.forEach((item, index) => {
    if (item.type === "list-stage" && "stage" in item) {
      const first = items
        .slice(index + 1)
        .find(
          (next): next is Extract<Item, { type: "list-thread"; item: Row }> =>
            next.type === "list-thread",
        );
      const thread = first && "item" in first ? first.item.thread : undefined;
      const collapseKey =
        item.collapseKey ??
        stageCollapseKey(`active:${thread?.environmentId}:${thread?.projectId}`, item.stage);
      const expanded = !collapsedKeys.has(collapseKey);
      hiding = !expanded;
      heldGroup = undefined;
      result.push({ ...item, collapseKey, expanded });
      return;
    }
    if (item.type === "list-group" && hiding) {
      heldGroup = item;
      return;
    }
    if (item.type === "list-thread" && "item" in item) {
      const thread = item.item.thread;
      if (hiding && `${thread.environmentId}:${thread.id}` !== selectedThreadKey) return;
      if (heldGroup) result.push(heldGroup);
      heldGroup = undefined;
      result.push(item);
      return;
    }
    // Anything else (a project, folder, shelf or pending row) ends the stage group.
    if (item.type !== "list-group") hiding = false;
    heldGroup = undefined;
    result.push(item);
  });
  return result;
}
