import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { useState } from "react";

import { needsYouAtom } from "./captainsState";
import { useAskDrafts } from "./useAskDrafts";
import { speakerOf, type Speaker } from "./useAsk";

/** What was asked and answered here, to stay in the chat above the next question. */
export interface Answered {
  readonly key: string;
  /** The captain in whose chat it belongs. */
  readonly captain: string | null;
  readonly by: Speaker;
  readonly question: string;
  readonly answer: string;
  /** The time of the captain's newest message as it was answered: what is newer came after it. */
  readonly after: string;
}

const NONE: ReadonlySet<string> = new Set();

function newestMessageAt(need: Need): string {
  const newest = need.captain?.thread.source.latestVisibleMessage;
  return newest ? DateTime.formatIso(newest.updatedAt) : "";
}

/**
 * Fork: one thing that waits on the user at a time: out of all of them, or out of those `isHere`
 * tells. `place` names the page or the chat, which each stay at their own question.
 */
export function useNeedQueue(place: string, isHere: (need: Need) => boolean = () => true) {
  const needs = useAtomValue(needsYouAtom);
  const drafts = useAskDrafts(needs);
  const [answered, setAnswered] = useState<ReadonlyArray<Answered>>([]);
  const [sent, setSent] = useState(NONE);
  const [putOff, setPutOff] = useState(NONE);
  const [currentKeys, setCurrentKeys] = useState<Readonly<Record<string, string | null>>>({});

  // A list still holds what was just answered until it is read again. A question that left the list
  // and comes back is a new one.
  const listed = new Set(needs.map(({ key }) => key));
  const stillListed = (keys: ReadonlySet<string>) =>
    new Set([...keys].filter((key) => listed.has(key)));
  if (stillListed(sent).size < sent.size) setSent(stillListed(sent));
  if (stillListed(putOff).size < putOff.size) setPutOff(stillListed(putOff));

  const open = needs.filter((need) => !sent.has(need.key) && isHere(need));
  // The list changes while the user reads or writes; the question they are at stays.
  const currentKey = currentKeys[place] ?? null;
  const current =
    open.find(({ key }) => key === currentKey) ?? open.find(({ key }) => !putOff.has(key)) ?? null;
  const pick = (key: string | null) => setCurrentKeys((keys) => ({ ...keys, [place]: key }));
  if ((current?.key ?? null) !== currentKey) pick(current?.key ?? null);

  // The user can be at another question by the time an answer arrived.
  const leave = (need: Need) =>
    setCurrentKeys((keys) => (keys[place] === need.key ? { ...keys, [place]: null } : keys));
  return {
    open,
    current,
    answered,
    drafts,
    pick,
    onAnswered: (need: Need, said: { readonly question: string; readonly answer: string }) => {
      leave(need);
      // What holds a thread's run has one key for each thread; its next question follows at once.
      if (need.type === "outside" || need.ask.type === "sentence")
        setSent((before) => new Set(before).add(need.key));
      setAnswered((before) => [
        ...before,
        {
          ...said,
          key: `${before.length}:${need.key}`,
          captain: need.captain?.key ?? null,
          by: speakerOf(need),
          after: newestMessageAt(need),
        },
      ]);
    },
    onSkip: (need: Need) => {
      leave(need);
      setPutOff((before) => new Set(before).add(need.key));
    },
    goAgain: () => setPutOff(NONE),
  };
}
