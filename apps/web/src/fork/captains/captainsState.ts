/**
 * Fork: the captains, their crews and everything that waits on the user, each derived once per
 * thread list snapshot (packages/client-runtime/src/state/captains.ts, FORK.md "Captains").
 */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  deriveCaptains,
  EMPTY_CAPTAINS_VIEW,
  type CaptainEntry,
  type CaptainsView,
  type ThreadAsk,
} from "@t3tools/client-runtime/state/captains";
import { createForkAskAtoms } from "@t3tools/client-runtime/state/fork-asks";
import { needsYou, type Need, type OutsideAsks } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useGT } from "gt-react";

import { connectionAtomRuntime } from "../../connection/runtime";
import type { MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSummaries } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";

export const captainsAtom = Atom.make((get) =>
  deriveCaptains(
    get(environmentThreadShells.quietThreadShellsAtom),
    Option.getOrElse(get.self<CaptainsView>(), () => EMPTY_CAPTAINS_VIEW),
  ),
).pipe(Atom.withLabel("web-captains"));

export const forkAsks = createForkAskAtoms(connectionAtomRuntime);

/** What each connected machine last read from its sources of asks; a failed read keeps the last. */
export const outsideAsksAtom = Atom.make((get): ReadonlyArray<OutsideAsks> =>
  get(environmentSummaries.connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const read = Option.getOrNull(
      AsyncResult.value(get(forkAsks.outsideAsks({ environmentId, input: {} }))),
    );
    return read === null || read.sources.length === 0
      ? []
      : [{ environmentId, sources: read.sources }];
  }),
).pipe(Atom.withLabel("web-outside-asks"));

const sameNeed = (left: Need, right: Need | undefined) =>
  left.key === right?.key &&
  left.captain === right.captain &&
  left.ask === right.ask &&
  (left.type === "outside" || (right.type === "thread" && left.thread === right.thread));

export const needsYouAtom = Atom.make((get) => {
  const next = needsYou(
    get(captainsAtom),
    filterVisibleThreadListThreads(get(environmentThreadShells.quietThreadShellsAtom), {
      delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    }),
    get(outsideAsksAtom),
    new Date().toISOString(),
  );
  const previous = Option.getOrNull(get.self<ReadonlyArray<Need>>());
  return previous?.length === next.length &&
    next.every((need, index) => sameNeed(need, previous[index]))
    ? previous
    : next;
}).pipe(Atom.withLabel("web-needs-you"));

const NO_NEEDS: ReadonlyArray<Need> = Object.freeze([]);

/** By the captain's key. Built once from the list, so a portrait's count is a lookup. */
export const needsByCaptainAtom = Atom.make((get) => {
  const byCaptain = new Map<string, Need[]>();
  for (const need of get(needsYouAtom)) {
    if (need.captain === null) continue;
    const needs = byCaptain.get(need.captain.key);
    if (needs) needs.push(need);
    else byCaptain.set(need.captain.key, [need]);
  }
  return byCaptain;
}).pipe(Atom.withLabel("web-needs-by-captain"));

export const useNeedsOfCaptain = (entry: CaptainEntry | null): ReadonlyArray<Need> =>
  useAtomValue(
    needsByCaptainAtom,
    (needs) => (entry === null ? undefined : needs.get(entry.key)) ?? NO_NEEDS,
  );

/** What a need asks, in one text; a question that holds a run has its words in the thread. */
export const needText = (need: Need, m: MessageResolver): string =>
  need.type === "outside" ? need.ask.question : askText(need.ask, m);

export const askText = (ask: ThreadAsk, m: MessageResolver): string =>
  ask.type === "sentence"
    ? ask.text
    : ask.type === "question"
      ? m(msg("Has a question for you"))
      : m(msg("Waits for your approval"));

export const useCaptains = (): CaptainsView => useAtomValue(captainsAtom);

/** The captain whose own chat `ref` is, or null for any other thread. */
export function useCaptainOfChat(ref: ScopedThreadRef | null): CaptainEntry | null {
  const key = ref === null ? null : scopedThreadKey(ref);
  return useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key) ?? null),
  );
}

/** Whether `ref` is a captain's own chat; holds while its crew changes. */
export function useIsCaptainChat(ref: ScopedThreadRef | null): boolean {
  const key = ref === null ? null : scopedThreadKey(ref);
  return useAtomValue(captainsAtom, (view) => key !== null && view.captainByKey.has(key));
}

/** "Message Ops" for a captain's message box; null leaves the usual words. */
export function useCaptainPlaceholder(ref: ScopedThreadRef | null): string | null {
  const gt = useGT();
  const key = ref === null ? null : scopedThreadKey(ref);
  const name = useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key)?.captain.name ?? null),
  );
  return name === null ? null : gt`Message ${{ name }}`;
}

/** Whose portrait stands for a thread: a captain's own, or its captain's. */
export function useCaptainOfSender(ref: ScopedThreadRef | null): CaptainEntry | null {
  const key = ref === null ? null : scopedThreadKey(ref);
  return useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key) ?? view.captainByCrewKey.get(key) ?? null),
  );
}

export const readCaptains = (): CaptainsView => appAtomRegistry.get(captainsAtom);

/** Splits the sidebar's threads into those it lists itself and those the captains stand for. */
export function useThreadsOutsideCaptains(threads: ReadonlyArray<EnvironmentThreadShell>): {
  readonly ordinary: ReadonlyArray<EnvironmentThreadShell>;
  readonly captained: ReadonlyArray<EnvironmentThreadShell>;
} {
  const { captainByKey, captainByCrewKey } = useAtomValue(captainsAtom);
  if (captainByKey.size === 0) return { ordinary: threads, captained: NO_THREADS };
  const ordinary: EnvironmentThreadShell[] = [];
  const captained: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
    (captainByKey.has(key) || captainByCrewKey.has(key) ? captained : ordinary).push(thread);
  }
  return { ordinary, captained };
}

const NO_THREADS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);
