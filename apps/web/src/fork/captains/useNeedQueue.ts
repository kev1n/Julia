import { askBox, type AskBox } from "@t3tools/client-runtime/state/ask-drafts";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useState } from "react";

import {
  type Begun,
  dropDraft,
  forgetBegun,
  rememberAnswer,
  rememberBegun,
  useNeedMemory,
} from "./needMemory";
import { type Ask, useAsk } from "./useAsk";

const NONE: ReadonlySet<string> = new Set();

/** A question that asks no more, with the words the user has for it. */
const overAsk = ({ askKey, needKey, by, question, chat }: Begun): Ask => ({
  askKey,
  needKey,
  by,
  question,
  chat,
  more: "",
  options: [],
  allowWords: true,
  onAnswer: null,
  isOver: true,
});

/**
 * Fork: one thing that waits on the user at a time: out of all of them, or out of one captain's.
 * Each captain's chat stays at its own question, and so does the page of all.
 */
export function useNeedQueue({
  captain = null,
  skips = () => false,
}: {
  readonly captain?: string | null;
  readonly skips?: (need: Need) => boolean;
} = {}) {
  const { asking, begun, drafts, sent, answered } = useNeedMemory();
  const [putOff, setPutOff] = useState(NONE);
  const [currentKeys, setCurrentKeys] = useState<Readonly<Record<string, string | null>>>({});
  const place = captain ?? "";
  const isHere = (key: string | null) => captain === null || key === captain;

  // A question that left the list and comes back is a new one.
  const listed = new Set(asking.map(({ key }) => key));
  const stillPutOff = new Set([...putOff].filter((key) => listed.has(key)));
  if (stillPutOff.size < putOff.size) setPutOff(stillPutOff);

  const open = asking.filter(
    (need) => !sent.has(need.key) && isHere(need.captain?.key ?? null) && !skips(need),
  );
  const inTurn = open.filter(({ key }) => !putOff.has(key));
  const isOpen = (key: string) => open.some((need) => need.key === key);
  // An answer on its way is no longer being written.
  const written = begun.filter(
    (each) => isHere(each.captain) && drafts.drafts[each.askKey]?.state === "open",
  );
  const isWritten = (key: string) => written.some(({ needKey }) => needKey === key);

  // The list changes while the user reads or writes; the question they are at stays. A page that
  // opens goes on with the answer they began.
  const pinned = currentKeys[place] ?? null;
  const currentKey =
    pinned !== null && (isOpen(pinned) || isWritten(pinned))
      ? pinned
      : (inTurn.find(({ key }) => isWritten(key))?.key ??
        written.find(({ needKey }) => !isOpen(needKey))?.needKey ??
        inTurn[0]?.key ??
        null);
  const pick = (key: string | null) => setCurrentKeys((keys) => ({ ...keys, [place]: key }));
  if (currentKey !== pinned) pick(currentKey);
  // The user can be at another question by the time an answer arrived.
  const leave = (key: string) =>
    setCurrentKeys((keys) => (keys[place] === key ? { ...keys, [place]: null } : keys));

  const need = open.find(({ key }) => key === currentKey) ?? null;
  const asked = useAsk(need, captain);
  // One thread can ask its next question under the same key.
  const over = written.find(
    ({ askKey, needKey }) =>
      needKey === currentKey &&
      (asked === null || (asked.isLoading !== true && asked.askKey !== askKey)),
  );
  const ask = over ? overAsk(over) : asked;

  const boxOf = (question: Ask): AskBox => {
    const box = askBox(drafts, {
      ...question,
      send: question.onAnswer,
      onAnswered: (said) => {
        if (need === null) return;
        leave(need.key);
        rememberAnswer(need, question.askKey, said);
      },
    });
    if (question.isOver) return box;
    const begin = () => {
      const { askKey, needKey, by, chat } = question;
      const captainKey = need?.captain?.key ?? null;
      rememberBegun({
        askKey,
        needKey,
        by,
        question: question.question,
        chat,
        captain: captainKey,
      });
    };
    return {
      ...box,
      pick: (option) => {
        begin();
        box.pick(option);
      },
      write: (words) => {
        if (words === "") forgetBegun(question.askKey);
        else if (box.words === "") begin();
        box.write(words);
      },
    };
  };

  return {
    /** How many wait here, put off or not. */
    open,
    answered,
    pick,
    ask,
    box: ask === null ? null : boxOf(ask),
    /** Another question waits behind one that is over. */
    hasNext: inTurn.some(({ key }) => key !== currentKey) || (over !== undefined && need !== null),
    skip: () => {
      if (currentKey === null) return;
      leave(currentKey);
      setPutOff((before) => new Set(before).add(currentKey));
    },
    /** Leaves a question that is over, and what was written for it. */
    drop: () => {
      if (over === undefined) return;
      dropDraft(over.askKey);
      leave(over.needKey);
    },
    goAgain: () => setPutOff(NONE),
  };
}
