import { EventId, MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import { mSource } from "gt-react";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import "~/components/ChatView";
import { sceneThread } from "../../../test/captainsScene";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushThreadEvent,
  updateFakeThread,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { render } from "../../../test/render";
import { ThreadNow } from "../../components/chat/ThreadNow";
import { asksNowItem } from "./asksNowItem";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer of a whole-app render, as in ChatView.browser.test.tsx
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const GUIDE =
  "Publish the new guide text? Readers see how an order is routed, with the formula. I'd say yes.";
const MAIL = "Email the eight shops in the test? It has to go out before January 2. I'd say yes.";
const closing = `Needs you (public): ${GUIDE}\nNeeds you (message): ${MAIL}`;

const scene = () => ({
  ...sceneThread({
    id: "routing",
    title: "Order routing",
    ago: 3,
    items: [
      { from: "user", text: "where do i see the new wording" },
      {
        from: "agent",
        text: `It's only a draft so far. The full text is in the notes, with the question it belongs to.\n\nIt would replace the opening of the live guide.\n\n${closing}`,
      },
      { from: "crew", text: "Checks passed on #41." },
      { from: "agent", text: `The test fix passed its checks and is queued.\n\n${closing}` },
      { from: "crew", text: "#41 merged." },
      { from: "agent", text: `Both fixes are merged and deploying.\n\n${closing}` },
      { from: "crew", text: "Deployed." },
      { from: "agent", text: `Both fixes are live.\n\n${closing}` },
    ],
    shell: {
      triage: {
        urgency: "medium",
        importance: "medium",
        stage: "waiting_on_user",
        needs: [
          { kind: "public", text: GUIDE },
          { kind: "message", text: MAIL },
        ],
      },
    },
  }),
  notes: {
    about: "Pick who goes first by quality, not only by price",
    now: "Both fixes are live. Nothing is running.",
    next: ["Jan 1, 12:15 UTC: check the first counts", "Jan 2, 00:30 UTC: the test starts"],
    done: [
      "Unreliable test fixed ([#41](https://github.com/acme/web/pull/41))",
      "Guide text rewritten in your order",
    ],
    details: [
      {
        ask: MAIL,
        text: "**Subject: We're testing who goes first**\n\nHi,\n\nFrom January 2, we're testing a new rule.",
      },
    ],
    writtenAt: "2026-01-01T00:00:00.000Z",
  },
});

const QUESTION = "what do you mean about three results";
const ANSWER = `One search gives back a list, and each page in it is one result.

Checking all of them would be slow, so we pick **three** as a sample and look each one up:

1. A car dealer in Dallas: **no**
2. A band from Ohio: **no**
3. A page with almost no text: **can't tell**

If one of the three is a yes, the list passes.`;
const UPDATE = "The new alarms are merged and being installed.";

const long = Array.from({ length: 30 }, (_, line) => `Earlier line ${line}.`).join("\n\n");
const audit = () => ({
  ...sceneThread({
    id: "audit",
    title: "Audit",
    ago: 3,
    items: [
      { from: "user", text: "check the sellers" },
      { from: "agent", text: long },
      { from: "user", text: QUESTION },
      { from: "agent", text: `${ANSWER}\n\n${closing}` },
      { from: "notice", text: "#426: checks passed" },
      { from: "agent", text: `Checks passed, merging.\n\n${closing}` },
      { from: "notice", text: "#426: merged" },
      { from: "agent", text: `${UPDATE}\n\n${long}\n\n${closing}` },
    ],
    shell: scene().shell ?? {},
  }),
});

/** The tests of a file share one app, which keeps the thread list of the first. */
const threads = () => [scene(), audit()];

it("shows what a thread asks under its details, not in the chat", async () => {
  await page.viewport(1440, 900);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads(), { acceptCommands: true }));
  stack.use(answerRpc(WS_METHODS.forkListOutsideAsks, () => Effect.succeed({ sources: [] })));
  stack.use(await openApp(`/${ENVIRONMENT_ID}/routing`));
  const notes = page.getByTestId("thread-notes");
  await expect.element(notes.getByText("Publish the new guide text?")).toBeVisible();
  await expect.element(page.getByText("Both fixes are live.", { exact: true })).toBeVisible();
  expect(page.getByText(/Needs you \(/).elements()).toHaveLength(0);

  // The updates in between stand in one row, which opens.
  expect(page.getByText("Both fixes are merged and deploying.").elements()).toHaveLength(0);
  if (import.meta.env.VITE_SHOTS) await page.screenshot({ path: "./shot-wide.png" });
  await page.getByRole("button", { name: "2 background updates" }).click();
  await expect.element(page.getByText("Both fixes are merged and deploying.")).toBeVisible();

  await notes.getByRole("button", { name: "Read more" }).click();
  await expect.element(notes.getByText("From January 2, we're testing a new rule.")).toBeVisible();
  if (import.meta.env.VITE_SHOTS) await page.screenshot({ path: "./shot-open.png" });

  // Where the details do not fit beside the chat, a line leads to them.
  await page.viewport(760, 900);
  await expect.element(page.getByText("2 questions for you")).toBeVisible();
  if (import.meta.env.VITE_SHOTS) await page.screenshot({ path: "./shot-narrow.png" });
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect.element(notes.getByText("Publish the new guide text?")).toBeVisible();
  if (import.meta.env.VITE_SHOTS) await page.screenshot({ path: "./shot-popover.png" });

  // A pane without details, as a side chat, opens them in place.
  const threadRef = { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("routing") };
  const asks = asksNowItem({ count: 2, threadRef, onShow: null }, mSource);
  await using pane = await render(
    <ThreadNow attention={null} asks={asks} work={null} goal={null} />,
  );
  await pane.getByRole("button", { name: "Show" }).click();
  await expect.element(pane.getByText("Publish the new guide text?")).toBeVisible();
});

it("keeps the answer in sight while the thread works on in the background", async () => {
  await page.viewport(1440, 900);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads(), { acceptCommands: true }));
  stack.use(answerRpc(WS_METHODS.forkListOutsideAsks, () => Effect.succeed({ sources: [] })));
  stack.use(await openApp(`/${ENVIRONMENT_ID}/routing`));
  await expect
    .element(page.getByText("It would replace the opening of the live guide."))
    .toBeVisible();
  await page
    .getByRole("link", { name: /^Audit/ })
    .or(page.getByText("Audit", { exact: true }))
    .first()
    .click();

  // Back from another thread: the question on top, its answer under it, then what came since.
  const answer = page.getByText("If one of the three is a yes, the list passes.");
  await expect.element(answer).toBeInViewport();
  await expect.element(page.getByText(QUESTION)).toBeInViewport();
  await expect.element(page.getByRole("button", { name: "1 background update" })).toBeVisible();
  expect(page.getByText("#426: checks passed").elements()).toHaveLength(0);
  if (import.meta.env.VITE_SHOTS) await page.screenshot({ path: "./shot-back.png" });

  // The next one starts while the user reads at the very end, where the chat follows along.
  await page.getByRole("button", { name: "Scroll to end" }).click();
  const end = page.getByText("Earlier line 29.").last();
  await expect.element(end).toBeInViewport();
  const scroller = [...document.querySelectorAll("div")].findLast(
    (box) => box.scrollHeight > box.clientHeight + 200 && box.contains(end.element()),
  )!;
  const left = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  await vi.waitFor(() => expect(left()).toBeLessThan(2));
  const before = scroller.scrollTop;
  const thread = audit();
  const threadId = thread.id;
  const runId = RunId.make("audit-run-live");
  const last = thread.runs.at(-1)!;
  const event = (type: string, id: string, payload: object) =>
    pushThreadEvent({
      id: EventId.make(id),
      type,
      threadId,
      runId,
      occurredAt: last.requestedAt,
      payload,
    } as never);
  const live = {
    ...last,
    id: runId,
    ordinal: last.ordinal + 1,
    status: "running",
    completedAt: null,
  };
  event("run.created", "live-run", live);
  updateFakeThread("audit", () => ({
    status: "running",
    activeRunId: runId,
    latestRunId: runId,
    activityRunStatus: "running",
    activityRunStartedAt: last.requestedAt,
  }));
  const item = { ...thread.items.at(-1)!, runId };
  event("turn-item.updated", "live-notice", {
    ...item,
    id: TurnItemId.make("live-notice"),
    ordinal: thread.items.length,
    type: "notification",
    source: { kind: "monitor" },
    outcome: "completed",
    summary: "Alarms installed",
  });
  // The reply comes once the agent has begun to work on the notice.
  await vi.waitFor(() => expect(left()).toBeGreaterThan(5));
  event("turn-item.updated", "live-reply", {
    ...item,
    id: TurnItemId.make("live-reply"),
    messageId: MessageId.make("live-reply"),
    ordinal: thread.items.length + 1,
    type: "assistant_message",
    text: "Testing the alarms.\n\n".repeat(30),
    streaming: true,
    status: "running",
    completedAt: null,
  });
  await vi.waitFor(() => expect(left()).toBeGreaterThan(500));
  await expect.element(page.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  // It moves once, to show the notice and that work began, and not with the reply.
  expect(scroller.scrollTop - before).toBeLessThan(150);
});
