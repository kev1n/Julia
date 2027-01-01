/** Fork: believable captains, crews and threads for browser tests. */
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";

import { ENVIRONMENT_ID, type FakeThread } from "./fakeEnvironment";

const minutesAgo = (minutes: number) =>
  DateTime.makeUnsafe(new Date(Date.now() - minutes * 60_000).toISOString());

type Item =
  | { readonly from: "user"; readonly text: string }
  | { readonly from: "agent"; readonly text: string }
  | { readonly from: "crew"; readonly text: string }
  /** What T3 Code noticed, such as finished checks, which starts a turn. */
  | { readonly from: "notice"; readonly text: string; readonly failed?: true };

interface Scene {
  readonly id: string;
  readonly title: string;
  readonly ago: number;
  readonly items?: ReadonlyArray<Item>;
  readonly shell?: Partial<OrchestrationV2ThreadShell>;
  readonly working?: boolean;
}

const ref = (id: string) => ({ environmentId: ENVIRONMENT_ID, threadId: ThreadId.make(id) });
const link = (id: string, title: string) => formatThreadLink(ref(id), title);

export function sceneThread({ id, title, ago, items = [], shell, working }: Scene): FakeThread {
  const threadId = ThreadId.make(id);
  const at = minutesAgo(ago);
  const runIds: string[] = [];
  let turn = 0;
  const turnItems = items.map((item, ordinal): OrchestrationV2TurnItem => {
    if (item.from !== "agent") turn += 1;
    const runId = RunId.make(`${id}-run-${turn}`);
    if (!runIds.includes(runId)) runIds.push(runId);
    const base = {
      id: TurnItemId.make(`${id}-item-${ordinal}`),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
    const messageId = MessageId.make(`${id}-message-${ordinal}`);
    if (item.from === "notice")
      return {
        ...base,
        type: "notification",
        source: { kind: "monitor" },
        outcome: item.failed ? "failed" : "completed",
        summary: item.text,
      };
    return item.from === "agent"
      ? { ...base, type: "assistant_message", messageId, text: item.text, streaming: false }
      : {
          ...base,
          type: "user_message",
          messageId,
          text: item.text,
          attachments: [],
          inputIntent: "turn_start",
          createdBy: item.from === "crew" ? "agent" : "user",
          creationSource: item.from === "crew" ? "server" : "web",
        };
  });
  const lastReply = items.findLast((item) => item.from === "agent");
  const isLive = (index: number) => working === true && index === runIds.length - 1;
  const runs = runIds.map((runId, index) => ({
    id: RunId.make(runId),
    threadId,
    ordinal: index + 1,
    providerInstanceId: "codex" as never,
    modelSelection: { instanceId: "codex" as never, model: "gpt-5.4" },
    providerThreadId: null,
    userMessageId: MessageId.make(`${id}-message-0`),
    rootNodeId: null,
    activeAttemptId: null,
    status: isLive(index) ? ("running" as const) : ("completed" as const),
    requestedAt: at,
    startedAt: at,
    completedAt: isLive(index) ? null : at,
    checkpointId: null,
    contextHandoffId: null,
  }));
  return {
    id: threadId,
    title,
    runs,
    items: turnItems,
    shell: {
      createdAt: at,
      updatedAt: at,
      latestRunId: RunId.make(runIds.at(-1) ?? `${id}-run`),
      latestRunRequestedAt: at,
      latestRunStartedAt: at,
      latestRunCompletedAt: working ? null : at,
      status: working ? "running" : "completed",
      ...(working
        ? {
            activeRunId: RunId.make(runIds.at(-1) ?? `${id}-run`),
            activityRunStatus: "running" as const,
            activityRunStartedAt: at,
          }
        : {}),
      latestVisibleMessage: lastReply
        ? {
            id: MessageId.make(`${id}-last`),
            role: "assistant",
            text: lastReply.text,
            updatedAt: at,
          }
        : null,
      ...shell,
    },
  };
}

const waiting = (...asks: ReadonlyArray<readonly [kind: string, text: string]>) =>
  ({
    urgency: "high",
    importance: "medium",
    stage: "waiting_on_user",
    needs: asks.map(([kind, text]) => ({ kind, text })),
  }) as const;

const crewOf = (
  captain: string,
  job: Partial<NonNullable<OrchestrationV2ThreadShell["crew"]>> = {},
) => ({ captain: ref(captain), state: "open", ...job }) as const;

const pullRequest = (number: number) =>
  ({
    host: "github.com",
    repository: "acme/web",
    number,
    url: `https://github.com/acme/web/pull/${number}`,
    source: "manual",
    linkedAt: "2026-01-01T00:00:00.000Z",
    snapshot: null,
    stack: null,
  }) satisfies ThreadPullRequestLink;

export const OPS_ASKS = [
  "Merge acme/web#8357 (sign-up form)?",
  "Raise the nightly backup budget to $40 a month?",
] as const;

export const captainsScene = (): ReadonlyArray<FakeThread> => [
  sceneThread({
    id: "ops",
    title: "Ops",
    ago: 5,
    items: [
      {
        from: "user",
        text: "sign-up form wipes every field when the email is already taken, can you fix it",
      },
      {
        from: "agent",
        text: "Split this 3 ways: fix the sign-up form, add a regression test, and check the other forms.",
      },
      {
        from: "crew",
        text: `[Crew report: 2 threads]\n\n## ${link("form-fix", "Form fix")}: run completed, job open\n\nOpen asks:\n- (choice) Kept inputs on 409, need field errors from the API?\n- (choice) Ship it behind a flag?\n- (public) Announce it?\n\nLast reply:\n\nDone.\n\n## ${link("form-audit", "Check the other forms")}: run completed, job open\n\nLast reply:\n\nThe other nine forms keep their values. **Nothing** to change there.`,
      },
      {
        from: "agent",
        text: "[acme/web#8357](https://github.com/acme/web/pull/8357) is ready to merge. Inputs stay intact with the email error, the test passes in `SignUpForm.test.tsx`, and:\n\n- the other forms are clean\n- nothing else reads the old field map",
      },
    ],
    shell: {
      captain: {
        name: "Ops",
        face: "hard-hat",
        role: "Uptime, deploys and incidents",
        position: 0,
      },
      triage: waiting(["public", OPS_ASKS[0]], ["money", OPS_ASKS[1]]),
    },
  }),
  sceneThread({
    id: "customers",
    title: "Customers",
    ago: 21,
    items: [
      { from: "user", text: "who is still waiting on a reply?" },
      { from: "agent", text: "Three people. Two drafts are ready for you to read." },
    ],
    shell: { captain: { name: "Customers", face: "headset", role: "Replies", position: 1 } },
  }),
  sceneThread({
    id: "supply",
    title: "Supply",
    ago: 2,
    working: true,
    items: [
      { from: "user", text: "find two more vendors for maps data" },
      { from: "agent", text: "Comparing five vendors on the same forty addresses." },
    ],
    shell: { captain: { name: "Supply", face: "spyglass", role: "Vendors", position: 2 } },
  }),
  sceneThread({
    id: "growth",
    title: "Growth",
    ago: 8,
    items: [{ from: "agent", text: "Two headlines tested." }],
    shell: {
      captain: { name: "Growth", face: "gardener", role: "Posts and pages", position: 3 },
      triage: waiting(["taste", "Pick the headline for the launch post"]),
    },
  }),
  sceneThread({
    id: "secretary",
    title: "Secretary",
    ago: 64,
    items: [{ from: "agent", text: "## Today\n\nTomorrow's agenda is ready." }],
    shell: {
      captain: { name: "Secretary", face: "glasses", role: "Calendar and mail", position: 4 },
    },
  }),
  sceneThread({
    id: "form-fix",
    title: "Form fix",
    ago: 6,
    shell: {
      crew: crewOf("ops"),
      pullRequests: [pullRequest(8357)],
      triage: waiting(["choice", "Ship the form fix behind a flag?"]),
    },
  }),
  sceneThread({
    id: "form-test",
    title: "Regression test for sign-up",
    ago: 3,
    working: true,
    shell: { crew: crewOf("ops") },
  }),
  sceneThread({
    id: "form-audit",
    title: "Check the other forms",
    ago: 9,
    items: [{ from: "agent", text: "The other nine forms keep their values." }],
    shell: { crew: crewOf("ops") },
  }),
  sceneThread({
    id: "header-offset",
    title: "Header offset on small screens",
    ago: 300,
    shell: {
      crew: crewOf("ops", { state: "delivered", outcome: "Merged and checked on the live page" }),
      pullRequests: [pullRequest(8349)],
    },
  }),
  sceneThread({
    id: "vendor-test",
    title: "Test vendor B on forty addresses",
    ago: 1,
    working: true,
    shell: { crew: crewOf("supply") },
  }),
  sceneThread({
    id: "agenda",
    title: "Read tomorrow's calendar",
    ago: 2,
    working: true,
    shell: { crew: crewOf("secretary") },
  }),
  sceneThread({
    id: "csv",
    title: "Stream large CSV exports",
    ago: 12,
    items: [{ from: "agent", text: "Streams in chunks." }],
  }),
  sceneThread({
    id: "search",
    title: "Abort stale search queries",
    ago: 60,
    shell: {
      triage: waiting(["choice", "Keep the old search box for signed-out visitors?"]),
    },
  }),
  sceneThread({ id: "slugs", title: "Backfill unique org slugs", ago: 4, working: true }),
];
