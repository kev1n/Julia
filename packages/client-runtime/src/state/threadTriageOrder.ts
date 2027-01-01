/**
 * Fork: the open threads list in stage groups, each sorted most urgent, then most
 * important, first. Web and mobile both order and group through here
 * (FORK.md "Thread triage").
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadTriage,
  ThreadTriageLevel,
  ThreadTriageStage,
} from "@t3tools/contracts/threadTriage";
import { chatStripId, type ChatStripMember } from "@t3tools/shared/chatStrip";

export type ThreadTriageGroup = ThreadTriageStage | "uncataloged";

/**
 * List order: what waits on the user first, then uncataloged threads, then
 * threads that wait for time to pass before their agent checks back.
 */
const GROUP_RANK: Record<ThreadTriageGroup, number> = {
  waiting_on_user: 0,
  doing: 1,
  shipping: 2,
  done: 3,
  uncataloged: 4,
  waiting: 5,
};

/**
 * A stage group's heading in the thread lists. English in every language, so that the
 * translation catalogs stay upstream's (FORK.md "Deviations").
 */
export const THREAD_TRIAGE_GROUP_LABEL: Record<ThreadTriageGroup, string> = {
  waiting_on_user: "Waiting on you",
  doing: "Doing",
  shipping: "Shipping",
  done: "Done",
  uncataloged: "Uncataloged",
  waiting: "Waiting",
};

/** The switch between stage groups and one list by the user's last message. English as above. */
export const THREAD_ORDER_LABEL = {
  byStage: "Group by stage",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- English in every language, as the stage headings
  byLastMessage: "Sort by last message",
  byLastMessageShort: "By last message",
} as const;

/** What the switch does next. */
export const threadOrderSwitchLabel = (sortByLastMessage: boolean) =>
  sortByLastMessage ? THREAD_ORDER_LABEL.byStage : THREAD_ORDER_LABEL.byLastMessage;

type Triaged = ThreadTriage | null | undefined;
export type TriageOf<T> = (thread: T) => Triaged;

const LEVEL_RANK: Record<ThreadTriageLevel, number> = { high: 0, medium: 1, low: 2 };

export const threadTriageGroup = (triage: Triaged): ThreadTriageGroup =>
  triage?.stage ?? "uncataloged";

/**
 * What a thread in Waiting on you asks. In another stage the asks are only kept, as while a run
 * the user did not start is working. The thread's own array, so an unchanged row keeps it.
 */
export const waitingAsks = (triage: Triaged) =>
  triage?.stage === "waiting_on_user" && triage.needs?.length ? triage.needs : undefined;

/** Lower lists first. Threads of equal rank keep their order, which the user may drag. */
export function threadTriageRank(triage: Triaged): number {
  const group = GROUP_RANK[threadTriageGroup(triage)] * 9;
  return triage ? group + LEVEL_RANK[triage.urgency] * 3 + LEVEL_RANK[triage.importance] : group;
}

/** Stable: within one rank the incoming order stays. */
export function orderByThreadTriage<T>(threads: readonly T[], triageOf: TriageOf<T>): T[] {
  return threads
    .map((thread, index) => ({ thread, index, rank: threadTriageRank(triageOf(thread)) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ thread }) => thread);
}

type StripThread = ChatStripMember & {
  readonly environmentId: EnvironmentId;
  readonly triage?: Triaged;
};

/**
 * A chat with several tabs is one row: it takes its most pressing tab's catalog
 * (stage first, then urgency, then importance).
 */
export function stripTriageOf<T extends StripThread>(threads: readonly T[]): TriageOf<T> {
  const byId = new Map(threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]));
  const stripKey = (thread: T) =>
    `${thread.environmentId}:${chatStripId(thread, (id) => byId.get(`${thread.environmentId}:${id}`))}`;
  // An uncataloged tab competes too: it outranks a Waiting tab.
  const best = new Map<string, ThreadTriage | null>();
  for (const thread of threads) {
    const triage = thread.triage ?? null;
    const key = stripKey(thread);
    if (!best.has(key) || threadTriageRank(triage) < threadTriageRank(best.get(key)))
      best.set(key, triage);
  }
  return (thread) =>
    (best.has(stripKey(thread)) ? best.get(stripKey(thread))! : thread.triage) ?? null;
}

export interface StageHeading {
  /** The position of the stage's first row among the rows given. */
  readonly index: number;
  readonly group: ThreadTriageGroup;
}

/**
 * One heading before each stage's first row, for rows already in stage order:
 * the open list, or one project's open threads. None while no row is
 * cataloged, so such a list looks as it did before.
 */
export function stageHeadings<T>(
  rows: readonly T[],
  groupOf: (row: T) => ThreadTriageGroup,
): StageHeading[] {
  const headings: StageHeading[] = [];
  rows.forEach((row, index) => {
    const group = groupOf(row);
    if (headings.at(-1)?.group !== group) headings.push({ index, group });
  });
  return headings.every((heading) => heading.group === "uncataloged") ? [] : headings;
}

export interface ThreadListStageHeading {
  /** The list index of the stage's first row. */
  readonly index: number;
  readonly stage: ThreadTriageGroup;
  /** The project folder it heads a stage of; absent in the open list without folders. */
  readonly folderKey?: string;
}

/** Headings for the open rows `items[start, end)`, which are in stage order. */
export function threadListStageHeadings<T>(
  items: ReadonlyArray<{ readonly thread: T }>,
  start: number,
  end: number,
  triageOf: TriageOf<T>,
  folderKey?: string,
): ThreadListStageHeading[] {
  return stageHeadings(items.slice(start, end), (row) =>
    threadTriageGroup(triageOf(row.thread)),
  ).map((heading) => ({
    index: start + heading.index,
    stage: heading.group,
    ...(folderKey === undefined ? {} : { folderKey }),
  }));
}

/** Folder mode: each project folder's shown rows by stage. */
export function folderStageHeadings<T>(
  items: ReadonlyArray<{ readonly thread: T }>,
  folders: ReadonlyArray<{
    readonly key: string;
    readonly startIndex: number;
    readonly rowCount: number;
  }>,
  triageOf: TriageOf<T>,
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
