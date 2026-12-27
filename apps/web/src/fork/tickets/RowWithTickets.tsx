import type { MouseEventHandler, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { type TicketPlace, TicketPlaceContext } from "./TicketText";

/**
 * Fork: a row that is one button and still has tickets to click in it. The button lies under the
 * words, since a link inside a button is none for a keyboard or a screen reader.
 */
export function RowWithTickets(props: {
  /** What the button is called, which is all the row says. */
  readonly label: string;
  readonly place: TicketPlace;
  readonly className: string;
  readonly onClick: () => void;
  readonly onContextMenu?: MouseEventHandler<HTMLElement>;
  readonly children: ReactNode;
}) {
  return (
    <div className="relative" onContextMenu={props.onContextMenu}>
      <button
        type="button"
        aria-label={props.label}
        onClick={props.onClick}
        className="absolute inset-0 cursor-pointer rounded-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      />
      <div
        className={cn(
          "pointer-events-none relative w-full min-w-0 text-left [&_a]:pointer-events-auto",
          props.className,
        )}
      >
        <TicketPlaceContext value={props.place}>{props.children}</TicketPlaceContext>
      </div>
    </div>
  );
}
