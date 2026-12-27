import type { Captain } from "@t3tools/contracts/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { Spinner } from "../../components/ui/spinner";
import { useRightPanelStore } from "../../rightPanelStore";
import { textDirection } from "../../textDirection";
import { TicketPlaceContext } from "../tickets/TicketText";
import { Said, Words } from "./AskChat";
import { CaptainPortrait } from "./CaptainPortrait";
import { useCaptainOfChat, useCaptainRecordOfChat } from "./captainsState";

/** Fork: a captain's portrait and name in place of the project and thread title in the header. */
export function CaptainTitle({ captain }: { captain: Captain }) {
  return (
    <span className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/6 py-1 pr-2.5 pl-1">
      <CaptainPortrait face={captain.face} className="size-6" />
      <h2 className="min-w-0 truncate text-sm font-medium" dir={textDirection(captain.name)}>
        {captain.name}
      </h2>
    </span>
  );
}

/** Fork: above a captain's message box, how much of its crew is at work. */
export function CaptainPill({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const runningCount = useCaptainOfChat(threadRef)?.runningCount ?? 0;
  if (threadRef === null || runningCount === 0) return null;
  return (
    <div className="pointer-events-none flex justify-center pb-2" data-testid="captain-pill">
      <button
        type="button"
        className="pointer-events-auto flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm shadow-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        onClick={() => useRightPanelStore.getState().open(threadRef, "crew")}
      >
        <Spinner size="sm" tone="muted" aria-hidden />
        <span className="tabular-nums">{gt`${{ count: runningCount }} running`}</span>
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>
  );
}

/** Fork: who a captain is, in a chat where nobody spoke yet. */
export function CaptainIntro({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const captain = useCaptainRecordOfChat(threadRef);
  if (captain === null) return null;
  return (
    <div className="chat-content-lane pb-2" data-testid="captain-intro">
      <Said by={captain}>
        <TicketPlaceContext
          value={{ environmentId: threadRef?.environmentId ?? null, panel: threadRef }}
        >
          <Words text={gt`I look after this: ${{ role: captain.role }}`} />
        </TicketPlaceContext>
      </Said>
    </div>
  );
}
