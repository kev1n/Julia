import type { ThreadTriage } from "@t3tools/contracts";

import { textDirection } from "../../textDirection";

/** Makes a one-line row two lines high and keeps its content on the first. */
export const ASK_ROW_CLASS_NAME = "h-13.5 pb-4.5";

/**
 * Fork: what the agent needs from the user, under the title of a row in "Waiting on you": the
 * first ask, and how many more there are (FORK.md "Thread triage").
 */
export function AskLine({ asks }: { asks: ThreadTriage["needs"] }) {
  if (!asks?.[0]) return null;
  return (
    <span
      data-testid="sidebar-ask"
      className="absolute inset-x-0 bottom-1.5 flex gap-1.5 pr-2.5 pl-12.5 text-left text-xs text-sidebar-foreground/60"
    >
      <span className="truncate" dir={textDirection(asks[0].text)}>
        {asks[0].text}
      </span>
      {asks.length > 1 ? <span className="shrink-0">+{asks.length - 1}</span> : null}
    </span>
  );
}
