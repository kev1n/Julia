import type { ThreadTriage } from "@t3tools/contracts/threadTriage";
import { waitingAsks } from "@t3tools/client-runtime/state/thread-triage-order";

import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";

/** Makes a one-line row two lines high and keeps its content on the first. */
export const ASK_ROW_CLASS_NAME = "h-13.5 pb-4.5";

/**
 * Fork: what the agent needs from the user, under the title of a row in "Waiting on you": the
 * first ask, and how many more there are (FORK.md "Thread triage").
 */
export function AskLine({
  asks,
  afterProjectIcon,
}: {
  asks: ThreadTriage["needs"];
  /** The title sits past a project icon, as in the list by last message. */
  afterProjectIcon: boolean;
}) {
  if (!asks?.[0]) return null;
  return (
    <span
      data-testid="sidebar-ask"
      className={cn(
        "absolute inset-x-0 bottom-1.5 flex gap-1.5 pr-2.5 text-left text-xs text-sidebar-foreground/60",
        afterProjectIcon ? "pl-18.5" : "pl-12.5",
      )}
    >
      <span className="truncate" dir={textDirection(asks[0].text)}>
        {asks[0].text}
      </span>
      {asks.length > 1 ? <span className="shrink-0">+{asks.length - 1}</span> : null}
    </span>
  );
}

/** Fork: all a thread in "Waiting on you" asks, each sentence in full, for a row's hover card. */
export function AskList({ triage }: { triage: ThreadTriage | null | undefined }) {
  return waitingAsks(triage)?.map((ask, index) => (
    <p
      // oxlint-disable-next-line react/no-array-index-key -- asks never reorder, two may read alike
      key={index}
      className="mt-1 wrap-break-word text-foreground/75"
      dir={textDirection(ask.text)}
    >
      {ask.text}
    </p>
  ));
}
