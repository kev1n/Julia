import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { answeredAsk, isCrewReport } from "@t3tools/client-runtime/state/crew-reports";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { Captain } from "@t3tools/contracts";
import { use, type ComponentProps, type ReactNode } from "react";

import { type TimelineRow, TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ACCENT_FILL, ACCENT_MESSAGE } from "./accent";
import { CaptainPortrait } from "./CaptainPortrait";
import { captainsAtom } from "./captainsState";
import { CrewEvents } from "./CrewEvents";

/** A message's actions show on hover, so their line is not also a gap between two bubbles. */
const HOVER_ACTIONS_CLASS = "not-pointer-coarse:-mb-3";

/** The user's own messages as solid bubbles; the row draws them as it did. Links keep to its text. */
const OWN_MESSAGE_CLASS = cn(
  ACCENT_MESSAGE,
  "[&_[data-user-message-bubble]_a]:text-message-foreground [&_[data-user-message-bubble]_a]:underline",
);

/**
 * A reply as a soft grey bubble: the name above, the portrait at the lower left of the words. The
 * row's own box is flattened, so that its words and the actions under them are cells of this grid.
 */
const REPLY_CLASS =
  "grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2.5 pe-6 [&>div]:contents [&>div>*]:col-start-2";
const REPLY_BUBBLE_CLASS =
  "[&>div>div:first-of-type]:row-start-2 [&>div>div:first-of-type]:w-fit [&>div>div:first-of-type]:min-w-0 [&>div>div:first-of-type]:max-w-full [&>div>div:first-of-type]:rounded-2xl [&>div>div:first-of-type]:bg-message [&>div>div:first-of-type]:px-3.5 [&>div>div:first-of-type]:py-2.5";

/** What the user answered from Needs you, with the question it answers. */
function AnsweredAsk({ question, answer }: { question: string; answer: string }) {
  return (
    <div className="flex justify-end">
      <div
        className={cn(
          "flex max-w-[80%] min-w-0 flex-col gap-1 rounded-2xl p-3 text-sm wrap-anywhere",
          ACCENT_FILL,
        )}
      >
        <span className="line-clamp-2 text-xs opacity-80" dir={textDirection(question)}>
          {question}
        </span>
        <span className="whitespace-pre-wrap" dir={textDirection(answer)}>
          {answer}
        </span>
      </div>
    </div>
  );
}

function CaptainReply(props: { captain: Captain; hasActions: boolean; children: ReactNode }) {
  const { captain, children } = props;
  return (
    <div className={cn(REPLY_CLASS, REPLY_BUBBLE_CLASS, props.hasActions && HOVER_ACTIONS_CLASS)}>
      <span
        aria-hidden
        className="col-start-2 row-start-1 mb-1 truncate ps-3.5 text-xs text-muted-foreground"
        dir={textDirection(captain.name)}
      >
        {captain.name}
      </span>
      <CaptainPortrait
        face={captain.face}
        className="col-start-1 row-start-2 size-8 self-end rounded-md"
      />
      {children}
    </div>
  );
}

/** Whose chat the timeline shows. Its record keeps its identity while the chat goes on. */
function useTimelineCaptain(): Captain | null {
  const { threadRef } = use(TimelineRowCtx);
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useAtomValue(captainsAtom, (view) =>
    key === null ? null : (view.captainByKey.get(key)?.captain ?? null),
  );
}

function dressed(row: TimelineRow, captain: Captain, children: ReactNode): ReactNode {
  if (row.kind === "message" && row.message.role === "user") {
    const { attribution } = resolveUserMessagePresentation(row.message);
    if (attribution === "agent" || isCrewReport(row.message))
      return <CrewEvents message={row.message}>{children}</CrewEvents>;
    const answered = answeredAsk(row.message);
    if (answered) return <AnsweredAsk {...answered} />;
    if (attribution !== null) return children;
    return (
      <div className={cn(OWN_MESSAGE_CLASS, !row.groupedWithNext && HOVER_ACTIONS_CLASS)}>
        {children}
      </div>
    );
  }
  if ((row.kind === "message" && row.message.role === "assistant") || row.kind === "sent-message")
    return (
      <CaptainReply
        captain={captain}
        hasActions={row.kind === "message" && row.showAssistantMeta === true}
      >
        {children}
      </CaptainReply>
    );
  // Its work lines up with its words, without the rules that part the work from plain text.
  return <div className="ps-10.5 [&>div]:border-0">{children}</div>;
}

/**
 * Fork: a timeline row's own `div`. In a captain's chat it dresses what is in it (FORK.md
 * "Captains"); in any other thread it adds nothing.
 */
export function CaptainTimelineRow({
  row,
  children,
  ...props
}: ComponentProps<"div"> & { readonly row: TimelineRow }) {
  const captain = useTimelineCaptain();
  return <div {...props}>{captain === null ? children : dressed(row, captain, children)}</div>;
}
