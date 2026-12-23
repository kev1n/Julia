import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useState } from "react";

import type { Speaker } from "./Texts";

export interface Answered {
  readonly key: string;
  readonly by: Speaker;
  readonly question: string;
  readonly answer: string;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Fork: one thing that waits on the user at a time, out of all of them. `captain` is the key of the
 * one whose chat the page was opened from: its questions come first.
 */
export function useNeedQueue(needs: ReadonlyArray<Need>, captain: string | undefined) {
  const [answered, setAnswered] = useState<ReadonlyArray<Answered>>([]);
  const [sent, setSent] = useState(NONE);
  const [putOff, setPutOff] = useState(NONE);
  const [currentKey, setCurrentKey] = useState<string | null>(null);

  // A list still holds what was just answered until it is read again. A question that left the list
  // and comes back is a new one.
  const listed = new Set(needs.map(({ key }) => key));
  const stillListed = (keys: ReadonlySet<string>) =>
    new Set([...keys].filter((key) => listed.has(key)));
  if (stillListed(sent).size < sent.size) setSent(stillListed(sent));
  if (stillListed(putOff).size < putOff.size) setPutOff(stillListed(putOff));

  const open = needs.filter(({ key }) => !sent.has(key));
  const inTurn = open.filter(({ key }) => !putOff.has(key));
  // The list changes while the user reads or writes; the question they are at stays.
  const current =
    open.find(({ key }) => key === currentKey) ??
    inTurn.find((need) => captain !== undefined && need.captain?.key === captain) ??
    inTurn[0] ??
    null;
  const nextKey = current?.key ?? null;
  if (nextKey !== currentKey) setCurrentKey(nextKey);

  // The list can move on before the answer's way back does.
  const leave = (need: Need) => setCurrentKey((key) => (key === need.key ? null : key));
  return {
    answered,
    open,
    current,
    pick: setCurrentKey,
    onAnswered: (need: Need, said: Omit<Answered, "key">) => {
      leave(need);
      // What holds a thread's run has one key for each thread; its next question follows at once.
      if (need.type === "outside" || need.ask.type === "sentence")
        setSent((before) => new Set(before).add(need.key));
      setAnswered((before) => [...before, { ...said, key: `${before.length}:${need.key}` }]);
    },
    onSkip: (need: Need) => {
      leave(need);
      setPutOff((before) => new Set(before).add(need.key));
    },
    goAgain: () => setPutOff(NONE),
  };
}
