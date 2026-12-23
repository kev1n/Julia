/**
 * Fork: a captain's chat as texts (FORK.md "Captains"). Of a turn it keeps what the user wrote, what
 * the crew told, and the last thing the captain said; the work behind that opens from the portrait.
 * The web and the phone each say what their own rows are, and what is kept is decided here.
 */
import type { RunId } from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { withoutClosingLines } from "@t3tools/shared/closingLine";
import * as DateTime from "effect/DateTime";

interface CaptainMessage {
  readonly role: string;
  readonly text: string;
  readonly runId: RunId | null;
  readonly scheduledTaskId?: unknown;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}

export type CaptainRowRole<Message> =
  | { readonly is: "message"; readonly message: Message }
  /** The way into a turn's work; the rows of an open one follow it. */
  | { readonly is: "fold"; readonly open: boolean }
  /** `kept`: it is not work, but failed or waits for the user. */
  | { readonly is: "other"; readonly kept: boolean };

export interface CaptainText<Row, Message> {
  readonly message: Message;
  /** The first text of its day, which shows the day above it. */
  readonly startsDay: boolean;
  /** The fold with the work behind a reply, which its portrait opens instead. */
  readonly work: Row | null;
}

/** The work behind a captain's reply opens from its portrait, also where tool calls are hidden. */
export const captainChatToolCalls = (
  isCaptainChat: boolean,
  setting: ToolCallVisibility,
): ToolCallVisibility => (isCaptainChat ? "showAll" : setting);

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

export function captainRows<
  Row extends { readonly createdAt: string | null },
  Message extends CaptainMessage,
>(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly runningRunId: RunId | null;
    readonly roleOf: (row: Row) => CaptainRowRole<Message>;
    /** The row of a message as a text. */
    readonly say: (row: Row, text: CaptainText<Row, Message>) => Row;
    /** An open fold keeps its row, where that row is what loads work the server left out. */
    readonly openFoldLoads?: boolean;
  },
): Row[] {
  const replies = lastReplies(rows, chat.roleOf);
  const kept: Row[] = [];
  let fold: { readonly row: Row; readonly open: boolean } | null = null;
  let day = "";
  const say = (row: Row, message: Message, work: Row | null) => {
    // The user's own day, not the one the time is written in.
    const rowDay =
      row.createdAt === null
        ? day
        : DateTime.toDate(DateTime.makeUnsafe(row.createdAt)).toDateString();
    kept.push(chat.say(row, { message, startsDay: rowDay !== day, work }));
    day = rowDay;
  };
  for (const row of rows) {
    const role = chat.roleOf(row);
    if (role.is === "fold") {
      // It goes once a reply takes it over. Work that led to no reply keeps its own way in.
      fold = { row, open: role.open };
      kept.push(row);
      continue;
    }
    if (role.is === "other") {
      if (fold?.open || role.kept) kept.push(row);
      continue;
    }
    const { message } = role;
    if (message.role === "user") {
      fold = null;
      // Nobody wrote the text a schedule wakes the captain with.
      if (message.scheduledTaskId === undefined) say(row, message, null);
      continue;
    }
    if (!replies.has(row)) {
      if (fold?.open) kept.push(row);
      continue;
    }
    if (message.runId !== null && message.runId === chat.runningRunId) continue;
    // A fold can hold the work of two runs, and the reply of the first has then taken it.
    const foldAt = fold === null ? -1 : kept.indexOf(fold.row);
    if (foldAt >= 0 && !(fold?.open && chat.openFoldLoads)) kept.splice(foldAt, 1);
    const said = textOf(message);
    // A turn with nothing to tell says nothing.
    if (said !== message && said.text.trim() === "" && !message.attachments?.length) continue;
    say(row, said, fold?.row ?? null);
  }
  return kept;
}
