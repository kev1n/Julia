import {
  SidebarSubagentDisclosure,
  SidebarSubagentRows,
  useSidebarSubagents,
} from "./SidebarSubagentRows";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlarmClockOffIcon, CheckIcon, PinIcon, Undo2Icon } from "lucide-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ContextMenuSource } from "@t3tools/contracts/ipc";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { WorkspaceChatSession } from "@t3tools/client-runtime/state/workspace-chat-sessions";
import { cn } from "../../lib/utils";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  resolveThreadLastVisitedAt,
  sidebarSortableStyle,
  useSidebarRowSubscriptionLease,
  type SidebarDropVerb,
  type SidebarSortableBag,
} from "../Sidebar.logic";
import { ThreadBranchIndicator, useLinkedThreadPullRequest } from "../ThreadStatusIndicators";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { Spinner } from "../ui/spinner";
import { useUiStateStore } from "../../uiStateStore";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useEnvironmentScope } from "../../state/session";
import { useSidebarSortableRow } from "./SidebarThreadRow";
import { TriageMarker } from "../../fork/threadTriage/TriageMarker";
import { ASK_ROW_CLASS_NAME, AskLine, AskList } from "../../fork/threadTriage/AskLine";

type SidebarTabSessionRowProps = {
  session: WorkspaceChatSession;
  // Fork: the session's most pressing tab's catalog, as the sort uses it (fork/threadTriage).
  triage?: ThreadTriage | null;
  // Fork: what that tab asks, as on SidebarThreadRow (fork/threadTriage).
  asks?: ThreadTriage["needs"];
  sortable?: SidebarSortableBag | undefined;
  dragPreview?: boolean;
  dimmed?: boolean;
  dropVerb?: SidebarDropVerb | null | undefined;
  dragOverPinned?: boolean | undefined;
  sweepAction?: "settle" | "unsettle" | "unsnooze" | null | undefined;
  snoozeWakeLabelText?: string | null | undefined;
  wokeAt?: string | null | undefined;
  projectIcon?: ProjectFaviconProject | null;
  isActive: boolean;
  revealRef?: ((row: HTMLElement, threadKey: string) => (() => void) | undefined) | undefined;
  activeThreadKey: string | null;
  jumpLabel: string | null;
  isRenaming?: boolean | undefined;
  renamingTitle?: string | undefined;
  onRenameTitleChange?: ((title: string) => void) | undefined;
  onCommitRename?: ((threadRef: ScopedThreadRef, title: string) => void) | undefined;
  onCancelRename?: (() => void) | undefined;
  onThreadClick?: ((event: ReactMouseEvent, threadRef: ScopedThreadRef) => void) | undefined;
  onAcknowledgeWoke?: ((threadRef: ScopedThreadRef, wokeAt: string) => void) | undefined;
  onNavigate: (thread: ScopedThreadRef) => void;
  onContextMenu: (
    thread: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  primaryAction: {
    kind: "settle" | "unsettle" | "unsnooze";
    onSelect: (thread: ScopedThreadRef) => void;
  } | null;
};

export function SortableTabSessionRow(
  props: Omit<SidebarTabSessionRowProps, "sortable"> & {
    sortableId: string;
    sortableDisabled: boolean;
    contextDrag: boolean;
  },
) {
  const { sortableId, sortableDisabled, contextDrag, ...rowProps } = props;
  const bag = useSidebarSortableRow({
    id: sortableId,
    disabled: sortableDisabled,
    contextDrag,
    environmentId: rowProps.session.thread.environmentId,
  });
  return <SidebarTabSessionRow {...rowProps} sortable={bag} />;
}

/** One sidebar row for a workspace's chat tabs. Settle, snooze, pin, reorder,
 * archive and delete move every tab as one unit; rename updates the strip's
 * primary tab title. */
export function SidebarTabSessionRow(props: SidebarTabSessionRowProps) {
  const { session } = props;
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(session.thread.environmentId, session.thread.id);
  const primaryRef = scopeThreadRef(session.primary.environmentId, session.primary.id);
  const threadKey = scopedThreadKey(threadRef);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const subagents = useSidebarSubagents(
    session.chats.map((chat) => scopeThreadRef(chat.environmentId, chat.id)),
  );
  const childSelected = subagents.all.some(
    (child) =>
      scopedThreadKey(scopeThreadRef(child.environmentId, child.id)) === props.activeThreadKey,
  );
  const canOperateThread = useEnvironmentScope(
    session.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const renameCommittedRef = useRef(false);
  const primaryAction = canOperateThread ? props.primaryAction : null;
  const actionLabel =
    primaryAction?.kind === "unsnooze"
      ? gt`Wake thread now`
      : primaryAction?.kind === "unsettle"
        ? gt`Un-settle thread`
        : gt`Settle thread`;
  const { leaseLiveStatus, rowRef } = useSidebarRowSubscriptionLease(props.isActive);
  const sortable = props.sortable;
  const attachRow = (node: HTMLLIElement | null) => {
    sortable?.setNodeRef(node);
    const stopReveal = node === null ? undefined : props.revealRef?.(node, threadKey);
    const releaseLease = rowRef(node);
    if (!stopReveal) return releaseLease;
    return () => {
      stopReveal();
      releaseLease?.();
    };
  };
  // Aggregate PR context across the strip so switching tabs never drops PR status.
  const prSource =
    session.chats.find(
      (chat) =>
        chat.linkedPullRequest != null ||
        chat.pullRequests.length > 0 ||
        chat.branchPullRequest != null,
    ) ?? session.thread;
  const pr = useLinkedThreadPullRequest(
    prSource.environmentId,
    prSource.linkedPullRequest,
    leaseLiveStatus,
    prSource.pullRequests,
    prSource.branchPullRequest,
  )?.pr;
  const branchTone =
    pr && (pr.state === "open" || pr.state === "merged")
      ? resolvePullRequestState({ state: pr.state, isDraft: false }).toneClassName
      : undefined;
  const isUnread = useUiStateStore((state) =>
    session.chats.some((chat) =>
      hasUnseenCompletion({
        ...chat,
        lastVisitedAt: resolveThreadLastVisitedAt(
          chat.lastVisitedAt,
          state.threadLastVisitedAtById[
            scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id))
          ],
        ),
      }),
    ),
  );
  const statuses = new Set(session.chats.map(resolveThreadListStatus));
  const status = statuses.has("approval")
    ? "Approval"
    : statuses.has("input")
      ? "Input"
      : statuses.has("working")
        ? "Working"
        : statuses.has("failed")
          ? "Failed"
          : statuses.has("limited")
            ? "Limited"
            : null;
  const time = formatCompactRelativeTime(session.latestSentAt, m);
  const trailingLabel =
    props.jumpLabel ??
    (session.section === "snoozed" && props.snoozeWakeLabelText
      ? props.snoozeWakeLabelText
      : status === "Working"
        ? time
        : (status ?? (props.wokeAt ? gt`Woke` : time)));

  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      props.onCommitRename?.(primaryRef, event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      props.onCancelRename?.();
    }
  };

  return (
    <li
      ref={attachRow}
      {...(sortable ? { style: sidebarSortableStyle(sortable), ...sortable.listeners } : {})}
      data-thread-item={props.dragPreview ? undefined : threadKey}
      data-tab-session={props.dragPreview ? undefined : session.key}
      className={cn(
        "list-none transition-opacity duration-150 motion-reduce:transition-none",
        props.dimmed && !props.dragPreview && "opacity-30",
        props.sweepAction != null && "opacity-50",
        sortable?.isDragging && "relative z-20",
      )}
    >
      <div
        className={cn(
          "group/session relative flex h-9 items-center gap-1 rounded-md",
          props.asks && ASK_ROW_CLASS_NAME,
          isSelected
            ? "bg-sidebar-row-active ring-1 ring-inset ring-ring/40"
            : props.isActive || childSelected
              ? "bg-sidebar-row-active"
              : "hover:bg-sidebar-row-hover",
          props.dragOverPinned && "ring-1 ring-inset ring-ring",
        )}
      >
        <TriageMarker triage={props.triage} />
        {props.isRenaming ? (
          <div className="flex h-9 min-w-0 flex-1 items-center gap-2.5 pl-7 pr-2">
            {props.projectIcon ? (
              <ProjectFavicon project={props.projectIcon} className="size-3.5 shrink-0" />
            ) : null}
            <ThreadBranchIndicator thread={prSource} toneClassName={branchTone} />
            <input
              autoFocus
              dir="auto"
              aria-label={gt`Rename thread`}
              className="min-w-0 flex-1 rounded-sm bg-transparent px-1 text-sm text-sidebar-foreground outline-none ring-1 ring-inset ring-ring"
              value={props.renamingTitle ?? session.title}
              onChange={(event) => props.onRenameTitleChange?.(event.target.value)}
              onFocus={(event) => {
                renameCommittedRef.current = false;
                event.currentTarget.select();
              }}
              onBlur={(event) => {
                if (renameCommittedRef.current) return;
                props.onCommitRename?.(primaryRef, event.currentTarget.value);
              }}
              onKeyDown={handleRenameKeyDown}
            />
          </div>
        ) : (
          <Tooltip disabled={props.dragPreview || sortable?.isDragging}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-current={props.isActive ? "page" : undefined}
                  aria-label={
                    status
                      ? gt`${{ title: session.title }}, ${{ count: session.chats.length }} chat tabs, ${{ status }}`
                      : gt`${{ title: session.title }}, ${{ count: session.chats.length }} chat tabs`
                  }
                  aria-description={props.asks?.[0]?.text}
                  onClick={(event) => {
                    if (props.wokeAt && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
                      props.onAcknowledgeWoke?.(threadRef, props.wokeAt);
                    }
                    if (props.onThreadClick) {
                      props.onThreadClick(event, threadRef);
                    } else {
                      props.onNavigate(threadRef);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    props.onContextMenu(
                      threadRef,
                      { x: event.clientX, y: event.clientY },
                      contextMenuSourceOf(event),
                    );
                  }}
                  className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md pl-7 text-left text-sm text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              {props.projectIcon ? (
                <ProjectFavicon project={props.projectIcon} className="size-3.5 shrink-0" />
              ) : null}
              {statuses.has("working") ? (
                <Spinner aria-hidden size="xs" tone="accent" className="shrink-0" />
              ) : (
                <ThreadBranchIndicator thread={prSource} toneClassName={branchTone} />
              )}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate group-hover/session:text-sidebar-foreground group-focus-within/session:text-sidebar-foreground",
                  // Bold until every tab is reviewed, even while a sibling works.
                  isUnread ? "font-bold" : "font-normal",
                  status === null && !isUnread && !props.isActive
                    ? "text-sidebar-muted-foreground"
                    : "text-sidebar-foreground",
                  statuses.has("working") && "text-sidebar-foreground/85",
                )}
              >
                {session.title}
              </span>
              {session.section === "pinned" ? (
                <PinIcon aria-hidden className="size-3 shrink-0" />
              ) : null}
              <span
                className={cn(
                  "shrink-0 text-xs",
                  (status === "Approval" || status === "Input" || status === "Limited") &&
                    "text-warning",
                  status === "Failed" && "text-error",
                  status === null && props.wokeAt && "font-medium text-sidebar-foreground",
                )}
              >
                {trailingLabel}
              </span>
              <AskLine asks={props.asks} afterProjectIcon={props.projectIcon != null} />
            </TooltipTrigger>
            <TooltipPopup>
              <T>
                <Var>{session.title}</Var> · <Var>{session.chats.length}</Var> chat tabs
              </T>
              <AskList triage={props.triage} />
            </TooltipPopup>
          </Tooltip>
        )}
        <SidebarSubagentDisclosure
          count={subagents.threads.length}
          expanded={subagents.expanded}
          onToggle={() => subagents.setExpanded((expanded) => !expanded)}
        />
        <span className="relative mr-1 flex h-7 min-w-7 shrink-0 items-center justify-end">
          <Menu open={tabMenuOpen} onOpenChange={setTabMenuOpen}>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Chat tabs in ${{ title: session.title }}`}
                  className={cn(
                    "peer flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-1 text-xs tabular-nums text-sidebar-muted-foreground transition-opacity hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    primaryAction !== null &&
                      !tabMenuOpen &&
                      "not-focus-visible:group-any-hover/session:pointer-events-none not-focus-visible:group-any-hover/session:opacity-0",
                  )}
                />
              }
            >
              {session.chats.length}
            </MenuTrigger>
            <MenuPopup side="right" align="start">
              {session.chats.map((chat) => (
                <MenuItem
                  key={chat.id}
                  onClick={() => props.onNavigate(scopeThreadRef(chat.environmentId, chat.id))}
                >
                  <CheckIcon
                    aria-hidden
                    className={cn("size-3.5", chat.id !== session.thread.id && "invisible")}
                  />
                  {chat.title}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                onClick={(event) =>
                  props.onContextMenu(
                    threadRef,
                    { x: event.clientX, y: event.clientY },
                    contextMenuSourceOf(event),
                  )
                }
              >
                <T>Current chat actions</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
          {primaryAction !== null && !tabMenuOpen ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={actionLabel}
                    onClick={() => primaryAction.onSelect(threadRef)}
                    className="pointer-events-none absolute inset-0 inline-flex cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-any-hover/session:pointer-events-auto group-any-hover/session:opacity-100 peer-focus-visible:pointer-events-none peer-focus-visible:opacity-0"
                  />
                }
              >
                {primaryAction.kind === "unsnooze" ? (
                  <AlarmClockOffIcon aria-hidden className="size-3" />
                ) : primaryAction.kind === "unsettle" ? (
                  <Undo2Icon aria-hidden className="size-3.5" />
                ) : (
                  <CheckIcon aria-hidden className="size-3" />
                )}
              </TooltipTrigger>
              <TooltipPopup>{actionLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
        </span>
      </div>
      <SidebarSubagentRows
        threads={subagents.threads}
        expanded={subagents.expanded}
        activeThreadKey={props.activeThreadKey}
        onNavigate={(_event, ref) => props.onNavigate(ref)}
      />
    </li>
  );
}
