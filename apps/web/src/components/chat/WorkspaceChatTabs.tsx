import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { T, msg, useGT } from "gt-react";
import { ChevronDownIcon, MessageSquareIcon, PlusIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  workspaceChatStripId,
  workspaceChatTabs,
} from "@t3tools/client-runtime/state/workspace-chat-sessions";
import { isChatTabDraft } from "@t3tools/shared/chatStrip";
import { AuthOrchestrationOperateScope, type ThreadId } from "@t3tools/contracts";

import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  type DraftSessionState,
} from "../../composerDraftStore";
import { setChatTabOrigin } from "./chatTabOrigins";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { m } from "../../i18n/messages";
import { shortcutLabelForCommand } from "../../keybindings";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { useThreadShellsForProjectRefs } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import {
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { Spinner } from "../ui/spinner";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ForkChatMenu } from "./ForkChatMenu";

type TabEntry =
  | { readonly kind: "server"; readonly key: string; readonly thread: EnvironmentThreadShell }
  | {
      readonly kind: "draft";
      readonly key: string;
      readonly draftId: DraftId;
      readonly session: DraftSessionState;
      readonly label: string;
    };

export function WorkspaceChatTabs(props: {
  activeThread: Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "projectId" | "title" | "chatGroupId"
  > &
    Partial<Pick<EnvironmentThreadShell, "lineage" | "tabClosedAt">>;
  activeDraftId?: DraftId | null;
  isServerThread: boolean;
  canCreate: boolean;
  canFork: boolean;
  onNewChat: () => void;
  onForkChat: (destination: "tab" | "thread") => Promise<void>;
}) {
  const gt = useGT();
  const projectRefs = [
    scopeProjectRef(props.activeThread.environmentId, props.activeThread.projectId),
  ];
  const threads = useThreadShellsForProjectRefs(projectRefs);
  const navigate = useNavigate();
  const viewportRef = useRef<HTMLDivElement>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const newTabShortcut = shortcutLabelForCommand(keybindings, "chat.newTab");
  const canOperateThread = useEnvironmentScope(
    props.activeThread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const { archiveThread, confirmAndDeleteThread } = useThreadActions();

  const stripId = workspaceChatStripId(props.activeThread, threads);
  const chats = workspaceChatTabs(threads, props.activeThread);
  const [optimisticClosed, setOptimisticClosed] = useState<Readonly<Record<string, boolean>>>({});
  const [renaming, setRenaming] = useState<{
    readonly threadId: ThreadId;
    readonly title: string;
  } | null>(null);
  const renameCommittedRef = useRef(false);

  const attachedDrafts = useComposerDraftStore(
    useShallow((store) => {
      const entries: Array<{
        readonly draftId: DraftId;
        readonly session: DraftSessionState;
        readonly prompt: string;
      }> = [];
      for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
        if (session.promotedTo != null) continue;
        if (session.environmentId !== props.activeThread.environmentId) continue;
        if (!isChatTabDraft(session) || session.chatGroupId !== stripId) continue;
        const draftId = DraftId.make(draftKey);
        const composer = store.draftsByThreadKey[draftKey];
        if (draftId !== props.activeDraftId && !composerDraftHasUserContent(composer)) continue;
        entries.push({
          draftId,
          session,
          prompt: composer?.prompt.trim().split("\n", 1)[0] ?? "",
        });
      }
      entries.sort(
        (left, right) =>
          left.session.createdAt.localeCompare(right.session.createdAt) ||
          left.draftId.localeCompare(right.draftId),
      );
      return entries;
    }),
  );

  const isServerTabClosed = (thread: EnvironmentThreadShell) => {
    const optimistic = optimisticClosed[thread.id];
    if (optimistic !== undefined) return optimistic;
    return thread.tabClosedAt != null;
  };

  const visibleServerTabs = chats.filter(
    (thread) =>
      (props.isServerThread && thread.id === props.activeThread.id) || !isServerTabClosed(thread),
  );
  const hiddenServerTabs = chats.filter(
    (thread) =>
      !(props.isServerThread && thread.id === props.activeThread.id) && isServerTabClosed(thread),
  );

  const tabEntries: TabEntry[] = [
    ...visibleServerTabs.map((thread) => ({
      kind: "server" as const,
      key: `server:${thread.id}`,
      thread,
    })),
    ...attachedDrafts.map(({ draftId, session, prompt }) => ({
      kind: "draft" as const,
      key: `draft:${draftId}`,
      draftId,
      session,
      label: prompt.length > 0 ? prompt : gt("New chat"),
    })),
  ];

  // A tab that finished while you were on another one reads like an unread
  // sidebar row until you open it. Joined so unrelated visits do not re-render.
  const unseenIds = useUiStateStore((state) =>
    chats
      .filter((chat) =>
        hasUnseenCompletion({
          ...chat,
          lastVisitedAt: resolveThreadLastVisitedAt(
            chat.lastVisitedAt,
            state.threadLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id))
            ],
          ),
        }),
      )
      .map((chat) => chat.id)
      .join("\n"),
  ).split("\n");
  const unseenClass = (thread: EnvironmentThreadShell) =>
    !(props.isServerThread && thread.id === props.activeThread.id) && unseenIds.includes(thread.id)
      ? "font-bold text-[var(--app-theme-accent,var(--primary))]"
      : undefined;

  const setServerTabClosed = (thread: EnvironmentThreadShell, closed: boolean) => {
    setOptimisticClosed((current) => ({ ...current, [thread.id]: closed }));
    if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) return;
    void updateThreadMetadata({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        tabClosedAt: closed ? new Date().toISOString() : null,
      },
    }).finally(() => {
      setOptimisticClosed((current) => {
        if (current[thread.id] !== closed) return current;
        const next: Record<string, boolean> = {};
        for (const [id, value] of Object.entries(current)) {
          if (id !== thread.id) next[id] = value;
        }
        return next;
      });
    });
  };

  const reopeningKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reopens a closed tab on the server when navigation lands on it from outside the tab bar
  useEffect(() => {
    if (!props.isServerThread) return;
    const activeShell = chats.find((chat) => chat.id === props.activeThread.id);
    if (!activeShell || activeShell.tabClosedAt == null) return;
    if (optimisticClosed[activeShell.id] === false) return;
    if (!readEnvironmentScope(activeShell.environmentId, AuthOrchestrationOperateScope)) return;
    const key = `${activeShell.id}:${activeShell.tabClosedAt}`;
    if (reopeningKeyRef.current === key) return;
    reopeningKeyRef.current = key;
    void updateThreadMetadata({
      environmentId: activeShell.environmentId,
      input: { threadId: activeShell.id, tabClosedAt: null },
    }).finally(() => {
      if (reopeningKeyRef.current === key) reopeningKeyRef.current = null;
    });
  }, [chats, optimisticClosed, props.activeThread.id, props.isServerThread, updateThreadMetadata]);

  const activeEntryKey = props.isServerThread
    ? `server:${props.activeThread.id}`
    : props.activeDraftId
      ? `draft:${props.activeDraftId}`
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls and focuses the active tab in the DOM
  useEffect(() => {
    if (activeEntryKey === null) return;
    const tab = viewportRef.current?.querySelector<HTMLElement>(
      `[data-chat-tab-key="${CSS.escape(activeEntryKey)}"]`,
    );
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (viewportRef.current?.contains(document.activeElement)) tab?.focus();
  }, [activeEntryKey]);

  const openServerTab = (thread: EnvironmentThreadShell) =>
    navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });

  const openDraftTab = (draftId: DraftId) =>
    navigate({
      to: "/draft/$draftId",
      params: { draftId },
    });

  const openEntry = (entry: TabEntry) =>
    entry.kind === "server" ? openServerTab(entry.thread) : openDraftTab(entry.draftId);

  const closeServerTab = async (thread: EnvironmentThreadShell) => {
    if (visibleServerTabs.length <= 1) return;
    const isActive = props.isServerThread && thread.id === props.activeThread.id;
    if (isActive) {
      const index = tabEntries.findIndex(
        (entry) => entry.kind === "server" && entry.thread.id === thread.id,
      );
      const next = tabEntries[index + 1] ?? tabEntries[index - 1];
      if (!next) return;
      await Promise.resolve(openEntry(next));
    }
    setServerTabClosed(thread, true);
  };

  const closeDraftTab = async (draftId: DraftId) => {
    const isActive = !props.isServerThread && props.activeDraftId === draftId;
    if (isActive) {
      const index = tabEntries.findIndex(
        (entry) => entry.kind === "draft" && entry.draftId === draftId,
      );
      const next = tabEntries[index + 1] ?? tabEntries[index - 1];
      if (next) await Promise.resolve(openEntry(next));
    }
    setChatTabOrigin(draftId, null);
    discardComposerDraft(draftId);
  };

  const commitRename = (thread: EnvironmentThreadShell, rawTitle: string) => {
    setRenaming(null);
    const trimmed = rawTitle.trim();
    if (trimmed.length === 0) {
      toastManager.add({ type: "warning", title: gt("Thread title cannot be empty") });
      return;
    }
    if (trimmed === thread.title) return;
    void updateThreadMetadata({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, title: trimmed },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Failed to rename thread"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        });
      }
    });
  };

  const handleTabContextMenu = (event: ReactMouseEvent, thread: EnvironmentThreadShell) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    const canClose = visibleServerTabs.length > 1;
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            {
              id: "rename",
              label: gt("Rename tab"),
              icon: "pencil",
              disabled: !canOperateThread,
            },
            ...(canClose ? [{ id: "close", label: gt("Close tab"), icon: "x" }] : []),
            {
              id: "archive",
              label: gt("Archive tab"),
              icon: "archive",
              separatorBefore: true,
              disabled: !canOperateThread,
            },
            {
              id: "delete",
              label: gt("Delete tab"),
              icon: "trash",
              destructive: true,
              disabled: !canOperateThread,
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      switch (clicked.value) {
        case "rename":
          renameCommittedRef.current = false;
          setRenaming({ threadId: thread.id, title: thread.title });
          return;
        case "close":
          void closeServerTab(thread);
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(m(msg('Archive tab "{title}"?', { title: thread.title }))),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const result = await archiveThread(threadRef);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: gt("Failed to archive thread"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            });
          }
          return;
        }
        case "delete": {
          const result = await confirmAndDeleteThread(threadRef, thread.title);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: gt("Failed to delete thread"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            });
          }
          return;
        }
      }
    })();
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent, entryKey: string) => {
    const index = tabEntries.findIndex((entry) => entry.key === entryKey);
    if (index === -1 || tabEntries.length === 0) return;
    const next =
      event.key === "ArrowRight"
        ? tabEntries[(index + 1) % tabEntries.length]
        : event.key === "ArrowLeft"
          ? tabEntries[(index + tabEntries.length - 1) % tabEntries.length]
          : event.key === "Home"
            ? tabEntries[0]
            : event.key === "End"
              ? tabEntries.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    void Promise.resolve(openEntry(next)).then(() => {
      document
        .querySelector<HTMLElement>(
          `[data-workspace-chat-tabs] [data-chat-tab-key="${CSS.escape(next.key)}"]`,
        )
        ?.focus();
    });
  };

  const actionClass =
    "flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-40";

  return (
    <div
      className="flex min-w-0 shrink-0 items-center gap-1 border-b border-border/60 px-3"
      data-workspace-chat-tabs
    >
      <div
        ref={viewportRef}
        role="tablist"
        aria-label={gt("Workspace chats")}
        className="flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {tabEntries.map((entry) => {
          const active = entry.key === activeEntryKey;
          if (entry.kind === "draft") {
            return (
              <div
                key={entry.key}
                className={cn(
                  "group/chat-tab flex h-10 max-w-56 shrink-0 items-center border-b-2",
                  active
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground",
                )}
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        data-chat-tab-key={entry.key}
                        onClick={() => void openDraftTab(entry.draftId)}
                        onKeyDown={(event) => handleTabKeyDown(event, entry.key)}
                        className="flex h-10 min-w-0 cursor-pointer items-center gap-2 px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                    }
                  >
                    <SquarePenIcon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{entry.label}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{entry.label}</TooltipPopup>
                </Tooltip>
                <button
                  type="button"
                  aria-label={gt("Close draft tab {title}", { title: entry.label })}
                  onClick={() => void closeDraftTab(entry.draftId)}
                  className="flex h-10 w-7 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon aria-hidden className="size-3" />
                </button>
              </div>
            );
          }

          const { thread } = entry;
          const isRenamingTab = renaming?.threadId === thread.id;
          return (
            <div
              key={entry.key}
              className={cn(
                "group/chat-tab flex h-10 max-w-56 shrink-0 items-center border-b-2",
                active
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground",
              )}
              onContextMenu={(event) => handleTabContextMenu(event, thread)}
            >
              {isRenamingTab ? (
                <div className="flex h-10 min-w-0 items-center px-2">
                  <input
                    autoFocus
                    dir="auto"
                    aria-label={gt("Rename tab")}
                    className="w-36 rounded-sm bg-transparent px-1 text-sm text-foreground outline-none ring-1 ring-inset ring-ring"
                    defaultValue={renaming.title}
                    onFocus={(event) => event.currentTarget.select()}
                    onBlur={(event) => {
                      if (renameCommittedRef.current) return;
                      commitRename(thread, event.currentTarget.value);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Enter") {
                        renameCommittedRef.current = true;
                        commitRename(thread, event.currentTarget.value);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        renameCommittedRef.current = true;
                        setRenaming(null);
                      }
                    }}
                  />
                </div>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        data-chat-tab-id={thread.id}
                        data-chat-tab-key={entry.key}
                        onClick={() => void openServerTab(thread)}
                        onKeyDown={(event) => handleTabKeyDown(event, entry.key)}
                        className="flex h-10 min-w-0 cursor-pointer items-center gap-2 px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                    }
                  >
                    {resolveSidebarThreadStatus(thread) === "working" ? (
                      <Spinner aria-hidden size="xs" tone="accent" className="shrink-0" />
                    ) : (
                      <MessageSquareIcon
                        aria-hidden
                        className={cn("size-3.5 shrink-0", unseenClass(thread))}
                      />
                    )}
                    <span className={cn("truncate", unseenClass(thread))}>{thread.title}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{thread.title}</TooltipPopup>
                </Tooltip>
              )}
              {visibleServerTabs.length > 1 ? (
                <button
                  type="button"
                  aria-label={gt("Close chat tab {title}", { title: thread.title })}
                  onClick={() => void closeServerTab(thread)}
                  className="flex h-10 w-7 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon aria-hidden className="size-3" />
                </button>
              ) : null}
            </div>
          );
        })}
        {!props.isServerThread &&
        (props.activeDraftId == null ||
          !attachedDrafts.some((entry) => entry.draftId === props.activeDraftId)) ? (
          <span
            role="tab"
            tabIndex={0}
            aria-selected="true"
            className="flex h-10 shrink-0 items-center border-b-2 border-foreground px-2 text-sm"
          >
            <T>New chat</T>
          </span>
        ) : null}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt("New chat in this workspace")}
              disabled={!props.canCreate || chats.length === 0}
              onClick={props.onNewChat}
              className={actionClass}
            />
          }
        >
          <PlusIcon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipPopup>
          {newTabShortcut
            ? gt("New chat in this workspace ({shortcut})", { shortcut: newTabShortcut })
            : gt("New chat in this workspace")}
        </TooltipPopup>
      </Tooltip>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <ForkChatMenu
          size="icon-lg"
          label={gt("Fork chat")}
          disabled={!props.canFork}
          onFork={props.onForkChat}
        />
        {hiddenServerTabs.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt("Reopen a chat tab")}
                  className={actionClass}
                />
              }
            >
              <ChevronDownIcon aria-hidden className="size-4" />
            </MenuTrigger>
            <MenuPopup>
              {hiddenServerTabs.map((thread) => (
                <MenuItem
                  key={thread.id}
                  onClick={() => {
                    setServerTabClosed(thread, false);
                    void openServerTab(thread);
                  }}
                >
                  <span className={unseenClass(thread)}>{thread.title}</span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    </div>
  );
}
