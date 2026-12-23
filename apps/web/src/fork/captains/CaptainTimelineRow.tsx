import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { answeredAsk, isCrewReport } from "@t3tools/client-runtime/state/crew-reports";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { Captain, RunId } from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import { use, useState, type ComponentProps, type ReactNode } from "react";

import { type TimelineRow, TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { InlineButton } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { observeResize } from "../../lib/observeResize";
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
  "grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2.5 pe-12 sm:pe-24 [&>div]:contents [&>div>*]:col-start-2";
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

/** A text longer than a glance is cut until it is asked for. */
const CUT_BUBBLE_CLASS =
  "[&>div>div:first-of-type]:max-h-60 [&>div>div:first-of-type]:overflow-hidden";
const FADED_BUBBLE_CLASS = "[&>div>div:first-of-type]:mask-b-from-70%";

/** The captain's face. Behind a reply that took work it opens that work, and closes it again. */
function ReplyPortrait({ captain, work }: { captain: Captain; work?: TurnWork | undefined }) {
  const gt = useGT();
  const { onToggleTurnFold } = use(TimelineRowCtx);
  const portrait = <CaptainPortrait face={captain.face} className="size-8 rounded-md" />;
  if (!work) return portrait;
  const label = work.shown ? gt`Hide the work` : gt`Show the work`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-expanded={work.shown}
            onClick={() => onToggleTurnFold(work.runId)}
            className="cursor-pointer rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {portrait}
          </button>
        }
      />
      <TooltipPopup side="left">{label}</TooltipPopup>
    </Tooltip>
  );
}

interface TurnWork {
  readonly runId: RunId;
  readonly shown: boolean;
}

function CaptainReply(props: {
  captain: Captain;
  hasActions: boolean;
  work?: TurnWork | undefined;
  children: ReactNode;
}) {
  const { captain, children } = props;
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  const measure = (element: HTMLDivElement | null) => {
    const bubble = element?.querySelector<HTMLElement>(":scope > div > div:first-of-type");
    return bubble
      ? observeResize(bubble, () => {
          if (!open) setCut(bubble.scrollHeight > bubble.clientHeight + 1);
        })
      : undefined;
  };
  return (
    <div
      ref={measure}
      className={cn(
        REPLY_CLASS,
        REPLY_BUBBLE_CLASS,
        !open && CUT_BUBBLE_CLASS,
        !open && cut && FADED_BUBBLE_CLASS,
        props.hasActions && HOVER_ACTIONS_CLASS,
      )}
    >
      <span
        aria-hidden
        className="col-start-2 row-start-1 mb-1 truncate ps-3.5 text-xs text-muted-foreground"
        dir={textDirection(captain.name)}
      >
        {captain.name}
      </span>
      <span className="col-start-1 row-start-2 flex self-end">
        <ReplyPortrait captain={captain} work={props.work} />
      </span>
      {children}
      {cut || open ? (
        <span className="col-start-2 mt-1 ps-3.5">
          <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="text-xs">{open ? <T>Show less</T> : <T>Show all</T>}</span>
          </InlineButton>
        </span>
      ) : null}
    </div>
  );
}

/** The captain is at it, as a chat shows that someone types. */
function Typing({ captain }: { captain: Captain }) {
  const gt = useGT();
  return (
    <div className="flex items-end gap-2.5" role="status" aria-label={gt`Working`}>
      <CaptainPortrait face={captain.face} className="size-8 rounded-md" />
      <span className="flex h-9 items-center gap-1 rounded-2xl bg-message px-3.5">
        {["", "[animation-delay:150ms]", "[animation-delay:300ms]"].map((delay) => (
          <span
            key={delay}
            className={cn(
              "size-1.5 rounded-full bg-muted-foreground/70 motion-safe:animate-bounce",
              delay,
            )}
          />
        ))}
      </span>
    </div>
  );
}

function daysAgo(day: Date): number {
  const midnight = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  return Math.round((midnight(new Date()) - midnight(day)) / 86_400_000);
}

function Day({ at }: { at: string }) {
  const locale = useLocale();
  const day = new Date(at);
  const ago = daysAgo(day);
  return (
    <p className="pb-3 text-center text-xs text-muted-foreground">
      {ago === 0 ? (
        <T>Today</T>
      ) : ago === 1 ? (
        <T>Yesterday</T>
      ) : (
        day.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" })
      )}
    </p>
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
        work={
          row.kind === "message" && row.captainWork && row.message.runId
            ? { runId: row.message.runId, shown: row.captainWork === "shown" }
            : undefined
        }
      >
        {children}
      </CaptainReply>
    );
  if (row.kind === "working") return <Typing captain={captain} />;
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
  return (
    <div {...props}>
      {captain !== null && row.kind === "message" && row.startsDay ? (
        <Day at={row.createdAt} />
      ) : null}
      {captain === null ? children : dressed(row, captain, children)}
    </div>
  );
}
