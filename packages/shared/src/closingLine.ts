/**
 * Fork: the line an agent ends its last reply with, saying what the user has to
 * do. See FORK.md "Thread triage".
 */
export interface ThreadNeed {
  /** One of the kinds the agent instructions name, as the agent wrote it. */
  readonly kind: string;
  readonly text: string;
}

const NOTHING = /^nothing needed from you\.?$/i;
const NEEDS = /^needs you \(([^()]{1,40})\):\s*(\S.*)$/i;
/** The thread lists get every open thread's asks, so a long one is cut. */
const MAX_TEXT = 300;

/** The line without the list mark, bold or code marks an agent may put around it. `__` stays: names hold it. */
const bare = (line: string) =>
  line
    .trim()
    .replace(/^(?:[-*>]|\d+[.)])\s+/, "")
    .replace(/\*\*|`/g, "")
    .trim();

/**
 * What the end of a reply asks of the user: its asks in order, an empty list
 * for "Nothing needed from you.", or null when it ends in neither.
 */
export function closingNeeds(reply: string): ReadonlyArray<ThreadNeed> | null {
  const lines = reply
    .split("\n")
    .map(bare)
    .filter((line) => line !== "");
  if (NOTHING.test(lines.at(-1) ?? "")) return [];
  const needs: Array<ThreadNeed> = [];
  for (const line of [...lines].reverse()) {
    const [, kind, text] = NEEDS.exec(line) ?? [];
    if (kind === undefined || text === undefined) break;
    needs.unshift({ kind: kind.trim().toLowerCase(), text: text.slice(0, MAX_TEXT) });
  }
  return needs.length === 0 ? null : needs;
}

/** The reply without the lines `closingNeeds` reads, for a reader who sees its asks elsewhere. */
export function withoutClosingLines(reply: string): string {
  const lines = reply.split("\n");
  while (lines.length > 0) {
    const last = bare(lines.at(-1)!);
    if (last !== "" && !NOTHING.test(last) && !NEEDS.test(last)) break;
    lines.pop();
  }
  return lines.join("\n");
}
