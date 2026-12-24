/**
 * Fork: the unfinished answers, by question (FORK.md "Captains"). needQueue.ts keeps them, since a
 * message box shows one question at a time.
 */
import type { AskOption } from "./askOptions.ts";

interface AskDraft {
  /** The list entry the question belongs to; a thread's next question has the same one. */
  readonly needKey: string;
  readonly words: string;
  readonly picked: AskOption | null;
  /** An answered question can stand in the list until that is read again. */
  readonly state: "open" | "sending" | "answered";
}

export type AskDrafts = Readonly<Record<string, AskDraft>>;

export interface AskDraftStore {
  readonly drafts: AskDrafts;
  /** The drafts as they are now, which can be ahead of what the page shows. */
  readonly read: () => AskDrafts;
  readonly update: (change: (drafts: AskDrafts) => AskDrafts) => void;
  /** Questions whose answer is on its way. Two taps can come before a draft says so. */
  readonly onWay: Set<string>;
}

export type AskBox = ReturnType<typeof askBox>;

const fresh = (needKey: string): AskDraft => ({ needKey, words: "", picked: null, state: "open" });

/**
 * The drafts of what is still listed, the same object when that is all. A question that left the
 * list is over; an answer on its way still keeps it from being sent twice if it comes back.
 */
export function listedDrafts(drafts: AskDrafts, listed: ReadonlySet<string>): AskDrafts {
  const entries = Object.entries(drafts);
  const over = ([, draft]: (typeof entries)[number]) =>
    !listed.has(draft.needKey) && (draft.state !== "sending" || draft.words !== "");
  if (!entries.some(over)) return drafts;
  return Object.fromEntries(
    entries.flatMap(([key, draft]) =>
      !over([key, draft])
        ? [[key, draft]]
        : draft.state === "sending"
          ? [[key, { ...fresh(draft.needKey), state: draft.state }]]
          : [],
    ),
  );
}

/** The message box under the question `askKey`. Only `send` sends, and once. */
export function askBox(
  { drafts, read, update, onWay }: AskDraftStore,
  ask: {
    readonly askKey: string;
    readonly needKey: string;
    /** As the user reads it, which is what the history repeats. */
    readonly question: string;
    readonly send:
      | ((answer: { readonly option: AskOption } | { readonly words: string }) => Promise<boolean>)
      | null;
    readonly onAnswered: (said: { readonly question: string; readonly answer: string }) => void;
  },
) {
  const { askKey, needKey, question } = ask;
  const draft = drafts[askKey] ?? fresh(needKey);
  const change = (next: Partial<AskDraft>) =>
    update((current) => ({
      ...current,
      [askKey]: { ...(current[askKey] ?? fresh(needKey)), ...next },
    }));
  const isReady = ({ state, words }: AskDraft) => state === "open" && words.trim() !== "";
  /** Sends what the box holds now, once; it stays there when it did not arrive. */
  const hand = async (to: (draft: AskDraft, answer: string) => Promise<boolean>) => {
    const now = read()[askKey] ?? fresh(needKey);
    if (!isReady(now) || onWay.has(askKey)) return null;
    onWay.add(askKey);
    change({ state: "sending" });
    const answer = now.words.trim();
    const arrived = await to(now, answer);
    onWay.delete(askKey);
    if (!arrived) change({ state: "open" });
    return arrived ? answer : null;
  };
  const send = async () => {
    const deliver = ask.send;
    if (!deliver) return;
    const answer = await hand(({ picked }, words) =>
      deliver(picked ? { option: picked } : { words }),
    );
    if (answer === null) return;
    change({ words: "", picked: null, state: "answered" });
    ask.onAnswered({ question, answer });
  };
  return {
    words: draft.words,
    picked: draft.picked,
    sending: draft.state !== "open",
    canSend: ask.send !== null && isReady(draft),
    pick: (picked: AskOption) => change({ picked, words: picked.label }),
    write: (words: string) => change({ words, picked: null }),
    send: () => void send(),
    /** Hands the words of a question that is over to `to`. */
    pass: async (to: (words: string) => Promise<boolean>) =>
      (await hand((_draft, words) => to(words))) !== null,
  };
}
