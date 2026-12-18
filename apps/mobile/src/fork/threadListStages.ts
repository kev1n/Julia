/**
 * Fork: the phone's open threads in stage groups (FORK.md "Thread triage"). The
 * order itself comes from `@t3tools/client-runtime/state/thread-triage-order`,
 * shared with the web sidebar.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildProjectFolderSections,
  type ThreadListV2ProjectFolder,
} from "@t3tools/client-runtime/state/thread-list";
import {
  groupByThreadTriage,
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
  /** In project folder mode: the position of the stage's first folder among the folders. */
  readonly folderStart?: number;
}

/**
 * Headings for the open rows `items[start, end)`, which are in stage order. None
 * when no row is cataloged, so such a list looks as it did before.
 */
export function threadListStageHeadings(
  items: ReadonlyArray<{ readonly thread: EnvironmentThreadShell }>,
  start: number,
  end: number,
  triageOf: TriageOf<EnvironmentThreadShell>,
): ThreadListStageHeading[] {
  const headings: ThreadListStageHeading[] = [];
  for (let index = start; index < end; index += 1) {
    const stage = threadTriageGroup(triageOf(items[index]!.thread));
    const last = headings.at(-1);
    if (last?.stage === stage) headings[headings.length - 1] = { ...last, count: last.count + 1 };
    else headings.push({ index, stage, count: 1 });
  }
  return headings.every((heading) => heading.stage === "uncataloged") ? [] : headings;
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

/**
 * Project folder mode: each stage lists its own project folders, in stage
 * order; only the Uncataloged block keeps the empty folders. While no open
 * thread is cataloged it is one block with no heading, as before.
 */
export function buildStagedProjectFolders(
  input: Parameters<typeof buildProjectFolderSections>[0],
  triageOf: TriageOf<EnvironmentThreadShell>,
): {
  readonly folders: ThreadListV2ProjectFolder[];
  readonly visibleThreads: EnvironmentThreadShell[];
  readonly headings: ThreadListStageHeading[];
} {
  const stages = groupByThreadTriage(input.activeThreads, triageOf);
  if (stages.every(({ group }) => group === "uncataloged")) {
    return { ...buildProjectFolderSections(input), headings: [] };
  }
  if (stages.at(-1)?.group !== "uncataloged") stages.push({ group: "uncataloged", threads: [] });
  const folders: ThreadListV2ProjectFolder[] = [];
  const visibleThreads: EnvironmentThreadShell[] = [];
  const headings: ThreadListStageHeading[] = [];
  for (const { group, threads } of stages) {
    const allProjects = group === "uncataloged";
    const built = buildProjectFolderSections({
      ...input,
      projectFolders: allProjects
        ? input.projectFolders
        : {
            ...input.projectFolders,
            groups: input.projectFolders.groups.map((folder) => ({ ...folder, keepEmpty: false })),
          },
      activeThreads: threads,
      startIndex: input.startIndex + visibleThreads.length,
    });
    if (threads.length > 0 || built.folders.length > 0) {
      headings.push({
        index: input.startIndex + visibleThreads.length,
        stage: group,
        count: threads.length,
        folderStart: folders.length,
      });
    }
    folders.push(...built.folders);
    visibleThreads.push(...built.visibleThreads);
  }
  return { folders, visibleThreads, headings };
}

/**
 * Inserts each folder-mode stage heading before its stage's first folder, and
 * keys every folder row by its stage, since one project can have a folder in
 * several stages.
 */
export function withFolderStageHeadings<
  Item extends { readonly type: string; readonly key: string },
>(
  items: readonly Item[],
  headings: ReadonlyArray<ThreadListStageHeading>,
  headingItem: (heading: ThreadListStageHeading) => Item,
): Item[] {
  const staged = headings.filter((heading) => heading.folderStart !== undefined);
  if (staged.length === 0) return [...items];
  const result: Item[] = [];
  let folderIndex = -1;
  let stage: ThreadTriageGroup | undefined;
  for (const item of items) {
    if (item.type === "v2-project-folder") {
      folderIndex += 1;
      const heading = staged.find((candidate) => candidate.folderStart === folderIndex);
      if (heading) {
        stage = heading.stage;
        result.push(headingItem(heading));
      }
    }
    const isFolderRow = item.type === "v2-project-folder" || item.type === "v2-project-folder-more";
    result.push(isFolderRow && stage ? { ...item, key: `${item.key}:${stage}` } : item);
  }
  return result;
}
