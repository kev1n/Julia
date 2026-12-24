/**
 * Fork: a captain's chat as texts (FORK.md "Captains"). Of a turn it keeps what a person wrote and the
 * last thing the captain said; what led to that, messages of other agents and scripts too, opens from
 * the portrait. The web and the phone each say what their own rows are, and what is kept is decided
 * here.
 */
import type { RunId } from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { isAutomaticPrompt } from "@t3tools/shared/automaticPrompts";
import { withoutClosingLines } from "@t3tools/shared/closingLine";
import * as DateTime from "effect/DateTime";

import { resolveUserMessagePresentation } from "../userMessage.ts";
import { type Answered, placeAnswers } from "./needQueue.ts";

type CaptainMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly runId: RunId | null;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
};

export type CaptainRowRole<Message> =
  | { readonly is: "message"; readonly message: Message }
  /** The way into a turn's work; the rows of an open one follow it. */
  | {
      readonly is: "fold";
      readonly runId: RunId;
      readonly open: boolean;
      /** Work the server left out until the fold is opened. */
      readonly unloaded?: ReadonlyArray<string> | undefined;
    }
  /** `kept`: it is not work, but failed or waits for the user. */
  | { readonly is: "other"; readonly kept: boolean };

/** What led to a reply, which its portrait opens and closes. */
export interface CaptainWork {
  /** What to open, or to close: a turn has several parts where someone wrote during it. */
  readonly runIds: ReadonlyArray<RunId>;
  readonly open: boolean;
  readonly unloaded: ReadonlyArray<string>;
}

export interface CaptainText<Message> {
  readonly message: Message;
  /** The first text of its day, which shows the day above it. */
  readonly startsDay: boolean;
  readonly work: CaptainWork | null;
  /** What the user answered before this text came. */
  readonly answeredAbove: ReadonlyArray<Answered>;
  /** Replies that follow each other have the name above the first and the portrait at the last. */
  readonly named: boolean;
  readonly faced: boolean;
}

/** The work behind a captain's reply opens from its portrait, also where tool calls are hidden. */
export const captainChatToolCalls = (
  isCaptainChat: boolean,
  setting: ToolCallVisibility,
): ToolCallVisibility => (isCaptainChat ? "showAll" : setting);

/** Whether a person wrote it; an agent, a script, a schedule and T3 Code itself write as the user too. */
export function isByPerson(message: Parameters<typeof resolveUserMessagePresentation>[0]): boolean {
  const { attribution } = resolveUserMessagePresentation(message);
  return attribution === null ? !isAutomaticPrompt(message) : attribution === "guest";
}

/** One object per message, so that an unchanged row stays unchanged. */
const texts = new WeakMap<CaptainMessage, CaptainMessage>();

/** What the captain said, without the closing lines that Needs you and the count above the box say. */
function textOf<Message extends CaptainMessage>(message: Message): Message {
  const known = texts.get(message);
  if (known) return known as Message;
  const text = withoutClosingLines(message.text);
  const said = text === message.text ? message : { ...message, text };
  texts.set(message, said);
  return said;
}

const works = new WeakMap<CaptainMessage, CaptainWork>();
const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((each, index) => each === b[index]);

function sameWork(message: CaptainMessage, work: CaptainWork): CaptainWork {
  const known = works.get(message);
  if (
    known?.open === work.open &&
    sameList(known.runIds, work.runIds) &&
    sameList(known.unloaded, work.unloaded)
  )
    return known;
  works.set(message, work);
  return work;
}

/** A turn with nothing to tell says nothing. */
const saysNothing = (message: CaptainMessage, said: CaptainMessage) =>
  said !== message && said.text.trim() === "" && !message.attachments?.length;

/** The turn to open for a message that only its work shows, as search finds it; null for any other. */
export function leftOutRunId(message: CaptainMessage): RunId | null {
  const isLeftOut =
    message.role === "user" ? !isByPerson(message) : saysNothing(message, textOf(message));
  return isLeftOut ? message.runId : null;
}

/** The row of each turn's last reply. A turn without a run ends where the user speaks next. */
function lastReplies<Row>(
  rows: ReadonlyArray<Row>,
  roleOf: (row: Row) => CaptainRowRole<CaptainMessage>,
): ReadonlySet<Row> {
  const byTurn = new Map<string, Row>();
  let part = 0;
  for (const row of rows) {
    const role = roleOf(row);
    if (role.is !== "message") continue;
    if (role.message.role === "user") part += 1;
    else byTurn.set(role.message.runId ?? `part ${part}`, row);
  }
  return new Set(byTurn.values());
}

interface Entry<Row, Message> {
  readonly row: Row;
  readonly text: { readonly message: Message; readonly startsDay: boolean } | null;
  /** Shown because the work it belongs to is open. */
  isWork: boolean;
  work: CaptainWork | null;
}

type Fold = Extract<CaptainRowRole<never>, { readonly is: "fold" }>;

/** What came since a person or the captain last spoke. */
interface Turn<E> {
  readonly runId: RunId | null;
  readonly folds: Array<{ readonly entry: E; readonly fold: Fold }>;
  /** What no person wrote. */
  readonly prompts: E[];
  /** Set once a reply has it. */
  work: CaptainWork | null;
}

const turnOf = <E>(runId: RunId | null): Turn<E> => ({ runId, folds: [], prompts: [], work: null });

function workOf(
  { runId, folds, prompts }: Turn<unknown>,
  openRunIds: ReadonlySet<RunId>,
): CaptainWork | null {
  const openIds = new Set(folds.flatMap(({ fold }) => (fold.open ? [fold.runId] : [])));
  if (prompts.length > 0 && runId !== null && openRunIds.has(runId)) openIds.add(runId);
  const open = openIds.size > 0;
  const runIds = open ? [...openIds] : folds.map(({ fold }) => fold.runId);
  if (runIds.length === 0 && prompts.length > 0 && runId !== null) runIds.push(runId);
  if (runIds.length === 0) return null;
  return { runIds, open, unloaded: folds.flatMap(({ fold }) => fold.unloaded ?? []) };
}

export function captainRows<
  Row extends { readonly id: string; readonly createdAt: string | null },
  Message extends CaptainMessage,
>(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly runningRunId: RunId | null;
    /** The turns whose work the user opened. */
    readonly openRunIds: ReadonlySet<RunId>;
    /** What the user answered in this chat; the answers go to whoever asked, so no row has them. */
    readonly answered: ReadonlyArray<Answered>;
    readonly roleOf: (row: Row) => CaptainRowRole<Message>;
    /** The row of a message as a text. */
    readonly say: (row: Row, text: CaptainText<Message>) => Row;
    /** An open fold keeps its row, where that row is what loads work the server left out. */
    readonly openFoldLoads?: boolean;
  },
): Row[] {
  const replies = lastReplies(rows, chat.roleOf);
  const entries: Array<Entry<Row, Message>> = [];
  const gone = new Set<Entry<Row, Message>>();
  let turn = turnOf<Entry<Row, Message>>(null);
  let day = "";
  const keep = (row: Row, isWork: boolean) => {
    const entry: Entry<Row, Message> = { row, text: null, isWork, work: null };
    entries.push(entry);
    return entry;
  };
  const say = (row: Row, message: Message, work: CaptainWork | null) => {
    // The user's own day, not the one the time is written in.
    const rowDay =
      row.createdAt === null
        ? day
        : DateTime.toDate(DateTime.makeUnsafe(row.createdAt)).toDateString();
    entries.push({ row, text: { message, startsDay: rowDay !== day }, isWork: false, work });
    day = rowDay;
  };
  const hidePrompts = () => {
    if (workOf(turn, chat.openRunIds)?.open !== true)
      for (const prompt of turn.prompts) gone.add(prompt);
  };
  const start = (runId: RunId | null) => {
    hidePrompts();
    turn = turnOf(runId);
  };
  for (const row of rows) {
    const role = chat.roleOf(row);
    if (role.is === "fold") {
      if (turn.work !== null || turn.runId === null) start(role.runId);
      // It goes once a reply takes it over. Work that led to no reply keeps its own way in.
      turn.folds.push({ entry: keep(row, false), fold: role });
      continue;
    }
    const isOpen = turn.folds.at(-1)?.fold.open === true;
    if (role.is === "other") {
      if (isOpen || role.kept) keep(row, !role.kept);
      continue;
    }
    const { message } = role;
    if (message.role === "user") {
      if (isByPerson(message)) {
        start(message.runId);
        say(row, message, null);
        continue;
      }
      // One that came during a turn belongs to it; any other starts its own.
      if (turn.work !== null || message.runId === null || message.runId !== turn.runId)
        start(message.runId);
      turn.prompts.push(keep(row, true));
      continue;
    }
    if (!replies.has(row)) {
      if (isOpen) keep(row, true);
      continue;
    }
    if (message.runId !== null && message.runId === chat.runningRunId) continue;
    // A fold can hold the work of two runs, and the reply of the first has then taken it.
    if (turn.work === null) {
      const work = workOf(turn, chat.openRunIds);
      hidePrompts();
      for (const { entry, fold } of turn.folds) {
        entry.isWork = true;
        if (!(fold.open && chat.openFoldLoads)) gone.add(entry);
      }
      turn.work = work && sameWork(message, work);
    }
    const said = textOf(message);
    if (!saysNothing(message, said)) say(row, said, turn.work);
    else if (turn.work?.open || (message.runId !== null && chat.openRunIds.has(message.runId)))
      keep(row, true);
  }
  hidePrompts();
  return spoken(
    entries.filter((entry) => !gone.has(entry)),
    chat,
  );
}

/** Draws the texts, with the answers between them and one name and portrait for replies in a row. */
function spoken<
  Row extends { readonly id: string; readonly createdAt: string | null },
  Message extends CaptainMessage,
>(
  entries: ReadonlyArray<Entry<Row, Message>>,
  chat: {
    readonly answered: ReadonlyArray<Answered>;
    readonly say: (row: Row, text: CaptainText<Message>) => Row;
  },
): Row[] {
  const said = entries.flatMap(({ row, text }) =>
    text ? [{ id: row.id, createdAt: row.createdAt, message: text.message }] : [],
  );
  const { above } = placeAnswers(said, chat.answered, ({ message }) => message);
  type Group = { first: Entry<Row, Message>; last: Entry<Row, Message>; open: boolean };
  const groups = new Map<Entry<Row, Message>, Group>();
  let group: Group | null = null;
  for (const entry of entries) {
    if (entry.isWork) continue;
    if (entry.text?.message.role !== "assistant") {
      group = null;
      continue;
    }
    if (group === null || entry.text.startsDay || above.has(entry.row.id))
      group = { first: entry, last: entry, open: false };
    group.last = entry;
    group.open ||= entry.work?.open === true;
    groups.set(entry, group);
  }
  return entries.map((entry) => {
    const { row, text, work } = entry;
    if (text === null) return row;
    const replies = groups.get(entry);
    return chat.say(row, {
      ...text,
      work,
      answeredAbove: above.get(row.id) ?? [],
      named: replies === undefined || replies.first === entry,
      // The one portrait opens its own reply's work, and then each of the others has its own.
      faced: replies === undefined || replies.last === entry || replies.open,
    });
  });
}
