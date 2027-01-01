/**
 * Fork: a chat whose asks stand in the thread's notes (FORK.md "Thread notes"). Turns that no person
 * started fold into one row, all but the newest, so the reply the user was reading stays where it was;
 * and a reply is shown without the asks it ends in. The web and the phone each say what their own rows
 * are.
 */
import { RunId } from "@t3tools/contracts/baseSchemas";
import { CLOSING_ASK_MAX_TEXT, splitClosingLines } from "@t3tools/shared/closingLine";

import type { resolveUserMessagePresentation } from "../userMessage.ts";
import { isByPerson } from "./captainRows.ts";

type TurnMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly runId: RunId | null;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
};

export type TurnRowRole<Message> =
  | { readonly is: "message"; readonly message: Message }
  | { readonly is: "fold"; readonly runId: RunId }
  /** `kept`: it failed, waits for the user, or was made for them, so its turn never folds. */
  | { readonly is: "other"; readonly kept: boolean };

export interface BackgroundFold {
  /** Opens and closes it, in the same set as the turns' own folds. */
  readonly runId: RunId;
  readonly count: number;
  readonly open: boolean;
}

const replies = new WeakMap<TurnMessage, TurnMessage>();

/** The reply without the asks it ends in, which stand in the notes. One object per message. */
export function withoutAsks<Message extends TurnMessage>(message: Message): Message {
  if (message.role !== "assistant") return message;
  const known = replies.get(message);
  if (known !== undefined) return known as Message;
  const { words, asks } = splitClosingLines(message.text);
  // An ask cut short in the notes is only whole here.
  const isWhole = asks.every((ask) => ask.length <= CLOSING_ASK_MAX_TEXT);
  const text = isWhole ? words.trimEnd() : message.text;
  const said = text === message.text.trimEnd() ? message : { ...message, text };
  replies.set(message, said);
  return said;
}

interface Turn<Row> {
  runId: RunId | null;
  readonly rows: Row[];
  byPerson: boolean;
  isKept: boolean;
  hasReply: boolean;
  speaks: boolean;
}

function turnsOf<Row, Message extends TurnMessage>(
  rows: ReadonlyArray<Row>,
  roleOf: (row: Row) => TurnRowRole<Message>,
): Turn<Row>[] {
  const personRuns = new Set<RunId>();
  for (const row of rows) {
    const role = roleOf(row);
    if (role.is === "message" && role.message.runId !== null && isPrompt(role.message))
      personRuns.add(role.message.runId);
  }
  const turns: Turn<Row>[] = [];
  const start = (runId: RunId | null) => {
    turns.push({
      runId,
      rows: [],
      byPerson: runId !== null && personRuns.has(runId),
      isKept: false,
      hasReply: false,
      speaks: false,
    });
  };
  for (const row of rows) {
    const role = roleOf(row);
    const turn = turns.at(-1);
    if (role.is === "message") {
      const { runId, role: author } = role.message;
      const isNew =
        author === "user" ? runId === null || runId !== turn?.runId : runId !== turn?.runId;
      // A fold can have a key of its own, and the reply under it then names the turn.
      if (isNew && turn && author === "assistant" && !turn.hasReply && !turn.byPerson) {
        turn.runId = runId;
        turn.byPerson = runId !== null && personRuns.has(runId);
      } else if (turn === undefined || (isNew && !(author === "assistant" && runId === null)))
        start(runId);
    } else if (
      turn === undefined ||
      (role.is === "fold" && turn.hasReply && role.runId !== turn.runId)
    )
      start(role.is === "fold" ? role.runId : null);
    const current = turns.at(-1)!;
    current.rows.push(row);
    if (role.is === "other") current.isKept ||= role.kept;
    if (role.is !== "message") continue;
    if (role.message.role === "user") current.byPerson ||= isPrompt(role.message);
    else {
      current.hasReply = true;
      const said = withoutAsks(role.message);
      current.speaks ||= said.text.trim() !== "" || Boolean(said.attachments?.length);
    }
  }
  return turns;
}

const isPrompt = (message: TurnMessage) => message.role === "user" && isByPerson(message);

export function backgroundTurnRows<
  Row extends { readonly id: string },
  Message extends TurnMessage,
>(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly runningRunId: RunId | null;
    readonly openRunIds: ReadonlySet<RunId>;
    /** While the user searches or follows a link into the chat, it is shown as it was written. */
    readonly showAll: boolean;
    readonly roleOf: (row: Row) => TurnRowRole<Message>;
    readonly foldRow: (fold: BackgroundFold, first: Row) => Row;
    readonly say: (row: Row, message: Message) => Row;
  },
): Row[] {
  const { roleOf } = chat;
  if (chat.showAll) return [...rows];
  const turns = turnsOf(rows, roleOf);
  const shown: Row[] = [];
  const show = (turn: Turn<Row>) => {
    for (const row of turn.rows) {
      const role = roleOf(row);
      const said = role.is === "message" ? withoutAsks(role.message) : null;
      // A person's question that got asks for an answer keeps them: its reply is never empty.
      const isSilent =
        said?.role === "assistant" && said.text.trim() === "" && !said.attachments?.length;
      if (
        said === null ||
        role.is !== "message" ||
        said === role.message ||
        (isSilent && turn.byPerson)
      )
        shown.push(row);
      else if (!isSilent) shown.push(chat.say(row, said));
    }
  };
  let waiting: Turn<Row>[] = [];
  const flush = () => {
    // The newest that says something stays, as what the thread last had to tell.
    const last = waiting.findLastIndex((turn) => turn.speaks);
    const newest = waiting[last];
    const folded = waiting.filter((turn) => turn !== newest);
    waiting = [];
    if (folded.length > 0) {
      const first = folded[0]!.rows[0]!;
      const runId = RunId.make(`background:${first.id}`);
      const open = chat.openRunIds.has(runId);
      shown.push(chat.foldRow({ runId, count: folded.length, open }, first));
      if (open) folded.forEach(show);
    }
    if (newest) show(newest);
  };
  turns.forEach((turn, index) => {
    const isBackground =
      index > 0 &&
      !turn.byPerson &&
      !turn.isKept &&
      (turn.runId === null || turn.runId !== chat.runningRunId);
    if (isBackground) return void waiting.push(turn);
    flush();
    show(turn);
  });
  flush();
  return shown;
}
