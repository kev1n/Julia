import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { Spinner } from "../../components/ui/spinner";
import { useRightPanelStore } from "../../rightPanelStore";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ACCENT_TEXT } from "./accent";
import { AskCount, CaptainPortrait } from "./CaptainPortrait";
import { needText, useCaptainOfChat, useNeedsOfCaptain } from "./captainsState";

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

const PILL_CLASS =
  "pointer-events-auto flex h-9 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm shadow-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset";

/**
 * Fork: above a captain's message box, how many asks wait and the first of them, else how much of
 * its crew is at work. Nothing in any other thread.
 */
export function CaptainPill({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const entry = useCaptainOfChat(threadRef);
  const needs = useNeedsOfCaptain(entry);
  if (!entry || !threadRef || (!needs[0] && entry.runningCount === 0)) return null;
  const text = needs[0] ? needText(needs[0], m) : null;
  return (
    <div className="pointer-events-none flex justify-center pb-2" data-testid="captain-pill">
      {text === null ? (
        <button
          type="button"
          className={PILL_CLASS}
          onClick={() => useRightPanelStore.getState().open(threadRef, "crew")}
        >
          <Spinner size="sm" tone="muted" aria-hidden />
          <span className="tabular-nums">{gt`${{ count: entry.runningCount }} running`}</span>
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ) : (
        <button
          type="button"
          className={PILL_CLASS}
          onClick={() => void navigate({ to: "/needs-you", search: { captain: entry.key } })}
        >
          <AskCount count={needs.length} className="shrink-0" />
          <span className={cn("min-w-0 truncate", ACCENT_TEXT)} dir={textDirection(text)}>
            {text}
          </span>
        </button>
      )}
    </div>
  );
}
