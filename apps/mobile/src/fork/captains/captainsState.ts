/**
 * Fork: the captains, their crews and everything that waits on the user, each derived once per
 * thread list snapshot. The rules are shared with the web (packages/client-runtime/src/state/
 * captains.ts, needsYou.ts; FORK.md "Captains"); this file only connects them to the phone's atoms.
 */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type CaptainEntry,
  type CaptainsView,
  deriveCaptains,
  EMPTY_CAPTAINS_VIEW,
  isUnderCaptains,
  type ThreadAsk,
} from "@t3tools/client-runtime/state/captains";
import { createForkAskAtoms } from "@t3tools/client-runtime/state/fork-asks";
import { needsYou, type Need, type OutsideAsks } from "@t3tools/client-runtime/state/needs-you";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react-native";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomValueWhileVisible } from "../../features/home/home-route-visibility";
import type { MessageResolver } from "../../i18n/messages";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";

export const captainsAtom = Atom.make((get) =>
  deriveCaptains(
    get(environmentThreadShells.quietThreadShellsAtom),
    Option.getOrElse(get.self<CaptainsView>(), () => EMPTY_CAPTAINS_VIEW),
  ),
).pipe(Atom.withLabel("mobile-captains"));

export const forkAsks = createForkAskAtoms(connectionAtomRuntime);

/** What each connected machine last read from its sources of asks; a failed read keeps the last. */
export const outsideAsksAtom = Atom.make((get): ReadonlyArray<OutsideAsks> =>
  get(connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const read = Option.getOrNull(
      AsyncResult.value(get(forkAsks.outsideAsks({ environmentId, input: {} }))),
    );
    return read === null || read.sources.length === 0
      ? []
      : [{ environmentId, sources: read.sources }];
  }),
).pipe(Atom.withLabel("mobile-outside-asks"));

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
}).pipe(Atom.withLabel("mobile-needs-you"));

export const NO_NEEDS: ReadonlyArray<Need> = Object.freeze([]);

/** By the captain's key. Built once from the list, so a portrait's count is a lookup. */
export const needsByCaptainAtom = Atom.make((get): ReadonlyMap<string, ReadonlyArray<Need>> => {
  const byCaptain = new Map<string, Need[]>();
  for (const need of get(needsYouAtom)) {
    if (need.captain === null) continue;
    const needs = byCaptain.get(need.captain.key);
    if (needs) needs.push(need);
    else byCaptain.set(need.captain.key, [need]);
  }
  return byCaptain;
}).pipe(Atom.withLabel("mobile-needs-by-captain"));

/** What a need asks, in one text; a question that holds a run has its words in the thread. */
export const needText = (need: Need, m: MessageResolver): string =>
  need.type === "outside" ? need.ask.question : askText(need.ask, m);

export const askText = (ask: ThreadAsk, m: MessageResolver): string =>
  ask.type === "sentence"
    ? ask.text
    : ask.type === "question"
      ? m(msg("Has a question for you"))
      : m(msg("Waits for your approval"));

const keyOf = (ref: ScopedThreadRef | null) => (ref === null ? null : scopedThreadKey(ref));

/** The captain whose own chat `ref` is, or null for any other thread. */
export function useCaptainOfChat(ref: ScopedThreadRef | null): CaptainEntry | null {
  const key = keyOf(ref);
  return useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key) ?? null),
  );
}

/** The same captain's record, which holds while its crew and its chat go on. */
export function useCaptainRecordOfChat(ref: ScopedThreadRef | null) {
  const key = keyOf(ref);
  return useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key)?.captain ?? null),
  );
}

/** Whose portrait stands for a thread: a captain's own, or its captain's. */
export function useCaptainOfSender(ref: ScopedThreadRef): CaptainEntry | null {
  const key = scopedThreadKey(ref);
  return useAtomValue(
    captainsAtom,
    (view) => view.captainByKey.get(key) ?? view.captainByCrewKey.get(key) ?? null,
  );
}

/**
 * The threads the list shows itself: captains and their crews have a section of their own, and a
 * search finds them like any other thread. The same array while there is no captain.
 */
export function useThreadsOutsideCaptains(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: { readonly searching: boolean; readonly visible: boolean },
): { readonly ordinary: ReadonlyArray<EnvironmentThreadShell>; readonly hasCaptains: boolean } {
  const view = useAtomValueWhileVisible(captainsAtom, options.visible);
  const hasCaptains = view.captains.length > 0 && !options.searching;
  const ordinary = useMemo(
    () => (hasCaptains ? threads.filter((thread) => !isUnderCaptains(view, thread)) : threads),
    [threads, view, hasCaptains],
  );
  return { ordinary, hasCaptains };
}
