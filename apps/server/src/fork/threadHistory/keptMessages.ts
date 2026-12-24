/**
 * Fork: what a thread shows when its stored history is gone, all of it or a part. Runs and messages
 * never leave the database, so each message gets its timeline item back, and one notice says that
 * the commands and output are missing.
 */
import {
  EventId,
  type ProviderThreadId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { notificationTurnItem } from "@t3tools/provider-core/server/notification";

/** Each run owns a million timeline places (`TurnItemPositionStore`); the first million has no run. */
const RUN_PLACES = 1_000_000;

/** The notice's item id, before the thread id. */
export const KEPT_MESSAGES_NOTICE = "turn-item:kept-messages:";

export interface TimelinePlace {
  readonly turn_item_id: string;
  readonly ordinal: number;
}

/** The id the message's own item had: adapters derive both ids from one native id. */
const itemIdOf = ({ id }: OrchestrationV2ConversationMessage) =>
  id.startsWith("message:provider:")
    ? TurnItemId.make(`turn-item${id.slice("message".length)}`)
    : derive.userTurnItem({ messageId: id });

function messageItem(
  message: OrchestrationV2ConversationMessage,
  run: OrchestrationV2Run | undefined,
  ordinal: number,
): OrchestrationV2TurnItem {
  const base = {
    id: itemIdOf(message),
    threadId: message.threadId,
    runId: message.runId,
    nodeId: null,
    providerThreadId: run?.providerThreadId ?? null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: message.createdAt,
    completedAt: message.updatedAt,
    updatedAt: message.updatedAt,
    messageId: message.id,
    text: message.text,
    attachments: message.attachments,
  };
  if (message.role === "assistant") return { ...base, type: "assistant_message", streaming: false };
  const { createdAt: _createdAt, role: _role, streaming: _streaming, ...sent } = message;
  const startsRun = run === undefined || run.userMessageId === message.id;
  return notificationTurnItem(
    { ...sent, ...base, type: "user_message", inputIntent: startsRun ? "turn_start" : "steer" },
    message,
    [],
  );
}

/** The runs' provider threads, `closed`: which session each had is gone, but a fork needs the rows. */
function providerThreads(
  threadId: ThreadId,
  runs: ReadonlyArray<OrchestrationV2Run>,
  drivers: ReadonlyMap<ProviderThreadId, ProviderDriverKind>,
): ReadonlyArray<OrchestrationV2ProviderThread> {
  const threads = new Map<ProviderThreadId, OrchestrationV2ProviderThread>();
  for (const run of runs) {
    const id = run.providerThreadId;
    const driver = id === null ? undefined : drivers.get(id);
    if (id === null || driver === undefined) continue;
    const earlier = threads.get(id);
    threads.set(id, {
      id,
      driver,
      providerInstanceId: run.providerInstanceId,
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "closed",
      firstRunOrdinal: earlier?.firstRunOrdinal ?? run.ordinal,
      lastRunOrdinal: run.ordinal,
      handoffIds: [],
      forkedFrom: null,
      createdAt: earlier?.createdAt ?? run.requestedAt,
      updatedAt: run.completedAt ?? run.requestedAt,
    });
  }
  return [...threads.values()];
}

/** The events that put the kept messages back, and the places of the items that had none. */
export function keptMessageEvents(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  /** Every place the stored history remembers; empty when all of it is gone. */
  readonly places: ReadonlyArray<TimelinePlace & { readonly shown: boolean }>;
  /** The provider threads that are gone too. */
  readonly drivers: ReadonlyMap<ProviderThreadId, ProviderDriverKind>;
}): {
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly places: ReadonlyArray<TimelinePlace>;
} {
  const { thread, places } = input;
  const allGone = places.length === 0;
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  const lost = new Map(
    places.flatMap((place) => (place.shown ? [] : [[place.turn_item_id, place.ordinal]])),
  );
  const items = input.messages
    .map((message) => ({ message, run: message.runId ? runs.get(message.runId) : undefined }))
    // A message cancelled while it waited in the queue was never part of the conversation.
    .filter(({ run }) => run?.status !== "cancelled" || run.startedAt !== null)
    .filter(({ message }) => allGone || lost.has(itemIdOf(message)))
    .toSorted((left, right) => (left.run?.ordinal ?? 0) - (right.run?.ordinal ?? 0))
    .map(({ message, run }, index) => {
      const next = (run?.ordinal ?? 0) * RUN_PLACES + index + 1;
      return messageItem(message, run, lost.get(itemIdOf(message)) ?? next);
    });
  for (const item of items) lost.delete(item.id);

  // The notice closes the last visible run that lost something. A lost place without a lost message
  // is one that was reserved and never used: a cut always takes the thread's first message.
  const runAt = (ordinal: number) =>
    input.runs.find((run) => run.ordinal === Math.floor(ordinal / RUN_PLACES));
  const isVisible = (ordinal: number) => runAt(ordinal)?.status !== "rolled_back";
  const missing = (allGone ? items.map((item) => item.ordinal) : [...lost.values()]).filter(
    isVisible,
  );
  if (allGone || (items.length > 0 && missing.length > 0)) {
    const message = !allGone
      ? "Some of this thread's commands and output are gone. Its messages are still here."
      : items.length === 0
        ? "This thread's history is gone."
        : "This thread's commands and output are gone. Its messages are still here.";
    // `t3_thread_read` leaves notices out, so an agent gets the sentence as the title of the last
    // message; no client draws a message's title.
    const lastMessage = items.findLastIndex(
      (item) => "messageId" in item && isVisible(item.ordinal),
    );
    if (lastMessage >= 0) items[lastMessage] = { ...items[lastMessage]!, title: message };

    const run = runAt(missing.at(-1) ?? 0);
    const start = (run?.ordinal ?? 0) * RUN_PLACES;
    const last = [...places, ...items].reduce(
      (last, { ordinal }) => (ordinal < start + RUN_PLACES ? Math.max(last, ordinal) : last),
      start,
    );
    const at = items[lastMessage]?.updatedAt ?? thread.updatedAt;
    items.push({
      id: TurnItemId.make(`${KEPT_MESSAGES_NOTICE}${thread.id}`),
      threadId: thread.id,
      runId: run?.id ?? null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: last + 1,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      message,
    });
  }

  // `cleanup`: the records come back; the thread's activity time does not move.
  const event = (id: string) => ({
    id: EventId.make(`event:kept-messages:${id}`),
    threadId: thread.id,
    cleanup: true as const,
  });
  const known = new Set(places.map((place) => place.turn_item_id));
  return {
    events: [
      ...providerThreads(thread.id, input.runs, input.drivers).map((payload) => ({
        ...event(payload.id),
        type: "provider-thread.updated" as const,
        occurredAt: payload.updatedAt,
        payload,
      })),
      ...items.map((payload) => ({
        ...event(payload.id),
        type: "turn-item.updated" as const,
        occurredAt: payload.updatedAt,
        payload,
      })),
    ],
    places: items
      .filter((item) => !known.has(item.id))
      .map((item) => ({ turn_item_id: item.id, ordinal: item.ordinal })),
  };
}
