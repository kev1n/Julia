/**
 * Fork: prompts that T3 Code sends under the user's name, so that every provider takes them as theirs.
 * The server writes them (apps/server/src/fork/) and a captain's chat leaves them out.
 */
export const LIMIT_FAILOVER_PROMPT =
  "Your previous turn stopped on a usage limit, so this conversation moved to another account. Continue where you left off.";

const AUTOMATIC_MESSAGE_ID = /^fork:(?:triage-nudge|thread-length):/;

export const isAutomaticPrompt = (message: {
  readonly id?: string | undefined;
  readonly text: string;
}): boolean =>
  AUTOMATIC_MESSAGE_ID.test(message.id ?? "") || message.text === LIMIT_FAILOVER_PROMPT;
