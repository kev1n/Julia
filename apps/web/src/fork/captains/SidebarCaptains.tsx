import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMatches, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, EllipsisIcon, InboxIcon, PlusIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { SidebarHeaderIconButton } from "../../components/sidebar/SidebarThreadHeader";
import { SidebarMenuButton, useSidebarMobile } from "../../components/ui/sidebar";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { pagesAtom } from "../pages/pagesState";
import { SidebarPages } from "../pages/SidebarPages";
import { moveCaptain, openCaptainDialog } from "./captainActions";
import { AskCount } from "./CaptainPortrait";
import { needsYouAtom, useCaptains } from "./captainsState";
import { CaptainRow, CaptainTile, type CaptainItemProps } from "./SidebarCaptainItem";

const EXPANDED_KEY = "t3code:sidebar:captains-expanded";
const PAGES_EXPANDED_KEY = "t3code:sidebar:pages-expanded";
const TILE_COUNT = 3;

/** The way into Needs you. At its end it folds the pages under it, when there are any. */
function NeedsYouRow({ pages }: { readonly pages: ListToggle | null }) {
  const gt = useGT();
  const count = useAtomValue(needsYouAtom, (asks) => asks.length);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isOpen = useMatches({
    select: (matches) => matches.some((match) => match.pathname.startsWith("/needs-you")),
  });
  const row = (
    <SidebarMenuButton
      isActive={isOpen}
      data-sidebar-row="needs-you"
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({ to: "/needs-you" });
      }}
    >
      <InboxIcon />
      <span className="min-w-0 flex-1">{gt`Needs you`}</span>
      <AskCount count={count} />
      {pages ? <span aria-hidden className="w-5 shrink-0" /> : null}
    </SidebarMenuButton>
  );
  if (!pages) return row;
  return (
    <div className="relative">
      {row}
      <button
        type="button"
        aria-label={pages.expanded ? gt`Hide pages` : gt`Show pages`}
        aria-expanded={pages.expanded}
        onClick={pages.onToggle}
        className="absolute inset-y-0 end-1 flex w-7 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", !pages.expanded && "-rotate-90")}
        />
      </button>
    </div>
  );
}

interface ListToggle {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

/** A heading of the sidebar's own two lists, Captains and Threads. */
export function SidebarListHeading(props: {
  readonly children: ReactNode;
  readonly toggle?: ListToggle;
  readonly actions?: ReactNode;
}) {
  const { toggle } = props;
  return (
    <div className="mt-3 flex h-9 items-center pr-0.5 pl-2">
      {toggle ? (
        <button
          type="button"
          data-sidebar-row="captains"
          aria-expanded={toggle.expanded}
          onClick={toggle.onToggle}
          className="group/heading flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-left text-sm font-medium text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="truncate">{props.children}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
              toggle.expanded
                ? "opacity-0 group-hover/heading:opacity-100 group-focus-visible/heading:opacity-100"
                : "-rotate-90",
            )}
          />
        </button>
      ) : (
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
          {props.children}
        </h2>
      )}
      <div className="flex shrink-0 items-center">{props.actions}</div>
    </div>
  );
}

/**
 * Fork: the captains above the thread list, the first three as portraits and the rest as rows, and
 * the way into Needs you (FORK.md "Captains").
 */
export function SidebarCaptains({
  openThreadKey,
  onOpenThread,
  onThreadMenu,
}: {
  /** The open thread, or the listed thread it is nested in. */
  readonly openThreadKey: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onThreadMenu: (
    ref: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { captains, captainByKey, captainByCrewKey } = useCaptains();
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_KEY, true, Schema.Boolean);
  const hasPages = useAtomValue(pagesAtom, ({ pages }) => pages.length > 0);
  const [pagesExpanded, setPagesExpanded] = useLocalStorage(
    PAGES_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  const navigate = useNavigate();
  const openCaptain =
    openThreadKey === null
      ? null
      : (captainByKey.get(openThreadKey) ?? captainByCrewKey.get(openThreadKey) ?? null);
  // Collapsed, the open captain stays, as the open thread does in a collapsed folder.
  const shown = expanded ? captains : captains.filter((entry) => entry === openCaptain);
  const tiles = expanded ? shown.slice(0, TILE_COUNT) : [];
  const rows = shown.slice(tiles.length);

  const itemProps = (entry: (typeof captains)[number]): CaptainItemProps => {
    const ref = scopeThreadRef(entry.thread.environmentId, entry.thread.id);
    return {
      entry,
      selected: entry === openCaptain,
      onOpen: () => onOpenThread(ref),
      onMenu: (position, source) => onThreadMenu(ref, position, source),
      onDropCaptain: (movedKey) => void moveCaptain(movedKey, entry.key),
    };
  };

  const openMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const source = contextMenuSourceOf(event);
    void (async () => {
      const clicked = await settlePromise(
        async () =>
          (await readLocalApi()?.contextMenu.show(
            [
              { id: "new", label: gt`New captain` },
              { id: "needs-you", label: gt`Needs you` },
              {
                id: "toggle",
                label: expanded ? gt`Collapse` : gt`Expand`,
                separatorBefore: true,
              },
            ],
            { x: left, y: bottom + 4 },
            source,
          )) ?? null,
      );
      if (clicked._tag === "Failure") return;
      if (clicked.value === "new") openCaptainDialog(null);
      if (clicked.value === "needs-you") void navigate({ to: "/needs-you" });
      if (clicked.value === "toggle") setExpanded(!expanded);
    })();
  };

  return (
    <section
      ref={attachSidebarTree}
      className="@container"
      aria-label={gt`Captains`}
      data-testid="sidebar-captains"
    >
      <NeedsYouRow
        pages={
          hasPages
            ? { expanded: pagesExpanded, onToggle: () => setPagesExpanded(!pagesExpanded) }
            : null
        }
      />
      <SidebarPages expanded={pagesExpanded} />
      <SidebarListHeading
        toggle={{ expanded, onToggle: () => setExpanded(!expanded) }}
        actions={
          <>
            <SidebarHeaderIconButton
              label={gt`New captain`}
              onClick={() => openCaptainDialog(null)}
            >
              <PlusIcon />
            </SidebarHeaderIconButton>
            <SidebarHeaderIconButton
              label={gt`Captain options`}
              aria-haspopup="menu"
              onClick={openMenu}
            >
              <EllipsisIcon />
            </SidebarHeaderIconButton>
          </>
        }
      >
        <T>Captains</T>
      </SidebarListHeading>
      {tiles.length > 0 ? (
        <div className="grid grid-cols-3 gap-0.5">
          {tiles.map((entry) => (
            <CaptainTile key={entry.key} {...itemProps(entry)} />
          ))}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <div className="mt-1.5 flex flex-col gap-px">
          {rows.map((entry) => (
            <CaptainRow key={entry.key} {...itemProps(entry)} />
          ))}
        </div>
      ) : null}
      {expanded && captains.length === 0 ? (
        <SidebarMenuButton data-sidebar-row="new-captain" onClick={() => openCaptainDialog(null)}>
          <PlusIcon />
          <span className="min-w-0 flex-1">{gt`New captain`}</span>
        </SidebarMenuButton>
      ) : null}
    </section>
  );
}
