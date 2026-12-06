import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useThreadActions } from "./useThreadActions";
import { threadEnvironment } from "../state/threads";
import { toastManager } from "../components/ui/toast";
import { useThreadUndoNotice } from "./showThreadUndoNotice";
import { announce } from "../lib/announce";

const commands = vi.hoisted(() => ({
  pin: vi.fn(),
  unpin: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  delete: vi.fn(),
  settle: vi.fn(),
  unsettle: vi.fn(),
  snooze: vi.fn(),
  unsnooze: vi.fn(),
  reorderActive: vi.fn(),
  reorderPin: vi.fn(),
}));
const router = vi.hoisted(() => {
  const listeners = new Set<(event: { action: { type: string } }) => void>();
  return {
    navigate: vi.fn(async () => {}),
    state: { location: { href: "/" }, matches: [{ params: {} as Record<string, string> }] },
    history: {
      listeners,
      subscribe: (listener: (event: { action: { type: string } }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
});
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  readEnvironmentScope: () => true,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useMemo: (create: () => unknown) => create(),
  useRef: (value: unknown) => ({ current: value }),
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => router }));
vi.mock("./useSettings", () => ({ useClientSettings: () => false }));
vi.mock("./useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => {
    router.state.location.href = "/draft/project";
  },
}));
vi.mock("../composerDraftStore", () => ({ useComposerDraftStore: () => vi.fn() }));
vi.mock("../lib/composerDraftUploads", () => ({ releaseComposerDraftUploads: vi.fn() }));
vi.mock("../terminalUiStateStore", () => ({ useTerminalUiStateStore: () => vi.fn() }));
vi.mock("../uiStateStore", () => ({ useUiStateStore: () => vi.fn() }));
vi.mock("../lib/announce", () => ({ announce: vi.fn(), cancelAnnouncement: vi.fn() }));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: vi.fn(),
  readArchivedThreadShell: () => null,
  readArchivedThreadShells: () => [],
  readArchivedProject: () => null,
  readArchivedProjects: () => [],
}));
const threadShell = vi.hoisted(() => ({
  title: "Thread",
  pinOrderKey: "a0" as string | null,
  pinnedAt: null as string | null,
  activeOrderKey: null as string | null,
  unsettledAt: null as string | null,
  snoozedUntil: null as string | null,
  projectId: "project",
  environmentId: "undo-env",
  session: null,
}));
// Archived rows have no loaded shell, so deleting one takes the unresolved path.
const shellLoaded = vi.hoisted(() => ({ current: true }));
const waitForThreadShell = vi.hoisted(() => vi.fn(async (_ref: unknown) => true));
const supportsChatStripCascade = vi.hoisted(() => ({ current: true }));
// Chats sharing one checkout, i.e. the tabs of one thread.
const tabs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSupportsChatStripCascade: () => supportsChatStripCascade.current,
  readThreadShell: (ref: { threadId: string }) =>
    shellLoaded.current ? (tabs.find((tab) => tab.id === ref.threadId) ?? threadShell) : null,
  readThreadShells: () => tabs,
  waitForThreadShell,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    switch (command) {
      case threadEnvironment.pin:
        return commands.pin;
      case threadEnvironment.unpin:
        return commands.unpin;
      case threadEnvironment.archive:
        return commands.archive;
      case threadEnvironment.unarchive:
        return commands.unarchive;
      case threadEnvironment.delete:
        return commands.delete;
      case threadEnvironment.settle:
        return commands.settle;
      case threadEnvironment.unsettle:
        return commands.unsettle;
      case threadEnvironment.snooze:
        return commands.snooze;
      case threadEnvironment.unsnooze:
        return commands.unsnooze;
      case threadEnvironment.reorderActive:
        return commands.reorderActive;
      case threadEnvironment.reorderPin:
        return commands.reorderPin;
      default:
        return vi.fn();
    }
  },
}));

const target = {
  environmentId: EnvironmentId.make("undo-env"),
  threadId: ThreadId.make("thread"),
};
function currentUndo() {
  const notice = useThreadUndoNotice.getState().notice;
  expect(notice).not.toBeNull();
  return notice!.undo;
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const command of Object.values(commands)) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  }
  router.navigate.mockClear();
  router.state.location.href = "/";
  router.state.matches[0]!.params = {};
  threadShell.pinOrderKey = "a0";
  threadShell.pinnedAt = null;
  threadShell.activeOrderKey = null;
  threadShell.unsettledAt = null;
  threadShell.snoozedUntil = null;
  shellLoaded.current = true;
  supportsChatStripCascade.current = true;
  tabs.length = 0;
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("unpin Undo", () => {
  it("restores the original snooze after restoring the pin", async () => {
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = "2030-01-01T09:00:00.000Z";
    await useThreadActions().unpinThread(target);
    vi.mocked(announce).mockClear();
    await currentUndo()();
    expect(announce).not.toHaveBeenCalledWith("Pinned 1 thread");
    expect(commands.pin).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey: "a0" },
    });
    expect(commands.snooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, snoozedUntil: threadShell.snoozedUntil },
    });
    expect(commands.pin.mock.invocationCallOrder[0]).toBeLessThan(
      commands.snooze.mock.invocationCallOrder[0]!,
    );
  });
});

describe("archive Undo", () => {
  it.each([{ name: "returns to the thread when archiving left it", leaves: false }])(
    "unarchives and $name",
    async ({ leaves }) => {
      const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      const actions = useThreadActions();
      await actions.archiveThread(target);
      expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Archived", count: 1 });
      expect(add).not.toHaveBeenCalled();
      // The unarchive reply arrives before the shell stream lists the thread again.
      let listThread!: () => void;
      waitForThreadShell.mockReturnValueOnce(
        new Promise((resolve) => {
          listThread = () => resolve(true);
        }),
      );
      const undone = currentUndo()();
      await vi.advanceTimersByTimeAsync(0);
      expect(commands.unarchive).toHaveBeenCalledExactlyOnceWith({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      expect(router.navigate).not.toHaveBeenCalled();
      if (leaves) router.state.location.href = "/settings";
      listThread();
      await undone;
      if (leaves) {
        expect(router.navigate).not.toHaveBeenCalled();
      } else {
        expect(router.navigate).toHaveBeenCalledWith(
          expect.objectContaining({
            to: "/$environmentId/$threadId",
            params: { environmentId: target.environmentId, threadId: target.threadId },
          }),
        );
      }
    },
  );
});

describe("archive navigation", () => {
  it.each([{ type: "REPLACE", destination: "/", expected: "/draft/project" }])(
    "ends at $expected after a $type to $destination while archiving",
    async (route) => {
      router.state.location.href = "/undo-env/thread";
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      let finishArchive!: () => void;
      commands.archive.mockReturnValue(
        new Promise((resolve) => {
          finishArchive = () => resolve({ _tag: "Success", value: undefined });
        }),
      );
      const archived = useThreadActions().archiveThread(target);
      router.state.location.href = route.destination;
      for (const listener of router.history.listeners) listener({ action: { type: route.type } });
      finishArchive();
      expect((await archived)._tag).toBe("Success");
      expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Archived" });
      expect(router.state.location.href).toBe(route.expected);
    },
  );
});

describe("delete navigation", () => {
  it.each([{ type: "REPLACE", by: "the app's missing-thread redirect", fallsBack: true }])(
    "falls back: $fallsBack after $by while deleting",
    async ({ type, fallsBack }) => {
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      commands.delete.mockImplementation(async () => {
        for (const listener of router.history.listeners) listener({ action: { type } });
        return { _tag: "Success", value: undefined };
      });
      expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
      expect(router.navigate).toHaveBeenCalledTimes(fallsBack ? 1 : 0);
      expect(router.history.listeners.size).toBe(0);
    },
  );
});

describe("settle and snooze Undo", () => {
  it("re-pins and re-snoozes a thread that settling had cleared", async () => {
    const snoozedUntil = "2030-01-01T09:00:00.000Z";
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = snoozedUntil;
    const actions = useThreadActions();
    await actions.settleThread(target);
    await currentUndo()();
    expect(commands.unsettle).toHaveBeenCalledOnce();
    expect(commands.pin).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orderKey: "a0" },
    });
    expect(commands.snooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, snoozedUntil },
    });
  });

  // regression: #12972 the sidebar undo notice must reverse a snooze
  it("wakes the thread from the snooze notice", async () => {
    const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const actions = useThreadActions();
    await actions.snoozeThread(target, "2100-01-01T00:00:00.000Z");
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Snoozed", count: 1 });
    expect(add).not.toHaveBeenCalled();
    await currentUndo()();
    expect(commands.unsnooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, reason: "user" },
    });
  });
});
describe("tabbed threads", () => {
  const tab = (id: string, settledOverride: "settled" | null = null) => ({
    ...threadShell,
    id,
    chatGroupId: "thread",
    environmentId: target.environmentId,
    worktreePath: "/repo/worktrees/feature",
    createdAt: `2026-10-08T10:00:0${tabs.length}Z`,
    archivedAt: null,
    lineage: { relationshipToParent: null },
    settledOverride,
  });
  const settleCalls = () =>
    commands.settle.mock.calls.map(([call]) => (call as { input: { threadId: string } }).input);
  const inputs = (command: (typeof commands)["pin"]) =>
    command.mock.calls.map(([call]) => (call as { input: unknown }).input);
  const pinned = (id: string, pinOrderKey: string) => ({
    ...tab(id),
    pinnedAt: "2026-10-08T11:00:00.000Z",
    pinOrderKey,
  });

  it("settles a strip in one server command and restores it with one Undo", async () => {
    tabs.push(tab("thread"), tab("second"), tab("already settled", "settled"));
    tabs.push({ ...tab("other checkout"), chatGroupId: "other checkout" });
    await useThreadActions().settleThread(target);
    expect(settleCalls()).toEqual([{ threadId: "thread" }]);
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Settled", count: 1 });
    await currentUndo()();
    expect(
      commands.unsettle.mock.calls.map(([call]) => (call as { input: unknown }).input),
    ).toEqual([{ threadId: "thread", reason: "user", restoreUnsettledAt: null }]);
  });

  it("un-settles the whole strip with one command from any tab", async () => {
    tabs.push(tab("thread", "settled"), tab("second", "settled"));
    await useThreadActions().unsettleThread(target);
    expect(commands.unsettle).toHaveBeenCalledTimes(1);
  });

  it("pins a strip into the dropped slot with one command", async () => {
    tabs.push(tab("thread"), pinned("second", "a5"));
    await useThreadActions().pinThread(target, { orderKey: "m" });
    expect(inputs(commands.pin)).toEqual([{ threadId: "thread", orderKey: "m" }]);
    expect(commands.reorderPin).not.toHaveBeenCalled();
  });

  it("pins a new tab into the slot its strip already holds", async () => {
    tabs.push(tab("thread"), pinned("second", "a5"));
    await useThreadActions().pinThread(target);
    expect(inputs(commands.pin)).toEqual([{ threadId: "thread", orderKey: "a5" }]);
    expect(commands.reorderPin).not.toHaveBeenCalled();
  });

  it("unpins a strip and re-pins it to its previous slot with one Undo", async () => {
    tabs.push(tab("thread"), pinned("second", "a2"));
    await useThreadActions().unpinThread(target);
    expect(inputs(commands.unpin)).toEqual([{ threadId: "thread" }]);
    await currentUndo()();
    expect(inputs(commands.pin)).toEqual([{ threadId: "thread", orderKey: "a2" }]);
  });

  it("reorders a pinned strip with one command", async () => {
    tabs.push(tab("thread"), pinned("second", "a5"));
    const result = await useThreadActions().reorderPinnedThread(target, "b");
    expect(result._tag).toBe("Success");
    expect(inputs(commands.reorderPin)).toEqual([{ threadId: "thread", orderKey: "b" }]);
  });

  it("archives every tab in a strip when scope is strip and restores them with one Undo", async () => {
    tabs.push(tab("thread"), tab("second"));
    await useThreadActions().archiveThread(target, { scope: "strip" });
    expect(inputs(commands.archive)).toEqual([{ threadId: "thread" }, { threadId: "second" }]);
    await currentUndo()();
    expect(inputs(commands.unarchive)).toEqual([{ threadId: "thread" }, { threadId: "second" }]);
  });

  it("fans out settle across unsettled tabs on older servers without chatStripCascade", async () => {
    supportsChatStripCascade.current = false;
    tabs.push(tab("thread", "settled"), tab("second"), tab("third"));
    tabs.push({ ...tab("other checkout"), chatGroupId: "other checkout" });
    await useThreadActions().settleThread(target);
    expect(settleCalls()).toEqual([{ threadId: "second" }, { threadId: "third" }]);
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Settled", count: 1 });
    await currentUndo()();
    expect(
      commands.unsettle.mock.calls.map(([call]) => (call as { input: unknown }).input),
    ).toEqual([
      { threadId: "second", reason: "user", restoreUnsettledAt: null },
      { threadId: "third", reason: "user", restoreUnsettledAt: null },
    ]);
  });

  it("fans out unsettle, pin, unpin, snooze, unsnooze, and reorder on older servers", async () => {
    supportsChatStripCascade.current = false;
    tabs.push(tab("thread", "settled"), tab("second", "settled"));
    await useThreadActions().unsettleThread(target);
    expect(inputs(commands.unsettle)).toEqual([
      { threadId: "thread", reason: "user" },
      { threadId: "second", reason: "user" },
    ]);

    tabs.length = 0;
    tabs.push(tab("thread"), pinned("second", "a5"));
    await useThreadActions().pinThread(target, { orderKey: "m" });
    expect(inputs(commands.pin)).toEqual([{ threadId: "thread", orderKey: "m" }]);
    expect(inputs(commands.reorderPin)).toEqual([{ threadId: "second", orderKey: "m" }]);

    await useThreadActions().unpinThread(target);
    expect(inputs(commands.unpin)).toEqual([{ threadId: "second" }]);

    commands.reorderPin.mockClear();
    await useThreadActions().reorderPinnedThread(target, "b");
    expect(inputs(commands.reorderPin)).toEqual([
      { threadId: "thread", orderKey: "b" },
      { threadId: "second", orderKey: "b" },
    ]);

    tabs.length = 0;
    tabs.push(tab("thread"), tab("second"));
    await useThreadActions().snoozeThread(target, "2099-01-01T09:00:00.000Z");
    expect(inputs(commands.snooze)).toEqual([
      { threadId: "thread", snoozedUntil: "2099-01-01T09:00:00.000Z" },
      { threadId: "second", snoozedUntil: "2099-01-01T09:00:00.000Z" },
    ]);
    await currentUndo()();
    expect(inputs(commands.unsnooze)).toEqual([
      { threadId: "thread", reason: "user" },
      { threadId: "second", reason: "user" },
    ]);
  });
});
