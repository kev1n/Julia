import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  type ScopedThreadRef,
  ThreadId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { useRouter } from "@tanstack/react-router";

import { getFallbackThreadIdAfterDelete, pinOrderKeyBetween } from "../components/Sidebar.logic";
import { workspaceChatTabs } from "@t3tools/client-runtime/state/workspace-chat-sessions";
import { useComposerDraftStore } from "../composerDraftStore";
import { environmentSession, readEnvironmentScope } from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { orchestrationEnvironment } from "../state/orchestration";
import { projectEnvironment } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { useNewThreadHandler } from "./useHandleNewThread";
import {
  readArchivedProject,
  readArchivedProjects,
  readArchivedThreadShell,
  readArchivedThreadShells,
  refreshArchivedThreadsForEnvironment,
} from "../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { announce } from "../lib/announce";
import { m } from "../i18n/messages";
import { readLocalApi } from "../localApi";
import {
  readDelegatedUnderParent,
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentSupportsChatStripCascade,
  readEnvironmentThreadRefs,
  readProject,
  readProjects,
  readThreadShell,
  readThreadShells,
  waitForThreadShell,
} from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { useDiffPanelStore } from "../diffPanelStore";
import { usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { clearThreadPreviewState } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { removeThreadDetailsExpanded } from "../threadDetailsExpandedStore";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { formatWorktreePathForDisplay, getOrphanedWorktreePathForThread } from "../worktreeCleanup";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useClientSettings } from "./useSettings";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { showThreadUndoNotice } from "./showThreadUndoNotice";
import { useAtomCommand } from "../state/use-atom-command";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";

export class ThreadArchiveBlockedError extends Schema.TaggedError<ThreadArchiveBlockedError>()(
  "ThreadArchiveBlockedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(msg("Cannot archive while the provider is active."));
  }
}

export class ThreadSettlementUnsupportedError extends Schema.TaggedError<ThreadSettlementUnsupportedError>()(
  "ThreadSettlementUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support settling yet. Update the server to use Settle.",
      ),
    );
  }
}

export class ThreadSnoozeUnsupportedError extends Schema.TaggedError<ThreadSnoozeUnsupportedError>()(
  "ThreadSnoozeUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support snoozing yet. Update the server to use Snooze.",
      ),
    );
  }
}

export class ThreadSnoozeBlockedError extends Schema.TaggedError<ThreadSnoozeBlockedError>()(
  "ThreadSnoozeBlockedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg("This thread is waiting on you. Respond to the pending request before snoozing it."),
    );
  }
}

function topOfPinnedRunOrderKey(): string | undefined {
  let firstKey: string | null = null;
  for (const shell of readThreadShells()) {
    if (shell.pinnedAt == null || shell.pinOrderKey == null) continue;
    if (firstKey === null || shell.pinOrderKey < firstKey) firstKey = shell.pinOrderKey;
  }
  return pinOrderKeyBetween(null, firstKey) ?? undefined;
}

/** `target` plus the other tabs in its strip that `include` accepts. */
function readTabRefs(
  target: ScopedThreadRef,
  include: (chat: EnvironmentThreadShell) => boolean,
): ScopedThreadRef[] {
  const thread = readThreadShell(target);
  if (!thread) return [target];
  return [
    target,
    ...workspaceChatTabs(readThreadShells(), thread)
      .filter((chat) => chat.id !== thread.id && include(chat))
      .map((chat) => scopeThreadRef(chat.environmentId, chat.id)),
  ];
}

/** Tabs in `target`'s strip that `include` accepts (target first), falling back to `[target]`. */
function readMatchingTabRefs(
  target: ScopedThreadRef,
  include: (chat: EnvironmentThreadShell) => boolean,
): ScopedThreadRef[] {
  const thread = readThreadShell(target);
  if (!thread) return [target];
  const others = workspaceChatTabs(readThreadShells(), thread)
    .filter((chat) => chat.id !== thread.id && include(chat))
    .map((chat) => scopeThreadRef(chat.environmentId, chat.id));
  return include(thread) || others.length === 0 ? [target, ...others] : others;
}

/** Adjacent surviving tab in `target`'s strip when archiving/deleting one tab. */
function adjacentStripTab(
  target: ScopedThreadRef,
  excludedIds?: ReadonlySet<ThreadId>,
): EnvironmentThreadShell | null {
  const thread = readThreadShell(target);
  if (!thread) return null;
  const tabs = workspaceChatTabs(readThreadShells(), thread).filter(
    (chat) => chat.id === thread.id || !excludedIds?.has(chat.id),
  );
  const index = tabs.findIndex((chat) => chat.id === thread.id);
  if (index === -1 || tabs.length <= 1) return null;
  const openTabs = tabs.filter((chat) => chat.id === thread.id || chat.tabClosedAt == null);
  const openIndex = openTabs.findIndex((chat) => chat.id === thread.id);
  if (openIndex !== -1 && openTabs.length > 1) {
    return openTabs[openIndex + 1] ?? openTabs[openIndex - 1] ?? null;
  }
  return tabs[index + 1] ?? tabs[index - 1] ?? null;
}

/** One Undo for every tab in a strip; acting on any tab expires it. */
function claimTabs(kind: string, refs: readonly ScopedThreadRef[]) {
  const claims = refs.map((ref) => ThreadUndo.begin(kind, scopedThreadKey(ref)));
  return {
    isCurrent: () => claims.every((claim) => claim.isCurrent()),
    finish: () => {
      for (const claim of claims) claim.finish();
    },
  };
}

function firstFailure<R extends { readonly _tag: string }>(results: readonly R[]): R {
  return results.find((result) => result._tag !== "Success") ?? results[0]!;
}

/** Older servers without strip cascade reject tabs outside a shelf's order, so the move lands when any tab takes the key. */
async function moveTabs<R extends { readonly _tag: string }>(
  target: ScopedThreadRef,
  move: (ref: ScopedThreadRef) => Promise<R>,
): Promise<R> {
  const results = await Promise.all(readTabRefs(target, () => true).map(move));
  return results.find((result) => result._tag === "Success") ?? results[0]!;
}

export class ThreadAutoSettleOptOutUnsupportedError extends Schema.TaggedError<ThreadAutoSettleOptOutUnsupportedError>()(
  "ThreadAutoSettleOptOutUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support turning auto-settle off per thread yet. Update the server to use it.",
      ),
    );
  }
}

export class ThreadPinningUnsupportedError extends Schema.TaggedError<ThreadPinningUnsupportedError>()(
  "ThreadPinningUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg("This environment's server does not support pinning yet. Update the server to use Pin."),
    );
  }
}

export class ThreadPinReorderUnsupportedError extends Schema.TaggedError<ThreadPinReorderUnsupportedError>()(
  "ThreadPinReorderUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(
      msg(
        "This environment's server does not support reordering pinned threads yet. Update the server to reorder pins.",
      ),
    );
  }
}

export class ThreadActiveReorderUnsupportedError extends Schema.TaggedError<ThreadActiveReorderUnsupportedError>()(
  "ThreadActiveReorderUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return m(msg("Update this environment's server to reorder active threads."));
  }
}

async function requestThreadUnpinConfirmation(input: {
  enabled: boolean;
  message: string;
  confirm: ((message: string) => Promise<boolean>) | null;
}) {
  const { confirm } = input;
  if (!input.enabled || confirm === null) {
    return AsyncResult.success(true);
  }

  return settlePromise(() => confirm(input.message));
}

export async function navigateAfterThreadDeletion(navigate: () => Promise<void>) {
  const result = await settlePromise(navigate);
  if (result._tag === "Failure") {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Thread deleted, but navigation failed")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  }
}

function useMarkThreadUnread() {
  const markThreadUnreadMutation = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });
  const markThreadUnreadLocal = useUiStateStore((state) => state.markThreadUnread);
  return (target: ScopedThreadRef) => {
    if (readEnvironmentServerConfigLoaded(target.environmentId)) {
      void markThreadUnreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      return;
    }
    const thread = readThreadShell(target);
    markThreadUnreadLocal(scopedThreadKey(target), thread?.latestRun?.completedAt);
  };
}

export function useAcknowledgeThreadWoke() {
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  return (target: ScopedThreadRef, wokeAt: string) => {
    if (readEnvironmentServerConfigLoaded(target.environmentId)) {
      void visitThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, visitedAt: wokeAt },
      });
      return;
    }
    markThreadVisited(scopedThreadKey(target), wokeAt);
  };
}

// These Undos restore a thread's place in the list, which archiving or deleting it ends.
const LIST_PLACEMENT_UNDO_KINDS = ["settle", "snooze", "pin"];

function expireThreadUndos(target: ScopedThreadRef, kinds: readonly string[]) {
  for (const kind of kinds) ThreadUndo.invalidate(kind, scopedThreadKey(target));
}

function clearDeletedThreadPanelState(ref: ScopedThreadRef) {
  clearThreadPreviewState(ref);
  useRightPanelStore.getState().removeThread(ref);
  useDiffPanelStore.getState().removeThread(ref);
  usePreviewMiniPlayerStore.getState().removeThread(ref);
  removeThreadDetailsExpanded(ref);
}

/** A No project thread that already has its own folder, on a server that can promote it. */
export function canTurnThreadIntoProject(threadRef: ScopedThreadRef): boolean {
  const thread = readThreadShell(threadRef);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(threadRef.environmentId);
  if (!thread?.worktreePath || config?.environment.capabilities.threadProjectFromScratch !== true) {
    return false;
  }
  const project = readProject({
    environmentId: threadRef.environmentId,
    projectId: thread.projectId,
  });
  return project !== null && isScratchProject(project, config.scratchWorkspaceRoot);
}

function threadOperationFailure(target: ScopedThreadRef) {
  return readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope)
    ? null
    : AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            message: m(msg("This connection cannot change threads.")),
            requiredScope: AuthOrchestrationOperateScope,
          }),
        ),
      );
}

export function useThreadActions() {
  const archiveThreadMutation = useOrchestrationCommand(threadEnvironment.archive, {
    reportFailure: false,
  });
  const unarchiveThreadMutation = useOrchestrationCommand(threadEnvironment.unarchive, {
    reportFailure: false,
  });
  const deleteThreadMutation = useOrchestrationCommand(threadEnvironment.delete, {
    reportFailure: false,
  });
  const settleThreadMutation = useOrchestrationCommand(
    threadEnvironment.settle,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const unsettleThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsettle,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const pinThreadMutation = useOrchestrationCommand(threadEnvironment.pin, {
    reportFailure: false,
  });
  const unpinThreadMutation = useOrchestrationCommand(threadEnvironment.unpin, {
    reportFailure: false,
  });
  const setThreadAutoSettleMutation = useOrchestrationCommand(threadEnvironment.setAutoSettle, {
    reportFailure: false,
  });
  const reorderPinnedThreadMutation = useOrchestrationCommand(threadEnvironment.reorderPin, {
    reportFailure: false,
  });
  const reorderActiveThreadMutation = useOrchestrationCommand(threadEnvironment.reorderActive, {
    reportFailure: false,
  });
  const snoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.snooze,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsnooze,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const markThreadUnread = useMarkThreadUnread();
  const createProjectFromThread = useAtomCommand(projectEnvironment.createFromThread, {
    reportFailure: false,
  });
  const stopThreadSession = useOrchestrationCommand(threadEnvironment.stopSession);
  const removeWorktree = useAtomCommand(vcsEnvironment.removeWorktree, {
    reportFailure: false,
  });
  const loadSessionState = useAtomQueryRunner(environmentSession.sessionStateAtom, {
    reportFailure: false,
  });
  const loadWorktreeThreadIds = useAtomQueryRunner(orchestrationEnvironment.worktreeThreadIds, {
    reportFailure: false,
    refresh: true,
  });
  const loadThreadFamily = useAtomQueryRunner(orchestrationEnvironment.threadFamily, {
    reportFailure: false,
    refresh: true,
  });
  const loadArchivedShellSnapshot = useAtomQueryRunner(
    orchestrationEnvironment.archivedShellSnapshot,
    {
      reportFailure: false,
      refresh: true,
    },
  );
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, {
    reportFailure: false,
  });
  const sidebarThreadSortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const confirmThreadUnpin = useClientSettings((settings) => settings.confirmThreadUnpin);
  const clearComposerDraftForThread = useComposerDraftStore((store) => store.clearDraftThread);
  const clearProjectDraftThreadById = useComposerDraftStore(
    (store) => store.clearProjectDraftThreadById,
  );
  const clearTerminalUiState = useTerminalUiStateStore((state) => state.clearTerminalUiState);
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();

  const resolveThreadTarget = (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    if (!thread) {
      return null;
    }
    return {
      thread,
      threadRef: target,
    };
  };
  const getCurrentRouteThreadRef = () => {
    const currentRouteParams = router.state.matches[router.state.matches.length - 1]?.params ?? {};
    return resolveThreadRouteRef(currentRouteParams);
  };

  const unarchiveThread = async (target: ScopedThreadRef, opts: { navigate?: boolean } = {}) => {
    ThreadUndo.invalidate("archive", scopedThreadKey(target));
    const requestingRouteHref = router.state.location.href;
    const result = await unarchiveThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
    if (result._tag === "Failure") {
      return result;
    }
    refreshArchivedThreadsForEnvironment(target.environmentId);
    if (opts.navigate) {
      // The reply arrives before the shell stream, and the route sends an unlisted thread home.
      await waitForThreadShell(target);
      if (router.state.location.href !== requestingRouteHref) return result;
      return settlePromise(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        }),
      );
    }
    return result;
  };

  const archiveThread = async (
    target: ScopedThreadRef,
    opts: { onArchived?: () => void; scope?: "tab" | "strip" } = {},
  ) => {
    const resolved = resolveThreadTarget(target);
    if (!resolved) return AsyncResult.success(undefined);
    const { thread, threadRef } = resolved;
    const refs = opts.scope === "strip" ? readTabRefs(threadRef, () => true) : [threadRef];
    for (const ref of refs) {
      const candidate = readThreadShell(ref);
      if (candidate && !threadRuntimeCanArchive(candidate.runtime)) {
        return AsyncResult.failure(
          Cause.fail(
            new ThreadArchiveBlockedError({
              environmentId: ref.environmentId,
              threadId: ref.threadId,
            }),
          ),
        );
      }
    }

    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const routeInArchivedSet =
      currentRouteThreadRef !== null &&
      refs.some(
        (ref) =>
          ref.threadId === currentRouteThreadRef.threadId &&
          ref.environmentId === currentRouteThreadRef.environmentId,
      );
    const nextTabInStrip = opts.scope === "strip" ? null : adjacentStripTab(threadRef);
    let navigatedDuringArchive = false;
    // The missing-thread redirect can replace this entry before the reply arrives; any other
    // history action while the archive is pending is the user's own choice, which must win.
    const stopWatchingHistory = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringArchive = true;
    });
    const action = claimTabs("archive", refs);
    const results = await Promise.all(
      refs.map((ref) =>
        archiveThreadMutation({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }),
      ),
    ).finally(stopWatchingHistory);
    const archivedRefs = refs.filter((_, index) => results[index]!._tag === "Success");
    if (archivedRefs.length === 0) {
      action.finish();
      return firstFailure(results);
    }
    const now = new Date().toISOString();
    for (const ref of archivedRefs) {
      expireThreadUndos(ref, LIST_PLACEMENT_UNDO_KINDS);
      const archivedShell = readThreadShell(ref);
      const wokeAt = archivedShell ? threadWokeAt(archivedShell, { now }) : null;
      if (wokeAt !== null) {
        markThreadVisited(scopedThreadKey(ref), wokeAt);
      }
    }
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    opts.onArchived?.();
    showThreadUndoNotice({
      action: "Archived",
      claim: action,
      undo: async () =>
        firstFailure(
          await Promise.all(
            archivedRefs.map((ref, index) =>
              unarchiveThread(ref, { navigate: routeInArchivedSet && index === 0 }),
            ),
          ),
        ),
      failureTitle: m(msg("Failed to undo archive")),
    });

    if (routeInArchivedSet && !navigatedDuringArchive) {
      const navigationResult = nextTabInStrip
        ? await settlePromise(() =>
            router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(nextTabInStrip.environmentId, nextTabInStrip.id),
              ),
              replace: true,
            }),
          )
        : await settlePromise(() =>
            handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId)),
          );
      if (navigationResult._tag === "Failure") {
        return navigationResult;
      }
      return firstFailure(results);
    }

    return firstFailure(results);
  };

  const deleteSingleThread = async (
    target: ScopedThreadRef,
    opts: { deletedThreadKeys?: ReadonlySet<string> } = {},
  ) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const liveResolved = resolveThreadTarget(target);
    const archivedThread = liveResolved === null ? readArchivedThreadShell(target) : null;
    const resolved =
      liveResolved ?? (archivedThread ? { thread: archivedThread, threadRef: target } : null);
    if (!resolved) {
      let threads = readEnvironmentThreadRefs(target.environmentId).flatMap((ref) => {
        const shell = readThreadShell(ref);
        return shell === null ? [] : [{ id: shell.id, lineage: shell.lineage }];
      });
      if (
        appAtomRegistry.get(environmentServerConfigsAtom).get(target.environmentId)
          ?.shellThreadFamilies
      ) {
        const family = await loadThreadFamily({
          environmentId: target.environmentId,
          input: { threadId: target.threadId },
        });
        if (family._tag === "Success") threads = [...family.value.threads];
      }
      const result = await deleteThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      if (result._tag === "Success") {
        for (const ref of [
          target,
          ...threads
            .filter(
              (entry) =>
                entry.lineage.sideChat === true && entry.lineage.parentThreadId === target.threadId,
            )
            .map((entry) => scopeThreadRef(target.environmentId, entry.id)),
        ]) {
          releaseComposerDraftUploads(ref);
          clearComposerDraftForThread(ref);
          removeThreadDetailsExpanded(ref);
        }
        expireThreadUndos(target, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
        refreshArchivedThreadsForEnvironment(target.environmentId);
        clearTerminalUiState(target);
        clearDeletedThreadPanelState(target);
      }
      return result;
    }
    const { thread, threadRef } = resolved;
    const threads = readEnvironmentThreadRefs(threadRef.environmentId).flatMap((ref) => {
      const shell = readThreadShell(ref);
      return shell === null ? [] : [shell];
    });
    const archivedThreads =
      archivedThread !== null ? readArchivedThreadShells(threadRef.environmentId) : [];
    const liveThreadIds = new Set(threads.map((entry) => entry.id));
    const knownThreads = [
      ...threads,
      ...archivedThreads.filter((entry) => !liveThreadIds.has(entry.id)),
    ];
    const threadProject =
      readProject({
        environmentId: threadRef.environmentId,
        projectId: thread.projectId,
      }) ??
      (archivedThread !== null
        ? readArchivedProject({
            environmentId: threadRef.environmentId,
            projectId: thread.projectId,
          })
        : null);
    const deletedIds =
      opts.deletedThreadKeys && opts.deletedThreadKeys.size > 0
        ? new Set<ThreadId>(
            [...opts.deletedThreadKeys].flatMap((threadKey) => {
              const ref = parseScopedThreadKey(threadKey);
              return ref && ref.environmentId === threadRef.environmentId ? [ref.threadId] : [];
            }),
          )
        : undefined;
    const environmentConfig = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(threadRef.environmentId);
    const family =
      environmentConfig?.shellThreadFamilies === true && thread.worktreePath !== null
        ? await loadThreadFamily({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          })
        : null;
    const entries =
      family?._tag === "Success" ? [...knownThreads, ...family.value.threads] : knownThreads;
    const removedIds = new Set<ThreadId>(deletedIds);
    const visited = new Set<ThreadId>([threadRef.threadId, ...removedIds]);
    // Mirror Orchestrator.liveDeletionCascadeIds: side chats and subagents cascade.
    for (const parentId of visited) {
      for (const { id, lineage } of entries) {
        if (lineage.parentThreadId !== parentId) continue;
        if (lineage.sideChat === true || lineage.relationshipToParent === "subagent") {
          visited.add(id);
          removedIds.add(id);
        }
      }
    }
    const survivingThreads = knownThreads.filter(
      (entry) => entry.id === threadRef.threadId || !removedIds.has(entry.id),
    );
    const readSurvivingLiveThreads = () =>
      readEnvironmentThreadRefs(threadRef.environmentId).flatMap((ref) => {
        const shell = readThreadShell(ref);
        return shell === null || shell.id === threadRef.threadId || removedIds.has(shell.id)
          ? []
          : [shell];
      });
    const findOrphanedWorktreePath = async (
      candidates: ReadonlyArray<Pick<typeof thread, "id" | "worktreePath">>,
    ) => {
      const liveProjects = readProjects().filter(
        (project) => project.environmentId === threadRef.environmentId,
      );
      const archivedProjects =
        archivedThread !== null ? readArchivedProjects(threadRef.environmentId) : [];
      const knownProjects = [...liveProjects, ...archivedProjects];
      const worktreePath = getOrphanedWorktreePathForThread(
        candidates,
        threadRef.threadId,
        knownProjects,
      );
      if (worktreePath === null) {
        return null;
      }
      // A shell that leaves idle subagent children out cannot prove nobody else uses the
      // worktree, so the server's list decides. A failed read keeps the worktree.
      if (environmentConfig?.shellThreadFamilies === true) {
        const occupants = await loadWorktreeThreadIds({
          environmentId: threadRef.environmentId,
          input: { worktreePath },
        });
        return occupants._tag === "Success" &&
          !occupants.value.threadIds.some(
            (threadId) => threadId !== threadRef.threadId && !removedIds.has(threadId),
          )
          ? worktreePath
          : null;
      }
      // Without worktreeThreadIds, deleting an archived thread must re-check a fresh
      // archived snapshot so a concurrent archive on another client keeps its checkout.
      if (archivedThread === null) {
        return worktreePath;
      }
      const freshArchived = await loadArchivedShellSnapshot({
        environmentId: threadRef.environmentId,
        input: {},
      });
      if (freshArchived._tag !== "Success") {
        return null;
      }
      const survivingFreshArchived = freshArchived.value.threads.filter(
        (entry) => entry.id !== threadRef.threadId && !removedIds.has(entry.id),
      );
      const currentLiveProjects = readProjects().filter(
        (project) => project.environmentId === threadRef.environmentId,
      );
      return getOrphanedWorktreePathForThread(
        [...candidates, ...readSurvivingLiveThreads(), ...survivingFreshArchived],
        threadRef.threadId,
        [...knownProjects, ...currentLiveProjects, ...freshArchived.value.projects],
      );
    };
    const orphanedWorktreePath = await findOrphanedWorktreePath(survivingThreads);
    const displayWorktreePath = orphanedWorktreePath
      ? formatWorktreePathForDisplay(orphanedWorktreePath)
      : null;
    const localApi = readLocalApi();
    let canDeleteWorktree = false;
    if (
      orphanedWorktreePath !== null &&
      threadProject !== null &&
      !isScratchProject(threadProject, environmentConfig?.scratchWorkspaceRoot) &&
      localApi
    ) {
      const sessionResult = await loadSessionState(threadRef.environmentId);
      const permissionFailure = threadOperationFailure(threadRef);
      if (permissionFailure) return permissionFailure;
      canDeleteWorktree =
        sessionResult._tag === "Success" &&
        sessionGrantsScope(sessionResult.value, AuthSourceControlWriteScope);
    }
    let shouldDeleteWorktree = false;
    const environmentSettings = environmentConfig?.settings;
    const automaticWorktreeCleanup = environmentSettings
      ? resolveWorktreeCleanup(environmentSettings, thread.projectId).worktreeOnDelete
      : false;
    if (canDeleteWorktree && localApi && !automaticWorktreeCleanup) {
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            m(msg("This thread is the only one linked to this worktree:")),
            displayWorktreePath ?? orphanedWorktreePath,
            "",
            m(msg("Delete the worktree too?")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      shouldDeleteWorktree = confirmationResult.value;
    }

    if (thread.runtime !== null) {
      await stopThreadSession({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      });
    }

    const deletedThreadIds = deletedIds ?? new Set<ThreadId>();
    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const shouldNavigateToFallback =
      currentRouteThreadRef?.threadId === threadRef.threadId &&
      currentRouteThreadRef.environmentId === threadRef.environmentId;
    const nextTabInStrip = adjacentStripTab(threadRef, deletedThreadIds);
    const fallbackThreadId =
      nextTabInStrip?.id ??
      getFallbackThreadIdAfterDelete({
        threads,
        deletedThreadId: threadRef.threadId,
        deletedThreadIds,
        sortOrder: sidebarThreadSortOrder,
        now: new Date().toISOString(),
        delegatedUnderParent: readDelegatedUnderParent(),
      });
    let navigatedDuringDelete = false;
    // The missing-thread redirect and the index draft replace this entry; any other history
    // action while the delete is pending is the user's own choice, which must win.
    const stopWatchingHistory = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringDelete = true;
    });
    const deleteResult = await deleteThreadMutation({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }).finally(stopWatchingHistory);
    if (deleteResult._tag === "Failure") {
      return deleteResult;
    }
    expireThreadUndos(threadRef, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    releaseComposerDraftUploads(threadRef);
    clearComposerDraftForThread(threadRef);
    // The server deletes the thread's side chats with it.
    const cleanedSideChats = new Set<ThreadId>();
    for (const entry of entries) {
      if (
        entry.lineage.sideChat !== true ||
        entry.lineage.parentThreadId !== threadRef.threadId ||
        cleanedSideChats.has(entry.id)
      ) {
        continue;
      }
      cleanedSideChats.add(entry.id);
      const sideChatRef = scopeThreadRef(threadRef.environmentId, entry.id);
      releaseComposerDraftUploads(sideChatRef);
      clearComposerDraftForThread(sideChatRef);
      removeThreadDetailsExpanded(sideChatRef);
    }
    clearProjectDraftThreadById(
      scopeProjectRef(threadRef.environmentId, thread.projectId),
      threadRef,
    );
    clearTerminalUiState(threadRef);
    clearDeletedThreadPanelState(threadRef);

    if (shouldNavigateToFallback && !navigatedDuringDelete) {
      const fallbackThread = fallbackThreadId
        ? readThreadShell(scopeThreadRef(threadRef.environmentId, fallbackThreadId))
        : null;
      await navigateAfterThreadDeletion(() =>
        fallbackThread
          ? router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(fallbackThread.environmentId, fallbackThread.id),
              ),
              replace: true,
            })
          : router.navigate({ to: "/", replace: true }),
      );
    }

    if (!shouldDeleteWorktree || !orphanedWorktreePath || !threadProject) {
      return deleteResult;
    }
    // Another thread may have joined the worktree while the confirmation was open.
    const survivingLiveThreads = readSurvivingLiveThreads();
    const survivingArchivedThreads =
      archivedThread !== null
        ? readArchivedThreadShells(threadRef.environmentId).filter(
            (shell) => shell.id !== threadRef.threadId && !removedIds.has(shell.id),
          )
        : [];
    const stillOrphaned = await findOrphanedWorktreePath([
      { id: threadRef.threadId, worktreePath: orphanedWorktreePath },
      ...survivingLiveThreads,
      ...survivingArchivedThreads,
    ]);
    if (stillOrphaned === null) {
      return deleteResult;
    }

    const removeResult = readEnvironmentScope(threadRef.environmentId, AuthSourceControlWriteScope)
      ? await removeWorktree({
          environmentId: threadRef.environmentId,
          input: {
            cwd: threadProject.workspaceRoot,
            path: orphanedWorktreePath,
            force: true,
          },
        })
      : AsyncResult.failure(
          Cause.fail(
            new EnvironmentAuthorizationError({
              message: m(msg("This connection can no longer remove worktrees.")),
              requiredScope: AuthSourceControlWriteScope,
            }),
          ),
        );
    const refreshResult =
      removeResult._tag === "Success"
        ? await refreshVcsStatus({
            environmentId: threadRef.environmentId,
            input: { cwd: threadProject.workspaceRoot },
          })
        : null;
    const cleanupFailure =
      removeResult._tag === "Failure"
        ? removeResult
        : refreshResult?._tag === "Failure"
          ? refreshResult
          : null;
    if (cleanupFailure) {
      const removalFailed = removeResult._tag === "Failure";
      const error = squashAtomCommandFailure(cleanupFailure);
      const message = thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
      console.error("Worktree cleanup failed after thread deletion", {
        threadId: threadRef.threadId,
        projectCwd: threadProject.workspaceRoot,
        worktreePath: orphanedWorktreePath,
        error,
      });
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: removalFailed
            ? m(msg("Failed to delete worktree"))
            : m(msg("Worktree deleted, but Git status refresh failed")),
          description: removalFailed
            ? m(
                msg`Could not remove ${{ path: displayWorktreePath ?? orphanedWorktreePath }}. ${{ message }}`,
              )
            : message,
        }),
      );
      // Cleanup has its own toast; reporting its failure would falsely imply deletion failed.
    }
    return deleteResult;
  };

  const deleteThread = async (
    target: ScopedThreadRef,
    opts: { deletedThreadKeys?: ReadonlySet<string>; scope?: "tab" | "strip" } = {},
  ) => {
    if (opts.scope === "strip") {
      const refs = readTabRefs(target, () => true);
      if (refs.length > 1) {
        // Each tab counts the ones still there, so only the last asks about the shared worktree.
        const deletedKeys = new Set(opts.deletedThreadKeys);
        for (const ref of refs.slice(1)) {
          deletedKeys.add(scopedThreadKey(ref));
          const result = await deleteSingleThread(ref, { deletedThreadKeys: deletedKeys });
          if (result._tag === "Failure") return result;
        }
        deletedKeys.add(scopedThreadKey(refs[0]!));
        return deleteSingleThread(refs[0]!, { deletedThreadKeys: deletedKeys });
      }
    }
    return deleteSingleThread(target, opts);
  };

  const unsettleChat = (target: ScopedThreadRef, restoreUnsettledAt?: string | null) => {
    for (const ref of readTabRefs(target, () => true)) {
      ThreadUndo.invalidate("settle", scopedThreadKey(ref));
    }
    // reason "user" pins active until real activity, suppressing auto-settle.
    return unsettleThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        reason: "user",
        ...(restoreUnsettledAt === undefined ? {} : { restoreUnsettledAt }),
      },
    });
  };

  const unsettleThread = async (target: ScopedThreadRef, restoreUnsettledAt?: string | null) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSettlementUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      return unsettleChat(target, restoreUnsettledAt);
    }
    const targets = readMatchingTabRefs(target, (chat) => chat.settledOverride === "settled");
    return firstFailure(
      await Promise.all(
        targets.map((ref) =>
          unsettleChat(ref, ref.threadId === target.threadId ? restoreUnsettledAt : undefined),
        ),
      ),
    );
  };

  const setThreadAutoSettle = async (target: ScopedThreadRef, enabled: boolean) => {
    if (!readEnvironmentSupportsAutoSettleOptOut(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadAutoSettleOptOutUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    return setThreadAutoSettleMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, enabled },
    });
  };

  const reorderPinnedChat = (target: ScopedThreadRef, orderKey: string) => {
    for (const ref of readTabRefs(target, () => true)) {
      ThreadUndo.invalidate("pin", scopedThreadKey(ref));
    }
    return reorderPinnedThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey },
    });
  };

  const pinChat = (target: ScopedThreadRef, orderKey: string | undefined) => {
    for (const ref of readTabRefs(target, () => true)) {
      const key = scopedThreadKey(ref);
      ThreadUndo.invalidate("pin", key);
      // Pinning clears snooze, so older Settled or Snoozed undos would fight this pin.
      ThreadUndo.invalidate("settle", key);
      ThreadUndo.invalidate("snooze", key);
    }
    return pinThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...(orderKey !== undefined ? { orderKey } : {}),
      },
    });
  };

  const sendPin = async (target: ScopedThreadRef, opts: { orderKey?: string | null } = {}) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinningUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const tabs = readTabRefs(target, () => true).map((ref) => ({
      ref,
      thread: readThreadShell(ref),
    }));
    // Without an explicit slot the strip keeps the one a pinned tab already holds.
    const orderKey =
      opts.orderKey === undefined
        ? (tabs.find(({ thread }) => thread?.pinnedAt != null && thread.pinOrderKey != null)?.thread
            ?.pinOrderKey ?? topOfPinnedRunOrderKey())
        : (opts.orderKey ?? undefined);
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      return pinChat(target, orderKey);
    }
    return firstFailure(
      await Promise.all(
        tabs.map(({ ref, thread }) =>
          // Pinning a pinned thread keeps its key, so those tabs move by reorder.
          thread?.pinnedAt != null && orderKey !== undefined && thread.pinOrderKey !== orderKey
            ? reorderPinnedChat(ref, orderKey)
            : pinChat(ref, orderKey),
        ),
      ),
    );
  };

  const pinThread = async (target: ScopedThreadRef, opts: { orderKey?: string } = {}) => {
    const result = await sendPin(target, opts);
    if (result._tag === "Success") announce(m(msg("Pinned 1 thread")));
    return result;
  };

  const unpinThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinningUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      const stripRefs = readTabRefs(target, () => true);
      const pinnedShell =
        stripRefs.map((ref) => readThreadShell(ref)).find((shell) => shell?.pinnedAt != null) ??
        readThreadShell(target);
      const undoPlan = ThreadUndo.planThreadUndo("unpin", pinnedShell);
      const action = claimTabs("pin", stripRefs);
      const result = await unpinThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      if (result._tag === "Success" && action.isCurrent()) {
        showThreadUndoNotice({
          action: "Unpinned",
          claim: action,
          undo: () => runChatUndoPlan(target, undoPlan),
          failureTitle: m(msg("Failed to undo unpin")),
        });
      } else {
        action.finish();
      }
      return result;
    }
    const before = readMatchingTabRefs(target, (chat) => chat.pinnedAt != null).map((ref) => ({
      ref,
      undoPlan: ThreadUndo.planThreadUndo("unpin", readThreadShell(ref)),
    }));
    const action = claimTabs(
      "pin",
      before.map(({ ref }) => ref),
    );
    const results = await Promise.all(
      before.map(({ ref }) =>
        unpinThreadMutation({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }),
      ),
    );
    const result = firstFailure(results);
    const unpinned = before.filter((_, index) => results[index]!._tag === "Success");
    if (unpinned.length > 0 && action.isCurrent()) {
      showThreadUndoNotice({
        action: "Unpinned",
        claim: action,
        undo: async () =>
          firstFailure(
            await Promise.all(unpinned.map(({ ref, undoPlan }) => runChatUndoPlan(ref, undoPlan))),
          ),
        failureTitle: m(msg("Failed to undo unpin")),
      });
    } else {
      action.finish();
    }
    return result;
  };

  const settleThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSettlementUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const now = new Date().toISOString();
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      const stripRefs = readTabRefs(target, () => true);
      const stripShells = stripRefs.map((ref) => ({
        ref,
        thread: readThreadShell(ref),
      }));
      const undoAnchor =
        stripShells.find(({ thread }) => thread?.pinnedAt != null)?.thread ??
        stripShells.find(({ thread }) => thread?.snoozedUntil != null)?.thread ??
        readThreadShell(target);
      const undoPlan = ThreadUndo.planThreadUndo("settle", undoAnchor);
      const wokeEntries = stripShells.flatMap(({ ref, thread }) => {
        const wokeAt = thread ? threadWokeAt(thread, { now }) : null;
        return wokeAt !== null ? [{ ref, wokeAt }] : [];
      });
      // An older unpin/snooze Undo would re-pin or re-snooze, and the server
      // treats either as a promotion that un-settles; settling supersedes them.
      for (const ref of stripRefs) {
        ThreadUndo.invalidate("pin", scopedThreadKey(ref));
        ThreadUndo.invalidate("snooze", scopedThreadKey(ref));
      }
      const action = claimTabs("settle", stripRefs);
      const result = await settleThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      if (result._tag !== "Success") {
        action.finish();
        return result;
      }
      for (const { ref, wokeAt } of wokeEntries) {
        markThreadVisited(scopedThreadKey(ref), wokeAt);
      }
      showThreadUndoNotice({
        action: "Settled",
        claim: action,
        undo: () => runChatUndoPlan(target, undoPlan),
        failureTitle: m(msg("Failed to undo settle")),
      });
      return result;
    }
    // Older servers settle one thread at a time; fan out to every unsettled tab in the strip.
    const targets = readMatchingTabRefs(target, (chat) => chat.settledOverride !== "settled");
    const before = targets.map((ref) => {
      const thread = readThreadShell(ref);
      return {
        ref,
        wokeAt: thread ? threadWokeAt(thread, { now }) : null,
        undoPlan: ThreadUndo.planThreadUndo("settle", thread),
      };
    });
    for (const ref of targets) {
      ThreadUndo.invalidate("pin", scopedThreadKey(ref));
      ThreadUndo.invalidate("snooze", scopedThreadKey(ref));
    }
    const action = claimTabs("settle", targets);
    const results = await Promise.all(
      targets.map((ref) =>
        settleThreadMutation({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }),
      ),
    );
    const settled = before.filter((_, index) => results[index]!._tag === "Success");
    if (settled.length === 0) {
      action.finish();
      return firstFailure(results);
    }
    for (const { ref, wokeAt } of settled) {
      if (wokeAt !== null) markThreadVisited(scopedThreadKey(ref), wokeAt);
    }
    showThreadUndoNotice({
      action: "Settled",
      claim: action,
      undo: async () =>
        firstFailure(
          await Promise.all(settled.map(({ ref, undoPlan }) => runChatUndoPlan(ref, undoPlan))),
        ),
      failureTitle: m(msg("Failed to undo settle")),
    });
    return firstFailure(results);
  };

  const requestUnpinConfirmation = (message: string) => {
    const localApi = readLocalApi();
    return requestThreadUnpinConfirmation({
      enabled: confirmThreadUnpin,
      message,
      confirm: localApi ? (text) => localApi.dialogs.confirm(text) : null,
    });
  };

  /** Asks once for a whole group; pass the result to confirmAndUnpinThread for each member. */
  const requestThreadGroupUnpinConfirmation = (groupName: string) =>
    requestUnpinConfirmation(
      [
        m(msg`Unpin group "${{ name: groupName }}"?`),
        m(msg("This will move the group's threads out of your pinned section.")),
      ].join("\n"),
    );

  const confirmAndUnpinThread = async (
    target: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestUnpinConfirmation>,
  ) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const title = resolveThreadTarget(target)?.thread.title;
    const confirmationResult = await (confirmation ??
      requestUnpinConfirmation(
        [
          title === undefined
            ? m(msg('Unpin thread "this thread"?'))
            : m(msg`Unpin thread "${{ title }}"?`),
          m(msg("This will move the thread out of your pinned section.")),
        ].join("\n"),
      ));
    if (confirmationResult._tag === "Failure") {
      return confirmationResult;
    }
    if (!confirmationResult.value) {
      return AsyncResult.success(undefined);
    }
    return unpinThread(target);
  };

  const reorderPinnedThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadPinReorderUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      return reorderPinnedChat(target, orderKey);
    }
    return moveTabs(target, (ref) => reorderPinnedChat(ref, orderKey));
  };

  const reorderActiveThread = async (target: ScopedThreadRef, orderKey: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadActiveReorderUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      return reorderActiveThreadMutation({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, orderKey },
      });
    }
    return moveTabs(target, (ref) =>
      reorderActiveThreadMutation({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, orderKey },
      }),
    );
  };

  const unsnoozeChat = (target: ScopedThreadRef) => {
    for (const ref of readTabRefs(target, () => true)) {
      ThreadUndo.invalidate("snooze", scopedThreadKey(ref));
    }
    return unsnoozeThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, reason: "user" },
    });
  };

  const unsnoozeThread = async (target: ScopedThreadRef) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      return unsnoozeChat(target);
    }
    const now = new Date().toISOString();
    return firstFailure(
      await Promise.all(
        readMatchingTabRefs(target, (chat) => effectiveSnoozed(chat, { now })).map(unsnoozeChat),
      ),
    );
  };

  const snoozeThread = async (target: ScopedThreadRef, snoozedUntil: string) => {
    if (!readEnvironmentServerConfigLoaded(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const now = new Date().toISOString();
    const stripRefs = readMatchingTabRefs(target, (chat) => chat.settledOverride !== "settled");
    const blocked = stripRefs.find((ref) => {
      const thread = readThreadShell(ref);
      return thread !== null && !canSnooze(thread, { now });
    });
    if (blocked) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeBlockedError({
            environmentId: blocked.environmentId,
            threadId: blocked.threadId,
          }),
        ),
      );
    }
    if (readEnvironmentSupportsChatStripCascade(target.environmentId)) {
      const snoozeTarget = stripRefs[0] ?? target;
      const action = claimTabs("snooze", stripRefs);
      const result = await snoozeThreadMutation({
        environmentId: snoozeTarget.environmentId,
        input: { threadId: snoozeTarget.threadId, snoozedUntil },
      });
      if (result._tag !== "Success") {
        action.finish();
        return result;
      }
      showThreadUndoNotice({
        action: "Snoozed",
        claim: action,
        undo: () => unsnoozeChat(snoozeTarget),
        failureTitle: m(msg("Failed to wake thread")),
      });
      return result;
    }
    const targets = readMatchingTabRefs(
      target,
      (chat) => chat.settledOverride !== "settled" && !effectiveSnoozed(chat, { now }),
    );
    const action = claimTabs("snooze", targets);
    const results = await Promise.all(
      targets.map((ref) =>
        snoozeThreadMutation({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, snoozedUntil },
        }),
      ),
    );
    const snoozed = targets.filter((_, index) => results[index]!._tag === "Success");
    if (snoozed.length === 0) {
      action.finish();
      return firstFailure(results);
    }
    showThreadUndoNotice({
      action: "Snoozed",
      claim: action,
      undo: async () => firstFailure(await Promise.all(snoozed.map(unsnoozeChat))),
      failureTitle: m(msg("Failed to wake thread")),
    });
    return firstFailure(results);
  };

  const runChatUndoPlan = (target: ScopedThreadRef, plan: ThreadUndo.ThreadUndoPlan) => {
    let cancelledOnDevice = false;
    return ThreadUndo.executeThreadUndo(
      plan,
      async (step) => {
        if (
          cancelledOnDevice &&
          !ThreadUndo.restoresAfterDeviceCancel(step, readThreadShell(target))
        ) {
          return AsyncResult.success(undefined);
        }
        switch (step.action) {
          case "unsettle": {
            const result = await unsettleChat(target, step.restoreUnsettledAt);
            cancelledOnDevice =
              result._tag === "Success" && ThreadUndo.cancelledOnDevice(result.value);
            return result;
          }
          case "unsnooze":
            return unsnoozeChat(target);
          case "pin":
            return pinChat(
              target,
              step.orderKey === undefined ? topOfPinnedRunOrderKey() : (step.orderKey ?? undefined),
            );
          case "reorderActive":
            return reorderActiveThreadMutation({
              environmentId: target.environmentId,
              input: { threadId: target.threadId, orderKey: step.orderKey },
            });
          case "snooze":
            return snoozeThreadMutation({
              environmentId: target.environmentId,
              input: { threadId: target.threadId, snoozedUntil: step.snoozedUntil },
            });
        }
      },
      (result) => result._tag === "Success",
    );
  };

  const confirmAndDeleteThread = async (
    target: ScopedThreadRef,
    knownTitle?: string,
    opts: { scope?: "tab" | "strip" } = {},
  ) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const resolved = resolveThreadTarget(target);
    const stripTabCount = opts.scope === "strip" ? readTabRefs(target, () => true).length : 1;

    if (confirmThreadDelete && localApi) {
      const title =
        resolved?.thread.title ?? knownTitle ?? readArchivedThreadShell(target)?.title ?? null;
      const confirmationResult = await settlePromise(() =>
        localApi.dialogs.confirm(
          [
            stripTabCount > 1
              ? title === null
                ? m(msg`Delete this thread and its ${{ count: stripTabCount }} chat tabs?`)
                : m(
                    msg`Delete thread "${{ title }}" and its ${{ count: stripTabCount }} chat tabs?`,
                  )
              : title === null
                ? m(msg('Delete thread "this thread"?'))
                : m(msg`Delete thread "${{ title }}"?`),
            m(msg("This permanently clears conversation history for this thread.")),
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      if (!confirmationResult.value) {
        return AsyncResult.success(undefined);
      }
    }

    return deleteThread(target, opts);
  };

  return {
    archiveThread,
    unarchiveThread,
    deleteThread,
    confirmAndDeleteThread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    setThreadAutoSettle,
    turnThreadIntoProject: (target: ScopedThreadRef) =>
      createProjectFromThread({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      }),
  };
}
