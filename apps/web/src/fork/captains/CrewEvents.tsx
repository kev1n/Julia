import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { crewReportLines, type CrewReportLine } from "@t3tools/client-runtime/state/crew-reports";
import { use, type ReactNode } from "react";
import { MessagesSquareIcon } from "lucide-react";

import { TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { useQuietThreadShellSelector } from "../../state/entities";
import { textDirection } from "../../textDirection";
import type { ChatMessage } from "../../types";
import { RowWithTickets } from "../tickets/RowWithTickets";
import { TicketText } from "../tickets/TicketText";
import { CaptainPortrait } from "./CaptainPortrait";
import { useCaptainOfSender } from "./captainsState";

function CrewEventLine({ line }: { line: CrewReportLine }) {
  const { onOpenThread, threadRef } = use(TimelineRowCtx);
  const captain = useCaptainOfSender(line.thread);
  const liveTitle = useQuietThreadShellSelector(line.thread, (shell) => shell?.title ?? null);
  // Another captain speaks under its own name, a crew thread under its title.
  const title =
    captain?.key === scopedThreadKey(line.thread)
      ? captain.captain.name
      : (liveTitle ?? line.title);
  return (
    <RowWithTickets
      label={`${title} ${line.text}`}
      place={{ environmentId: line.thread.environmentId, panel: threadRef ?? null }}
      onClick={() => onOpenThread(line.thread.threadId, line.thread.environmentId)}
      className="flex h-7 items-center gap-2 rounded-md px-1 text-sm"
    >
      {captain ? (
        <CaptainPortrait face={captain.captain.face} className="size-5" />
      ) : (
        <MessagesSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="max-w-2/5 shrink-0 truncate" dir={textDirection(title)}>
        {title}
      </span>
      <span
        className="min-w-0 flex-1 overflow-hidden mask-r-from-85% whitespace-nowrap text-muted-foreground"
        dir={textDirection(line.text)}
      >
        <TicketText text={line.text} />
      </span>
      {line.more > 0 ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">+{line.more}</span>
      ) : null}
    </RowWithTickets>
  );
}

/**
 * What the crew told its captain, one line for each thread. A message without a thread behind it
 * keeps the row it has in any other chat, which `children` is.
 */
export function CrewEvents({ message, children }: { message: ChatMessage; children: ReactNode }) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const lines = crewReportLines(message, activeThreadEnvironmentId);
  if (lines.length === 0) return children;
  return (
    <div className="flex flex-col ps-9.5" data-testid="crew-events">
      {lines.map((line) => (
        <CrewEventLine key={scopedThreadKey(line.thread)} line={line} />
      ))}
    </div>
  );
}
