import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { useRef, useState } from "react";

import type { SendAnswer } from "./answerAsk";

interface Asking {
  readonly key: string;
  readonly words: string;
  readonly picked: AskOption | null;
  /** What the question rests on is shown too. */
  readonly told: boolean;
  readonly sending: boolean;
}

const fresh = (key: string): Asking => ({
  key,
  words: "",
  picked: null,
  told: false,
  sending: false,
});

/**
 * Fork: the message box under one question. A reply that is picked goes into it, and only `send`
 * sends. All of it belongs to the question of `key`: another one starts with an empty box.
 */
export function useAsk(props: {
  readonly key: string;
  readonly send: SendAnswer | null;
  readonly onAnswered: (answer: string) => void;
}) {
  const { key } = props;
  const [state, setState] = useState(() => fresh(key));
  if (state.key !== key) setState(fresh(key));
  const asking = state.key === key ? state : fresh(key);
  // Two taps can come before the button is drawn as sending.
  const inFlight = useRef<string | null>(null);
  const change = (next: Partial<Asking>) =>
    setState((current) => (current.key === key ? { ...current, ...next } : current));
  const answer = asking.words.trim();
  const send = async () => {
    if (!props.send || answer === "" || inFlight.current === key) return;
    inFlight.current = key;
    change({ sending: true });
    const sent = await props.send(asking.picked ? { option: asking.picked } : { words: answer });
    inFlight.current = null;
    // A failed answer stays in the box.
    if (sent) props.onAnswered(answer);
    else change({ sending: false });
  };
  return {
    ...asking,
    canSend: answer !== "" && !asking.sending,
    pick: (picked: AskOption) => change({ picked, words: picked.label }),
    write: (words: string) => change({ words, picked: null }),
    tell: () => change({ told: true }),
    send: () => void send(),
  };
}
