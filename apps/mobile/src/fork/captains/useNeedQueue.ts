import { useAtomValue } from "@effect/atom-react";
import { askOf, heldThread } from "@t3tools/client-runtime/state/asks";
import {
  AT_START,
  createNeedStore,
  needQueue,
  needTurn,
} from "@t3tools/client-runtime/state/need-queue";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useState } from "react";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";
import { askAnswers } from "./answerAsk";
import { needsYouAtom, needText, outsideAsksAtom } from "./captainsState";

export const needStore = createNeedStore({
  registry: appAtomRegistry,
  needsYou: needsYouAtom,
  outsideAsks: outsideAsksAtom,
  label: "mobile-need-memory",
});

const NOTHING_PENDING = Atom.make((): PendingThreadRequests | null => null);

/** Fork: the question whose turn it is, on the page of all or in one captain's chat. */
export function useNeedQueue(
  page: { readonly captain?: string; readonly skips?: (need: Need) => boolean } = {},
) {
  const m = useMessages();
  const memory = useAtomValue(needStore.memory);
  const [place, setPlace] = useState(AT_START);
  const turn = needTurn(memory, place, page);
  if (turn.place !== place) setPlace(turn.place);
  const { need } = turn;
  // What holds a thread's run has its words in the thread's detail, which is read while it shows.
  const held = heldThread(need);
  const pending = useAtomValue(
    held === null
      ? NOTHING_PENDING
      : environmentThreadDetails.pendingRequestsAtom(scopeThreadRef(held.environmentId, held.id)),
  );
  const asked = need === null ? null : askOf(need, pending, askAnswers, needText(need, m));
  return needQueue(needStore, memory, turn, asked, setPlace);
}
