/**
 * Fork: the open threads list in stage groups, each sorted most urgent, then most
 * important, first. Web and mobile both order and group through here
 * (FORK.md "Thread triage").
 */
import {
  THREAD_TRIAGE_STAGES,
  type EnvironmentId,
  type ThreadTriage,
  type ThreadTriageLevel,
  type ThreadTriageStage,
} from "@t3tools/contracts";
import { chatStripId, type ChatStripMember } from "@t3tools/shared/chatStrip";
import { mFallback, msg, type M } from "gt-i18n";

export type ThreadTriageGroup = ThreadTriageStage | "uncataloged";

/** List order: what waits on the user first, uncataloged threads last. */
const THREAD_TRIAGE_GROUPS: ReadonlyArray<ThreadTriageGroup> = [
  ...THREAD_TRIAGE_STAGES,
  "uncataloged",
];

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
  }
}

type Triaged = ThreadTriage | null | undefined;
export type TriageOf<T> = (thread: T) => Triaged;

const LEVEL_RANK: Record<ThreadTriageLevel, number> = { high: 0, medium: 1, low: 2 };
const GROUP_RANK = new Map(THREAD_TRIAGE_GROUPS.map((group, index) => [group, index]));

export const threadTriageGroup = (triage: Triaged): ThreadTriageGroup =>
  triage?.stage ?? "uncataloged";

/** Lower lists first. Threads of equal rank keep their order, which the user may drag. */
export function threadTriageRank(triage: Triaged): number {
  const group = GROUP_RANK.get(threadTriageGroup(triage))! * 9;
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
  const best = new Map<string, ThreadTriage>();
  for (const thread of threads) {
    if (!thread.triage) continue;
    const key = stripKey(thread);
    const current = best.get(key);
    if (!current || threadTriageRank(thread.triage) < threadTriageRank(current))
      best.set(key, thread.triage);
  }
  return (thread) => best.get(stripKey(thread)) ?? thread.triage ?? null;
}

export interface StageHeading {
  /** The position of the stage's first row among the rows given. */
  readonly index: number;
  readonly group: ThreadTriageGroup;
  readonly count: number;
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
    const last = headings.at(-1);
    if (last?.group === group) headings[headings.length - 1] = { ...last, count: last.count + 1 };
    else headings.push({ index, group, count: 1 });
  });
  return headings.every((heading) => heading.group === "uncataloged") ? [] : headings;
}
