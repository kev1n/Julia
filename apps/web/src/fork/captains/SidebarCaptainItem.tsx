import { captainStatusLine, type CaptainEntry } from "@t3tools/client-runtime/state/captains";
import type { ContextMenuSource } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { Spinner } from "../../components/ui/spinner";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ACCENT_TEXT } from "./accent";
import { AskCount, CaptainPortrait } from "./CaptainPortrait";
import { needText, useNeedsOfCaptain } from "./captainsState";

/** Native drag data, as project headers use, so it never mixes with thread or file drags. */
const CAPTAIN_DRAG_TYPE = "application/x-t3-sidebar-captain";

export interface CaptainItemProps {
  readonly entry: CaptainEntry;
  /** Its chat, or one of its crew's, is the open thread. */
  readonly selected: boolean;
  readonly onOpen: () => void;
  readonly onMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
  readonly onDropCaptain: (movedKey: string) => void;
}

function CaptainButton({
  entry,
  selected,
  onOpen,
  onMenu,
  onDropCaptain,
  className,
  children,
}: CaptainItemProps & { readonly className: string; readonly children: ReactNode }) {
  const [dropping, setDropping] = useState(false);
  return (
    <button
      type="button"
      draggable
      data-sidebar-row={`captain:${entry.key}`}
      aria-current={selected ? "page" : undefined}
      onClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
      onDragStart={(event) => {
        event.dataTransfer.setData(CAPTAIN_DRAG_TYPE, entry.key);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(CAPTAIN_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        setDropping(false);
        const moved = event.dataTransfer.getData(CAPTAIN_DRAG_TYPE);
        if (!moved) return;
        event.preventDefault();
        onDropCaptain(moved);
      }}
      className={cn(
        "w-full min-w-0 cursor-pointer rounded-lg text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
        selected ? "bg-sidebar-foreground/10" : "hover:bg-sidebar-row-hover",
        dropping && "ring-2 ring-primary ring-inset",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** One of the first three: a large portrait with the name under it. */
export function CaptainTile(props: CaptainItemProps) {
  const { entry } = props;
  const gt = useGT();
  const asks = useNeedsOfCaptain(entry).length;
  return (
    <CaptainButton {...props} className="flex flex-col items-center gap-1 pt-1.5 pb-1">
      <span className="relative block w-3/4 max-w-16 @min-[14rem]:w-5/6">
        <CaptainPortrait face={entry.captain.face} className="w-full" />
        <AskCount count={asks} className="absolute -top-1.5 -right-1.5 ring-2 ring-sidebar" />
        {entry.working ? (
          <span className="absolute right-0.5 bottom-0.5 flex rounded-sm bg-sidebar p-0.5">
            <Spinner
              size="xs"
              tone="accent"
              aria-label={gt({ context: "thread status" })`Working`}
            />
          </span>
        ) : null}
      </span>
      <span
        className="max-w-full truncate text-2xs/4.5 font-medium tracking-tight @min-[14rem]:text-xs/4.5 @min-[14rem]:tracking-normal"
        dir={textDirection(entry.captain.name)}
      >
        {entry.captain.name}
      </span>
      {asks > 0 ? (
        <span className="sr-only">{gt`Asks waiting for you: ${{ count: asks }}`}</span>
      ) : null}
    </CaptainButton>
  );
}

/** What it needs, else what its crew does now, else its last reply. */
function CaptainLine({ entry }: { entry: CaptainEntry }) {
  const m = useMessages();
  const need = useNeedsOfCaptain(entry)[0];
  const text = need ? needText(need, m) : captainStatusLine(entry);
  return (
    <span
      className={cn(
        "min-w-0 flex-1 overflow-hidden mask-r-from-85% whitespace-nowrap",
        need ? ACCENT_TEXT : "text-sidebar-muted-foreground",
      )}
      dir={textDirection(text)}
    >
      {text}
    </span>
  );
}

function LastActive({ entry }: { entry: CaptainEntry }) {
  const run = entry.thread.latestRun;
  const relative = useRelativeTimeState(
    run?.completedAt ?? run?.requestedAt ?? entry.thread.createdAt,
  );
  return relative.status === "relative" ? relative.value : null;
}

/** A captain after the first three: a small portrait, its name and what matters now. */
export function CaptainRow(props: CaptainItemProps) {
  const { entry } = props;
  const gt = useGT();
  const asks = useNeedsOfCaptain(entry).length;
  return (
    <CaptainButton {...props} className="flex items-center gap-2.5 px-2 py-1.5 text-left">
      <span className="relative shrink-0">
        <CaptainPortrait face={entry.captain.face} className="size-9" />
        <AskCount count={asks} className="absolute -top-1.5 -right-1.5 ring-2 ring-sidebar" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2 text-sm/5">
          <span
            className="min-w-0 flex-1 truncate font-medium"
            dir={textDirection(entry.captain.name)}
          >
            {entry.captain.name}
          </span>
          <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
            {entry.working ? (
              <Spinner
                size="xs"
                tone="accent"
                aria-label={gt({ context: "thread status" })`Working`}
              />
            ) : (
              <LastActive entry={entry} />
            )}
          </span>
        </span>
        <span className="flex h-4.5 min-w-0 text-xs/4.5">
          <CaptainLine entry={entry} />
        </span>
      </span>
    </CaptainButton>
  );
}
