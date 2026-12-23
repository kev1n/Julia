import type { NeedGroup } from "@t3tools/client-runtime/state/needs-you";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, InboxIcon, MessagesSquareIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { CaptainPortrait } from "./CaptainPortrait";
import { OutsideAskRow } from "./OutsideAskRow";
import { ThreadAskRow } from "./ThreadAskRow";

/** The square a group without a captain has in place of a portrait. */
function GroupTile({ outside }: { outside: boolean }) {
  const Icon = outside ? InboxIcon : MessagesSquareIcon;
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
      <Icon aria-hidden className="size-4.5 text-muted-foreground" />
    </span>
  );
}

/** Whoever asks, once, and their asks under it. It folds, so that one long group hides no other. */
export function NeedGroupSection({ group }: { group: NeedGroup }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const { captain, source, needs, error } = group;
  const title = captain?.captain.name ?? source?.label ?? gt`Threads`;
  return (
    <section aria-label={title}>
      <h2 className="sticky top-0 z-10 bg-background py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          {captain ? (
            <CaptainPortrait face={captain.captain.face} className="size-9 rounded-md" />
          ) : (
            <GroupTile outside={source !== null} />
          )}
          <span className="min-w-0 truncate text-base font-medium" dir={textDirection(title)}>
            {title}
          </span>
          {needs.length > 0 ? (
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {needs.length}
            </span>
          ) : null}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "ms-auto size-4 shrink-0 text-muted-foreground transition-transform",
              !expanded && "-rotate-90",
            )}
          />
        </button>
      </h2>
      {expanded ? (
        <div className="divide-y divide-border/60 ps-12">
          {error ? (
            <p role="status" className="py-3 text-sm text-muted-foreground wrap-anywhere">
              <T>
                Its asks could not be read. <Var>{error}</Var>
              </T>
            </p>
          ) : null}
          {needs.map((need) =>
            need.type === "thread" ? (
              <ThreadAskRow key={need.key} row={need} />
            ) : (
              <OutsideAskRow key={need.key} need={need} />
            ),
          )}
        </div>
      ) : null}
    </section>
  );
}
