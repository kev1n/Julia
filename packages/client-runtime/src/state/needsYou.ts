/**
 * Fork: everything that waits on the user as one list: what threads ask, and what each machine reads
 * from outside T3 (packages/contracts/src/forkAsks.ts, FORK.md "Captains").
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkAskSource, ForkOutsideAsk } from "@t3tools/contracts/forkAsks";

import {
  type AskOf,
  type CaptainEntry,
  type CaptainsView,
  isGone,
  isUnderCaptains,
  latestAt,
  shellKey,
  type ThreadAsk,
  threadAsks,
} from "./captains.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

export interface ThreadNeed {
  readonly type: "thread";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly ask: ThreadAsk;
  /** Whose portrait the row shows; null for a thread no captain runs. */
  readonly captain: CaptainEntry | null;
}

export interface OutsideNeed {
  readonly type: "outside";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly source: Pick<ForkAskSource, "id" | "label">;
  readonly ask: ForkOutsideAsk;
  /** The captain it names, when there is one of that name. */
  readonly captain: CaptainEntry | null;
}

export type Need = ThreadNeed | OutsideNeed;

/** What one machine read from its sources of asks. */
export interface OutsideAsks {
  readonly environmentId: EnvironmentId;
  readonly sources: ReadonlyArray<ForkAskSource>;
}

const threadNeed =
  (captain: CaptainEntry | null) =>
  ({ thread, ask }: AskOf): ThreadNeed => ({
    type: "thread",
    key: `${shellKey(thread)}:${ask.key}`,
    thread,
    ask,
    captain,
  });

/** A settled or snoozed ordinary thread asks nothing until it returns. The longest waiting first. */
function otherThreadNeeds(
  view: CaptainsView,
  listed: ReadonlyArray<EnvironmentThreadShell>,
  now: string,
): ThreadNeed[] {
  return listed
    .filter(
      (thread) =>
        !isGone(thread) &&
        thread.settledOverride !== "settled" &&
        !effectiveSnoozed(thread, { now }) &&
        !isUnderCaptains(view, thread),
    )
    .map((thread) => ({ thread, asks: threadAsks(thread) }))
    .filter(({ asks }) => asks.length > 0)
    .sort((left, right) => latestAt(left.thread).localeCompare(latestAt(right.thread)))
    .flatMap(({ thread, asks }) => asks.map((ask) => threadNeed(null)({ thread, ask })));
}

function outsideNeeds(view: CaptainsView, outside: ReadonlyArray<OutsideAsks>): OutsideNeed[] {
  const byName = new Map(
    view.captains.map((entry) => [entry.captain.name.toLowerCase(), entry] as const),
  );
  return outside.flatMap(({ environmentId, sources }) =>
    sources.flatMap(({ id, label, asks }) =>
      asks.map((ask): OutsideNeed => ({
        type: "outside",
        key: `${environmentId}:${id}:${ask.id}`,
        environmentId,
        source: { id, label },
        ask,
        captain: byName.get(ask.captain?.trim().toLowerCase() ?? "") ?? null,
      })),
    ),
  );
}

/** The captains' in their order, each with its crew's and what outside sources ask in its name. */
export function needsYou(
  view: CaptainsView,
  listed: ReadonlyArray<EnvironmentThreadShell>,
  outside: ReadonlyArray<OutsideAsks>,
  now: string,
): ReadonlyArray<Need> {
  const fromOutside = outsideNeeds(view, outside);
  return [
    ...view.captains.flatMap((entry): Need[] => [
      ...entry.asks.map(threadNeed(entry)),
      ...fromOutside.filter((need) => need.captain === entry),
    ]),
    ...otherThreadNeeds(view, listed, now),
    ...fromOutside.filter((need) => need.captain === null),
  ];
}
