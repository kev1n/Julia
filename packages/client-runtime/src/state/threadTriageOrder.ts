/**
 * Fork: the open threads list in stage groups, each sorted most urgent, then most
 * important, first. Web and mobile both order and group through here
 * (FORK.md "Thread triage").
 */
import {
  type EnvironmentId,
  type ThreadTriage,
  type ThreadTriageLevel,
  type ThreadTriageStage,
} from "@t3tools/contracts";
import { chatStripId, type ChatStripMember } from "@t3tools/shared/chatStrip";
import { mFallback, msg, type M } from "gt-i18n";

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

/** A stage group's heading in the thread lists. */
export function threadTriageGroupLabel(group: ThreadTriageGroup, resolve: M = mFallback): string {
  switch (group) {
    case "waiting_on_user":
      return resolve(msg({ context: "thread list stage heading" })`Waiting on you`);
    case "doing":
      return resolve(msg({ context: "thread list stage heading" })`Doing`);
    case "shipping":
      return resolve(msg({ context: "thread list stage heading" })`Shipping`);
    case "done":
      return resolve(msg({ context: "thread list stage heading" })`Done`);
    case "uncataloged":
      return resolve(msg({ context: "thread list stage heading" })`Uncataloged`);
    case "waiting":
      return resolve(msg({ context: "thread list stage heading" })`Waiting`);
  }
}

type Triaged = ThreadTriage | null | undefined;
export type TriageOf<T> = (thread: T) => Triaged;

const LEVEL_RANK: Record<ThreadTriageLevel, number> = { high: 0, medium: 1, low: 2 };

export const threadTriageGroup = (triage: Triaged): ThreadTriageGroup =>
  triage?.stage ?? "uncataloged";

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
