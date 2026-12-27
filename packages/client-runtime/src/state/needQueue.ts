/**
 * Fork: one question at a time out of what waits on the user, for the web and the phone (FORK.md
 * "Captains"). What the user began to answer and what they answered lasts as long as the app is
 * open: one draft for each question, whichever page shows it. A question with words in its draft
 * stays, also when it was answered or withdrawn elsewhere, until the user says what to do.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type AskBox, askBox, type AskDrafts, listedDrafts } from "./askDrafts.ts";
import { type Ask, type Speaker, speakerOf } from "./asks.ts";
import type { Need } from "./needsYou.ts";

/** What was asked and answered, to stay above the next question. */
export interface Answered {
  readonly key: string;
  /** The machine that asked, whose tickets the words name. */
  readonly environmentId: EnvironmentId;
  readonly by: Speaker;
  readonly question: string;
  readonly answer: string;
}

/** A question with words in its draft, as the user last read it. */
interface Begun extends Pick<Ask, "askKey" | "needKey" | "by" | "question" | "chat"> {}

interface NeedMemory {
  /** Everything that waits on the user, as the pages show it. */
  readonly asking: ReadonlyArray<Need>;
  readonly drafts: AskDrafts;
  readonly begun: ReadonlyArray<Begun>;
  /** Answered, and still listed until the list is read again. */
  readonly sent: ReadonlySet<string>;
  readonly answered: ReadonlyArray<Answered>;
}

interface OutsideReads extends ReadonlyArray<{ readonly environmentId: string }> {}

/**
 * What still asks. A machine that is away lists nothing from outside T3, which ends none of its
 * questions: one with words in its draft stays until that machine has read its sources again.
 */
function stillAsking(
  { asking, begun }: NeedMemory,
  now: ReadonlyArray<Need>,
  outside: OutsideReads,
): ReadonlyArray<Need> {
  const away = asking.filter(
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

const without = (begun: ReadonlyArray<Begun>, askKey: string) =>
  begun.filter((each) => each.askKey !== askKey);

export type NeedStore = ReturnType<typeof createNeedStore>;

/** `memory` starts with the questions only, and `registry.refresh(memory)` forgets the rest. */
export function createNeedStore(client: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly needsYou: Atom.Atom<ReadonlyArray<Need>>;
  readonly outsideAsks: Atom.Atom<OutsideReads>;
  readonly label: string;
}) {
  const memory = Atom.writable<NeedMemory, NeedMemory>(
    (get) => {
      get.subscribe(client.needsYou, (needs) => {
        const before = Option.getOrThrow(get.self<NeedMemory>());
        const asking = stillAsking(before, needs, get.once(client.outsideAsks));
        get.setSelf(settled({ ...before, asking }));
      });
      return {
        asking: get.once(client.needsYou),
        drafts: {},
        begun: [],
        sent: new Set(),
        answered: [],
      };
    },
    (get, next) => get.setSelf(next),
  ).pipe(Atom.keepAlive, Atom.withLabel(client.label));
  const change = (next: (memory: NeedMemory) => Partial<NeedMemory>) =>
    client.registry.update(memory, (before) => settled({ ...before, ...next(before) }));
  return {
    memory,
    drafts: {
      read: () => client.registry.get(memory).drafts,
      update: (next: (drafts: AskDrafts) => AskDrafts) =>
        change(({ drafts }) => ({ drafts: next(drafts) })),
      onWay: new Set<string>(),
    },
    /** Called as words go into a question's empty draft. */
    begin: (question: Begun) =>
      change(({ begun }) => ({ begun: [...without(begun, question.askKey), question] })),
    forget: (askKey: string) => change(({ begun }) => ({ begun: without(begun, askKey) })),
    drop: (askKey: string) =>
      change(({ begun, drafts }) => ({
        begun: without(begun, askKey),
        drafts: Object.fromEntries(Object.entries(drafts).filter(([key]) => key !== askKey)),
      })),
    /** The page that asked can be gone by the time an answer arrived. */
    answer: (
      need: Need,
      askKey: string,
      said: { readonly question: string; readonly answer: string },
    ) =>
      change(({ answered, begun, sent }) => ({
        begun: without(begun, askKey),
        // What holds a thread's run has one key for each thread; its next question follows at once.
        sent:
          need.type === "outside" || need.ask.type === "sentence"
            ? new Set(sent).add(need.key)
            : sent,
        answered: [
          ...answered,
          {
            ...said,
            key: `${answered.length}:${need.key}`,
            environmentId: need.type === "outside" ? need.environmentId : need.thread.environmentId,
            by: speakerOf(need),
          },
        ],
      })),
  };
}

/** Where the page is among the questions. */
export interface NeedPlace {
  readonly putOff: ReadonlySet<string>;
  readonly currentKey: string | null;
}

export const AT_START: NeedPlace = { putOff: new Set(), currentKey: null };

type NeedTurn = ReturnType<typeof needTurn>;

/** The question whose turn it is, and the place the page then is at. */
export function needTurn({ asking, begun, drafts, sent }: NeedMemory, before: NeedPlace) {
  // A question that left the list and comes back is a new one.
  const listed = new Set(asking.map(({ key }) => key));
  const putOff = [...before.putOff].every((key) => listed.has(key))
    ? before.putOff
    : new Set([...before.putOff].filter((key) => listed.has(key)));

  const open = asking.filter((need) => !sent.has(need.key));
  const inTurn = open.filter(({ key }) => !putOff.has(key));
  const isOpen = (key: string) => open.some((need) => need.key === key);
  // An answer on its way is no longer being written.
  const written = begun.filter((each) => drafts[each.askKey]?.state === "open");
  const isWritten = (key: string) => written.some(({ needKey }) => needKey === key);

  // The list changes while the user reads or writes; the question they are at stays. A page that
  // opens goes on with the answer they began.
  const pinned = before.currentKey;
  const currentKey =
    pinned !== null && (isOpen(pinned) || isWritten(pinned))
      ? pinned
      : (inTurn.find(({ key }) => isWritten(key))?.key ??
        written.find(({ needKey }) => !isOpen(needKey))?.needKey ??
        inTurn[0]?.key ??
        null);
  const place: NeedPlace =
    putOff === before.putOff && currentKey === pinned ? before : { putOff, currentKey };
  const need = open.find(({ key }) => key === currentKey) ?? null;
  return { place, open, inTurn, currentKey, need, written };
}

/** A question that asks no more, with the words the user has for it. */
const overAsk = ({ askKey, needKey, by, question, chat }: Begun): Ask => ({
  askKey,
  needKey,
  by,
  question,
  chat,
  more: "",
  moreLink: null,
  options: [],
  allowWords: true,
  onAnswer: null,
  approvals: [],
  thread: null,
  isOver: true,
});

/** `asked` is what the turn's need asks. */
export function needQueue(
  store: NeedStore,
  { drafts, answered }: NeedMemory,
  { open, inTurn, currentKey, need, written }: NeedTurn,
  asked: Ask | null,
  move: (change: (place: NeedPlace) => NeedPlace) => void,
) {
  const pick = (key: string | null) => move((place) => ({ ...place, currentKey: key }));
  // The user can be at another question by the time an answer arrived.
  const leave = (key: string) =>
    move((place) => (place.currentKey === key ? { ...place, currentKey: null } : place));
  // One thread can ask its next question under the same key.
  const over = written.find(
    ({ askKey, needKey }) =>
      needKey === currentKey &&
      (asked === null || (asked.isLoading !== true && asked.askKey !== askKey)),
  );
  const ask = over ? overAsk(over) : asked;

  const boxOf = (question: Ask): AskBox => {
    const { askKey, needKey, by, chat } = question;
    const box = askBox(
      { ...store.drafts, drafts },
      {
        askKey,
        needKey,
        question: question.question,
        send: question.onAnswer,
        onAnswered: (said) => {
          if (need === null) return;
          leave(need.key);
          store.answer(need, askKey, said);
        },
      },
    );
    if (question.isOver) return box;
    const begin = () =>
      store.begin({
        askKey,
        needKey,
        by,
        question: question.question,
        chat,
      });
    return {
      ...box,
      pick: (option) => {
        begin();
        box.pick(option);
      },
      write: (words) => {
        if (words === "") store.forget(askKey);
        else if (box.words === "") begin();
        box.write(words);
      },
    };
  };

  return {
    /** What waits here, put off or not. */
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
      move((place) => ({ ...place, putOff: new Set(place.putOff).add(currentKey) }));
    },
    /** Leaves a question that is over, and what was written for it. */
    drop: () => {
      if (over === undefined) return;
      store.drop(over.askKey);
      leave(over.needKey);
    },
    goAgain: () => move((place) => ({ ...place, putOff: new Set() })),
  };
}

export type NeedQueue = ReturnType<typeof needQueue>;
