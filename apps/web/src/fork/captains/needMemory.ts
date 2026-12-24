/**
 * Fork: what the user began to answer and what they answered, for as long as the app is open: one
 * draft for each question, whichever page shows it (FORK.md "Captains"). A question with words in
 * its draft stays, also when it was answered or withdrawn elsewhere, until the user says what to do.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  type AskDrafts,
  type AskDraftStore,
  listedDrafts,
} from "@t3tools/client-runtime/state/ask-drafts";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { needsYouAtom, outsideAsksAtom } from "./captainsState";
import { type Ask, type Speaker, speakerOf } from "./useAsk";

/** What was asked and answered, to stay in the chat above the next question. */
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

/** A question with words in its draft, as the user last read it. */
export interface Begun extends Pick<Ask, "askKey" | "needKey" | "by" | "question" | "chat"> {
  readonly captain: string | null;
}

interface NeedMemory {
  /** Everything that waits on the user, as the pages show it. */
  readonly asking: ReadonlyArray<Need>;
  readonly drafts: AskDrafts;
  readonly begun: ReadonlyArray<Begun>;
  /** Answered, and still listed until the list is read again. */
  readonly sent: ReadonlySet<string>;
  readonly answered: ReadonlyArray<Answered>;
}

/**
 * What still asks. A machine that is away lists nothing from outside T3, which ends none of its
 * questions: one with words in its draft stays until that machine has read its sources again.
 */
export function stillAsking(
  before: ReadonlyArray<Need>,
  now: ReadonlyArray<Need>,
  outside: ReadonlyArray<{ readonly environmentId: string }>,
  begun: ReadonlyArray<Pick<Begun, "needKey">>,
): ReadonlyArray<Need> {
  const away = before.filter(
    (need) =>
      need.type === "outside" &&
      begun.some(({ needKey }) => needKey === need.key) &&
      !outside.some(({ environmentId }) => environmentId === need.environmentId),
  );
  return away.length === 0 ? now : [...now, ...away];
}

/** A question that left the list is over, unless it has words; one that comes back is a new one. */
function settled(memory: NeedMemory): NeedMemory {
  const listed = new Set(memory.asking.map(({ key }) => key));
  const sent = new Set([...memory.sent].filter((key) => listed.has(key)));
  for (const { needKey } of memory.begun) listed.add(needKey);
  return { ...memory, sent, drafts: listedDrafts(memory.drafts, listed) };
}

/** Its first value has the questions only; `refresh` forgets the rest. */
export const needMemoryAtom = Atom.writable<NeedMemory, NeedMemory>(
  (get) => {
    get.subscribe(needsYouAtom, (needs) => {
      const memory = Option.getOrThrow(get.self<NeedMemory>());
      const outside = get.once(outsideAsksAtom);
      get.setSelf(
        settled({ ...memory, asking: stillAsking(memory.asking, needs, outside, memory.begun) }),
      );
    });
    return {
      asking: get.once(needsYouAtom),
      drafts: {},
      begun: [],
      sent: new Set(),
      answered: [],
    };
  },
  (get, memory) => get.setSelf(memory),
).pipe(Atom.keepAlive, Atom.withLabel("web-need-memory"));

const change = (next: (memory: NeedMemory) => Partial<NeedMemory>) =>
  appAtomRegistry.update(needMemoryAtom, (memory) => settled({ ...memory, ...next(memory) }));

const updateDrafts: AskDraftStore["update"] = (next) =>
  change(({ drafts }) => ({ drafts: next(drafts) }));
const onWay = new Set<string>();

export function useNeedMemory() {
  const { drafts, ...memory } = useAtomValue(needMemoryAtom);
  const store: AskDraftStore = { drafts, update: updateDrafts, onWay };
  return { ...memory, drafts: store };
}

const without = (begun: ReadonlyArray<Begun>, askKey: string) =>
  begun.filter((each) => each.askKey !== askKey);

/** Called as words go into a question's empty draft. */
export const rememberBegun = (question: Begun) =>
  change(({ begun }) => ({ begun: [...without(begun, question.askKey), question] }));

export const forgetBegun = (askKey: string) =>
  change(({ begun }) => ({ begun: without(begun, askKey) }));

export const dropDraft = (askKey: string) =>
  change(({ begun, drafts }) => ({
    begun: without(begun, askKey),
    drafts: Object.fromEntries(Object.entries(drafts).filter(([key]) => key !== askKey)),
  }));

function newestMessageAt(need: Need): string {
  const newest = need.captain?.thread.source.latestVisibleMessage;
  return newest ? DateTime.formatIso(newest.updatedAt) : "";
}

/** The page that asked can be gone by the time an answer arrived. */
export const rememberAnswer = (
  need: Need,
  askKey: string,
  said: { readonly question: string; readonly answer: string },
) =>
  change(({ begun, sent, answered }) => ({
    begun: without(begun, askKey),
    // What holds a thread's run has one key for each thread; its next question follows at once.
    sent:
      need.type === "outside" || need.ask.type === "sentence" ? new Set(sent).add(need.key) : sent,
    answered: [
      ...answered,
      {
        ...said,
        key: `${answered.length}:${need.key}`,
        captain: need.captain?.key ?? null,
        by: speakerOf(need),
        after: newestMessageAt(need),
      },
    ],
  }));
