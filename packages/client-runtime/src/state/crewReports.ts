/**
 * Fork: reads what a captain's crew told it out of one message of its chat, a line for each thread.
 * The server gathers runs that end together into one message (apps/server/src/fork/captains/
 * crewInbox.ts writes the text this reads).
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2CreationSource,
  OrchestrationV2LinkedSender,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadLinkLabelText, threadLinkRefs } from "@t3tools/shared/threadLinks";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { firstSentenceLine } from "./captains.ts";

const REPORT_PREFIX = "[Crew report: ";
const REPORT_HEAD = /^## (?=[[<])(.+): run [a-z_]+, job [a-z]+$/m;
const ASK_LINE = /^- \([^)\n]*\) (.+)$/;

export interface CrewReportLine {
  readonly thread: ScopedThreadRef;
  /** Its title when it reported; empty when the message does not say. */
  readonly title: string;
  /** What it needs, else how its reply starts. */
  readonly text: string;
  /** How much more it said: its other asks, and its earlier reports in the same message. */
  readonly more: number;
}

interface CrewMessage {
  readonly text: string;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
}

function sectionLine(
  link: string,
  body: string,
  environmentId: EnvironmentId,
): CrewReportLine | null {
  const thread = threadLinkRefs(link, environmentId)[0];
  if (!thread) return null;
  const label = /^\[(.*)\]\(/.exec(link)?.[1];
  const [before, ...reply] = body.split(/^Last reply:$/m);
  const asks = (before ?? "").split(/\r?\n/).flatMap((line) => ASK_LINE.exec(line)?.[1] ?? []);
  return {
    thread,
    title: label === undefined ? "" : threadLinkLabelText(label),
    text: asks[0] ?? firstSentenceLine(reply.length > 0 ? reply.join("Last reply:") : body),
    more: Math.max(0, asks.length - 1),
  };
}

export const isCrewReport = (message: CrewMessage): boolean =>
  message.creationSource === "server" && message.text.startsWith(REPORT_PREFIX);

/** A line for each thread that speaks in the message; none when no thread does. */
export function crewReportLines(
  message: CrewMessage,
  environmentId: EnvironmentId,
): ReadonlyArray<CrewReportLine> {
  if (!isCrewReport(message)) {
    const thread =
      message.linkedSender ??
      (message.senderThreadId === undefined
        ? null
        : scopeThreadRef(environmentId, message.senderThreadId));
    return thread === null
      ? []
      : [
          {
            thread: scopeThreadRef(thread.environmentId, thread.threadId),
            title: message.linkedSender?.title.trim() ?? "",
            text: firstSentenceLine(message.text),
            more: 0,
          },
        ];
  }
  // [before the first head, link, body, link, body, …]
  const parts = message.text.split(new RegExp(REPORT_HEAD, "gm"));
  const lines = new Map<string, CrewReportLine>();
  for (let index = 1; index < parts.length; index += 2) {
    const line = sectionLine(parts[index]!, parts[index + 1] ?? "", environmentId);
    if (line === null) continue;
    const key = scopedThreadKey(line.thread);
    const earlier = lines.get(key);
    lines.set(key, earlier ? { ...line, more: line.more + earlier.more + 1 } : line);
  }
  return [...lines.values()];
}

const ANSWERED_ASK =
  /^You asked \([^)\n]*\): (.+)\n\nThe user's answer: ([\s\S]+?)(?:\n\nStill waiting for an answer, so repeat them when you end your turn:\n[\s\S]*)?$/;

/** The question and the answer of a message that Needs you sent (fork/captains/threadAsk.ts). */
export function answeredAsk(
  message: CrewMessage,
): { readonly question: string; readonly answer: string } | null {
  const match = message.creationSource === "server" ? ANSWERED_ASK.exec(message.text) : null;
  return match ? { question: match[1]!, answer: match[2]! } : null;
}
