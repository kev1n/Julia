import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useRef, useState } from "react";

import type { AskReply } from "./AskCard";

type Drafts = Readonly<Record<string, string>>;

const withoutKey = (drafts: Drafts, key: string): Drafts =>
  Object.fromEntries(Object.entries(drafts).filter(([other]) => other !== key));

/** Fork: the words, the open field and what is on its way, for all asks of the page. */
export function useAnswers(needs: ReadonlyArray<Need>) {
  const [drafts, setDrafts] = useState<Drafts>({});
  const [reply, setReply] = useState<AskReply | null>(null);
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  // Two taps can come before the row is drawn as sending.
  const inFlight = useRef(new Set<string>());
  // An ask that left the list is over: the same sentence asked again later starts afresh.
  const waiting = new Set(needs.map((need) => need.key));
  if ([...sending].some((key) => !waiting.has(key)))
    setSending(new Set([...sending].filter((key) => waiting.has(key))));
  if (reply !== null && !waiting.has(reply.key)) setReply(null);

  const send = async (key: string, run: () => Promise<boolean>) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setSending((current) => new Set(current).add(key));
    setReply((current) => (current?.key === key ? null : current));
    const sent = await run();
    inFlight.current.delete(key);
    // A sent answer stays marked until its ask leaves the list; a failed one keeps its words.
    if (sent) setDrafts((current) => withoutKey(current, key));
    else setSending((current) => new Set([...current].filter((other) => other !== key)));
  };
  return {
    drafts,
    reply,
    sending,
    setReply,
    send: (key: string, run: () => Promise<boolean>) => void send(key, run),
    write: (key: string, words: string) => setDrafts((current) => ({ ...current, [key]: words })),
  };
}
