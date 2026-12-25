/**
 * Fork: captains, their crews and what waits on the user, derived once from a whole list of thread
 * shells so that no row does work of its own (FORK.md "Captains").
 */
import type { Captain, CrewJob } from "@t3tools/contracts/captain";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { isThreadWorking } from "./threadInbox.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { waitingAsks } from "./threadTriageOrder.ts";

/** One thing a thread waits on the user for. */
export type ThreadAsk =
  /** A sentence its last reply ended with (threadTriage.ts `needs`). */
  | {
      readonly type: "sentence";
      readonly key: string;
      readonly kind: string;
      readonly text: string;
    }
  /** A question or an approval that holds its run; the thread's detail has the words. */
  | { readonly type: "question" | "approval"; readonly key: string };

/** What needs the user first, then what is at work, then what is only open, then the rest. */
export const CREW_GROUPS = ["needs_you", "running", "open", "closed"] as const;
export type CrewGroup = (typeof CREW_GROUPS)[number];

export interface CrewMember {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly job: CrewJob;
  readonly group: CrewGroup;
  readonly asks: ReadonlyArray<ThreadAsk>;
}

export interface CaptainEntry {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly captain: Captain;
  /** In the order the crew panel shows them. */
  readonly crew: ReadonlyArray<CrewMember>;
  /** What it asks in its own chat. */
  readonly ownAsks: ReadonlyArray<ThreadAsk>;
  /** Its own asks, then its crew's, each said once. */
  readonly asks: ReadonlyArray<AskOf>;
  readonly runningCount: number;
  /** The captain or any of its crew is at work. */
  readonly working: boolean;
}

export interface AskOf {
  readonly thread: EnvironmentThreadShell;
  readonly ask: ThreadAsk;
}

export interface CaptainsView {
  /** By `position`, lowest first. */
  readonly captains: ReadonlyArray<CaptainEntry>;
  readonly captainByKey: ReadonlyMap<string, CaptainEntry>;
  /** The captain of each crew thread that is reached through one. */
  readonly captainByCrewKey: ReadonlyMap<string, CaptainEntry>;
}

export const EMPTY_CAPTAINS_VIEW: CaptainsView = {
  captains: [],
  captainByKey: new Map(),
  captainByCrewKey: new Map(),
};

const EMPTY_ASKS: ReadonlyArray<ThreadAsk> = [];

export const shellKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export const isGone = (thread: EnvironmentThreadShell) =>
  thread.archivedAt !== null || thread.deletedAt !== null;

/** Its parent's marks may have been copied onto it. A captain that moved to a new tab is a fork. */
const isChild = (thread: EnvironmentThreadShell) =>
  thread.lineage.relationshipToParent === "subagent";

/** The same sentence twice in one thread is one ask. */
export function threadAsks(thread: EnvironmentThreadShell): ReadonlyArray<ThreadAsk> {
  const needs = waitingAsks(thread.triage);
  const blockedOn =
    thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input"
      ? ("question" as const)
      : thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval"
        ? ("approval" as const)
        : null;
  if (!needs && blockedOn === null) return EMPTY_ASKS;
  const seen = new Set<string>();
  const asks: ThreadAsk[] = blockedOn === null ? [] : [{ type: blockedOn, key: blockedOn }];
  for (const { kind, text } of needs ?? []) {
    if (seen.has(text)) continue;
    seen.add(text);
    asks.push({ type: "sentence", key: text, kind, text });
  }
  return asks;
}

function crewGroupOf(thread: EnvironmentThreadShell, job: CrewJob, asks: number): CrewGroup {
  if (job.state !== "open") return "closed";
  if (asks > 0) return "needs_you";
  return isThreadWorking(thread) ? "running" : "open";
}

export const latestAt = (thread: EnvironmentThreadShell) =>
  thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt ?? thread.createdAt;

function byGroupThenLatest(left: CrewMember, right: CrewMember): number {
  return (
    CREW_GROUPS.indexOf(left.group) - CREW_GROUPS.indexOf(right.group) ||
    latestAt(right.thread).localeCompare(latestAt(left.thread)) ||
    left.key.localeCompare(right.key)
  );
}

function captainEntry(
  thread: EnvironmentThreadShell,
  captain: Captain,
  crew: ReadonlyArray<CrewMember>,
): CaptainEntry {
  // A captain that passes on what a crew thread asks says the same sentence; it counts once.
  const said = new Set<string>();
  const ownAsks = threadAsks(thread);
  const asks = [
    ...ownAsks.map((ask) => ({ thread, ask })),
    ...crew.flatMap((member) => member.asks.map((ask) => ({ thread: member.thread, ask }))),
  ].filter(({ ask }) => {
    if (ask.type !== "sentence") return true;
    if (said.has(ask.text)) return false;
    said.add(ask.text);
    return true;
  });
  const runningCount = crew.filter((member) => member.group === "running").length;
  return {
    key: shellKey(thread),
    thread,
    captain,
    crew,
    ownAsks,
    asks,
    runningCount,
    working: runningCount > 0 || isThreadWorking(thread),
  };
}

const sameCrew = (left: ReadonlyArray<CrewMember>, right: ReadonlyArray<CrewMember>) =>
  left.length === right.length &&
  left.every((member, index) => member.thread === right[index]?.thread);

/**
 * Every captain with its crew. A captain whose thread and crew are the ones `previous` read keeps
 * its entry, so an update elsewhere in the list redraws nothing here.
 */
export function deriveCaptains(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  previous: CaptainsView = EMPTY_CAPTAINS_VIEW,
): CaptainsView {
  const captainThreads: EnvironmentThreadShell[] = [];
  const crewThreads: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    if ((!thread.captain && !thread.crew) || isGone(thread) || isChild(thread)) continue;
    (thread.captain ? captainThreads : crewThreads).push(thread);
  }
  if (captainThreads.length === 0) return EMPTY_CAPTAINS_VIEW;
  const crewByCaptain = new Map<string, CrewMember[]>(
    captainThreads.map((thread) => [shellKey(thread), []]),
  );
  for (const thread of crewThreads) {
    const job = thread.crew!;
    // A captain on a machine this client does not reach leaves its crew in the ordinary list.
    const crew = crewByCaptain.get(scopedThreadKey(job.captain));
    if (!crew) continue;
    const asks = job.state === "open" ? threadAsks(thread) : EMPTY_ASKS;
    crew.push({
      key: shellKey(thread),
      thread,
      job,
      group: crewGroupOf(thread, job, asks.length),
      asks,
    });
  }
  const captains = captainThreads
    .map((thread) => {
      const key = shellKey(thread);
      const crew = crewByCaptain.get(key)!.sort(byGroupThenLatest);
      const before = previous.captainByKey.get(key);
      return before?.thread === thread && sameCrew(before.crew, crew)
        ? before
        : captainEntry(thread, thread.captain!, crew);
    })
    .sort(
      (left, right) =>
        left.captain.position - right.captain.position ||
        left.thread.createdAt.localeCompare(right.thread.createdAt) ||
        left.key.localeCompare(right.key),
    );
  if (
    captains.length === previous.captains.length &&
    captains.every((entry, index) => entry === previous.captains[index])
  )
    return previous;
  return {
    captains,
    captainByKey: new Map(captains.map((entry) => [entry.key, entry])),
    captainByCrewKey: new Map(
      captains.flatMap((entry) => entry.crew.map((member) => [member.key, entry] as const)),
    ),
  };
}

/** Whether a thread is reached through the captains instead of the ordinary list. */
export const isUnderCaptains = (
  view: CaptainsView,
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
): boolean => {
  const key = shellKey(thread);
  return view.captainByKey.has(key) || view.captainByCrewKey.has(key);
};

/** What a captain without an open ask is at: what its crew does now, else its last reply. */
export function captainStatusLine(entry: CaptainEntry): string {
  const running = entry.crew.find((member) => member.group === "running");
  if (running) return running.thread.title;
  const reply = entry.thread.source.latestVisibleMessage;
  return reply?.role === "assistant" ? firstSentenceLine(reply.text) : "";
}

/** The first line with words in it, without the Markdown that marks it up. */
export function firstSentenceLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const plain = line
      .replace(/^\s*(?:#{1,6}|[-*>]|\d+\.)\s+/, "")
      .replace(/\[([^\]]+)\]\([^)\s]*\)/g, "$1")
      .replace(/[*`]+/g, "")
      .trim();
    if (plain) return plain;
  }
  return "";
}

/**
 * New positions that put `movedKey` where `overKey` is. Only captains whose number changes are
 * returned, since each is a write on its own machine.
 */
export function reorderCaptains(
  captains: ReadonlyArray<CaptainEntry>,
  movedKey: string,
  overKey: string,
): ReadonlyArray<{ readonly entry: CaptainEntry; readonly position: number }> {
  const from = captains.findIndex((entry) => entry.key === movedKey);
  const to = captains.findIndex((entry) => entry.key === overKey);
  if (from < 0 || to < 0 || from === to) return [];
  const next = [...captains];
  next.splice(to, 0, ...next.splice(from, 1));
  return next.flatMap((entry, position) =>
    entry.captain.position === position ? [] : [{ entry, position }],
  );
}
