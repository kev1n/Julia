import {
  buildThreadListRowItems as buildSharedThreadListRowItems,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadListRowsAreEqual as sharedThreadListRowsAreEqual,
  type ThreadListLayout,
  type ThreadListRowItem as SharedThreadListRowItem,
  type ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import {
  resolveSnoozePresets,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { ThreadTriageGroup } from "@t3tools/client-runtime/state/thread-triage-order";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { mSource, msg, part as gtPart, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { stageCollapseKey, withStageHeadings } from "../../fork/threadListStages";

export {
  buildThreadListItems,
  getThreadListOrderedSection,
} from "@t3tools/client-runtime/state/thread-list";

/** Fork: a stage's heading in the open threads (fork/threadListStages.ts). */
export interface ThreadListStageListItem {
  readonly type: "list-stage";
  readonly key: string;
  readonly stage: ThreadTriageGroup;
  /** Its project and stage, for collapsing; from its first row when absent (fork/threadListStages.ts). */
  readonly collapseKey?: string;
  readonly expanded?: boolean;
}

export type ThreadListRowItem = SharedThreadListRowItem<PendingNewTask> | ThreadListStageListItem;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-thread" ||
    value.type === "list-stage" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-settled-shelf"
  );
}

/** Fork: the shared rows with a heading before each open stage's first row. */
export function buildThreadListRowItems(
  input: Parameters<typeof buildSharedThreadListRowItems<PendingNewTask>>[0] & {
    readonly stageHeadings?: ThreadListLayout["stageHeadings"];
  },
): ThreadListRowItem[] {
  const rows: ThreadListRowItem[] = buildSharedThreadListRowItems(input);
  const headingByRowKey = new Map<string, ThreadListRowItem>(
    (input.stageHeadings ?? []).flatMap((heading) => {
      const thread = input.items[heading.index]?.thread;
      if (!thread) return [];
      const stageRow: ThreadListStageListItem = {
        type: "list-stage",
        key: `list-stage:${heading.folderKey ?? ""}:${heading.stage}`,
        stage: heading.stage,
        ...(heading.folderKey === undefined
          ? {}
          : { collapseKey: stageCollapseKey(`active:${heading.folderKey}`, heading.stage) }),
      };
      return [[`list-thread:${thread.environmentId}:${thread.id}`, stageRow] as const];
    }),
  );
  return withStageHeadings(rows, headingByRowKey);
}

export function threadListRowsAreEqual(
  previous: ThreadListRowItem,
  item: ThreadListRowItem,
): boolean {
  if (previous.type === "list-stage" || item.type === "list-stage") {
    return (
      previous.type === "list-stage" &&
      item.type === "list-stage" &&
      previous.stage === item.stage &&
      previous.collapseKey === item.collapseKey &&
      previous.expanded === item.expanded
    );
  }
  return sharedThreadListRowsAreEqual(previous, item);
}

export function resolveThreadListSnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  const bySettings = new Map<
    ReadonlyArray<SnoozePresetSetting> | undefined,
    ReadonlyArray<SnoozePreset>
  >();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      let presets = bySettings.get(settings);
      if (!presets) {
        presets = resolveSnoozePresets(date, settings ? { presets: settings } : {}, resolve);
        bySettings.set(settings, presets);
      }
      return [environmentId, presets];
    }),
  );
}

export function threadListShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListRowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: ThreadListVariant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
  ]
    .filter(Boolean)
    .join(", ");
}
