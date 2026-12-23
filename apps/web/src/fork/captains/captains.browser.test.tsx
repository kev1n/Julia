import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  RuntimeRequestId,
  TurnItemId,
  WS_METHODS,
  type ForkAnswerOutsideAskInput,
  type ForkAnswerThreadAskInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Loaded lazily by their routes; their first transform would count against a test's timeout.
import "~/components/ChatView";
import "./NeedsYouPage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { forkAsks } from "./captainsState";
import { captainsScene, OPS_ASKS } from "../../../test/captainsScene";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  updateFakeThread,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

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

async function openNeedsYou({
  outside = false,
  threads = captainsScene(),
  settings = {},
}: {
  readonly outside?: boolean;
  readonly threads?: ReadonlyArray<FakeThread>;
  readonly settings?: Partial<ClientSettings>;
} = {}) {
  // Wide enough for the sidebar to stand beside the page.
  await page.viewport(1440, 900);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  if (!outside)
    stack.use(answerRpc(WS_METHODS.forkListOutsideAsks, () => Effect.succeed({ sources: [] })));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...settings,
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/needs-you"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(OPS_ASKS[0]).first()).toBeInTheDocument();
  // The tests of a file share one registry, which would keep the list of the test before.
  appAtomRegistry.refresh(forkAsks.outsideAsks({ environmentId: ENVIRONMENT_ID, input: {} }));
  const resources = stack.move();
  return { router, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

it("lists captains apart from the threads, their crew only through them and in search", async () => {
  await using app = await openNeedsYou();
  const captains = page.getByTestId("sidebar-captains");
  const names = ["Ops", "Customers", "Supply", "Growth", "Secretary"];
  await vi.waitFor(() =>
    expect(
      [...captains.element().querySelectorAll("[data-sidebar-row^='captain:']")].map((row) =>
        names.find((name) => row.textContent?.includes(name)),
      ),
    ).toEqual(names),
  );

  const list = () => document.querySelector(".sidebar-thread-list")!.textContent;
  await vi.waitFor(() => expect(list()).toContain("Stream large CSV exports"));
  expect(list()).not.toContain("Customers");
  expect(list()).not.toContain("Regression test for sign-up");

  await userEvent.type(page.getByRole("combobox", { name: "Search threads" }), "sign-up");
  const found = page.getByRole("option", { name: /Regression test for sign-up/ });
  await expect.element(found).toBeVisible();
  await userEvent.click(found);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain("/form-test"));
});

it("asks one thing at a time and leaves the others", async () => {
  await using _app = await openNeedsYou();
  const answers: ForkAnswerThreadAskInput[] = [];
  using _answer = answerRpc(WS_METHODS.forkAnswerThreadAsk, (input: ForkAnswerThreadAskInput) =>
    Effect.sync(() => {
      answers.push(input);
      updateFakeThread("ops", ({ triage }) => ({
        triage: { ...triage!, needs: triage!.needs!.filter(({ text }) => text !== input.ask.text) },
      }));
      return {};
    }),
  );
  // One question at a time, and the other only once this one is answered.
  await expect.element(page.getByText(OPS_ASKS[1])).not.toBeInTheDocument();
  await userEvent.type(page.getByRole("textbox", { name: "Your answer" }), "Merge it{Enter}");

  await expect.element(page.getByText(OPS_ASKS[1])).toBeVisible();
  // What was asked and answered stays above, as in any chat.
  await expect.element(page.getByTestId("ask").getByText("Merge it")).toBeVisible();
  expect(answers).toMatchObject([
    { threadId: "ops", ask: { kind: "public", text: OPS_ASKS[0] }, answer: "Merge it" },
  ]);
  await expect.element(page.getByRole("textbox", { name: "Your answer" })).toHaveValue("");
});

it("puts a picked reply in the box with what it leads to, and sends it with Enter", async () => {
  const answers: ForkAnswerOutsideAskInput[] = [];
  using _outside = answerRpc(WS_METHODS.forkListOutsideAsks, () =>
    Effect.succeed({
      sources: [
        {
          id: "tracker",
          label: "Tracker",
          asks: [
            {
              id: "1",
              question: "Half of the exports fail. Switch them to the new queue?",
              detail: "The old queue drops large files.",
              options: [
                { id: "yes", label: "Switch", detail: "Exports pause for a minute." },
                { id: "no", label: "Leave it" },
              ],
              allowText: true,
              captain: "Ops",
            },
          ],
        },
      ],
    }),
  );
  using _answer = answerRpc(WS_METHODS.forkAnswerOutsideAsk, (input: ForkAnswerOutsideAskInput) =>
    Effect.sync(() => {
      answers.push(input);
      return {};
    }),
  );
  await using _app = await openNeedsYou({ outside: true });
  await userEvent.click(page.getByRole("button", { name: "All questions" }));
  await userEvent.click(page.getByRole("button", { name: /Half of the exports/ }));
  await expect.element(page.getByText("Exports pause for a minute.")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Switch" }));
  await expect.element(page.getByText("Exports pause for a minute.")).toBeVisible();
  expect(answers).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(answers).toEqual([{ sourceId: "tracker", askId: "1", optionId: "yes" }]),
  );
});

it("keeps the question that is being answered when a new one comes before it", async () => {
  await using _app = await openNeedsYou();
  const box = page.getByRole("textbox", { name: "Your answer" });
  await userEvent.type(box, "Merge");
  updateFakeThread("ops", ({ triage }) => ({
    triage: { ...triage!, needs: [{ kind: "money", text: "Pay the invoice?" }, ...triage!.needs!] },
  }));
  await expect.element(page.getByTestId("sidebar-captains").getByText("4").first()).toBeVisible();
  await expect.element(box).toHaveValue("Merge");
  await expect.element(page.getByTestId("ask").getByText(OPS_ASKS[0])).toBeVisible();
});

const answerBox = () => page.getByRole("textbox", { name: "Your answer" });

async function jumpTo(question: string) {
  await userEvent.click(page.getByRole("button", { name: "All questions" }));
  await userEvent.click(page.getByRole("button", { name: question, exact: true }).last());
  await expect.element(page.getByTestId("ask").getByText(question)).toBeVisible();
}

it("never sends a question again while its answer is on the way", async () => {
  const sent: string[] = [];
  const arrived = Promise.withResolvers<object>();
  using _answer = answerRpc(WS_METHODS.forkAnswerThreadAsk, ({ ask }: ForkAnswerThreadAskInput) =>
    Effect.suspend(() => {
      sent.push(ask.text);
      return Effect.promise(() => arrived.promise);
    }),
  );
  await using _app = await openNeedsYou();
  await userEvent.type(answerBox(), "Merge it{Enter}");
  await jumpTo(OPS_ASKS[1]);
  await userEvent.type(answerBox(), "Yes{Enter}");
  await jumpTo(OPS_ASKS[0]);
  await expect.element(page.getByRole("button", { name: "Send answer" })).toBeDisabled();
  await expect.element(answerBox()).toHaveValue("Merge it");
  expect(sent).toEqual([...OPS_ASKS]);
  // Both arrive, and only then do they leave.
  arrived.resolve({});
  await expect.element(page.getByTestId("ask").getByText("Merge it")).toBeVisible();
  await expect.element(answerBox()).toHaveValue("");
});

it("keeps an unfinished answer for its own question only", async () => {
  await using _app = await openNeedsYou();
  await userEvent.type(answerBox(), "Only after");
  await jumpTo(OPS_ASKS[1]);
  await expect.element(answerBox()).toHaveValue("");
  await jumpTo(OPS_ASKS[0]);
  await expect.element(answerBox()).toHaveValue("Only after");
});

it("repeats a thread's question as it was shown", async () => {
  const requestId = RuntimeRequestId.make("colour");
  const threads = captainsScene().map((thread): FakeThread => {
    if (thread.id !== "csv") return thread;
    const item = thread.items[0]!;
    return {
      ...thread,
      items: [
        ...thread.items,
        {
          ...item,
          id: TurnItemId.make("colour"),
          ordinal: 1,
          type: "user_input_request",
          requestId,
          questions: [{ id: "colour", header: "Colour", question: "Which colour?", options: [] }],
        } as FakeThread["items"][number],
      ],
      runtimeRequests: [
        {
          id: requestId,
          nodeId: NodeId.make("colour"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId: "session" as never },
          createdAt: item.updatedAt,
          resolvedAt: null,
        },
      ],
      shell: {
        ...thread.shell,
        pendingRuntimeRequest: { id: requestId, kind: "user_input", createdAt: item.updatedAt },
      },
    };
  });
  await using _app = await openNeedsYou({ threads });
  await userEvent.click(page.getByRole("button", { name: "All questions" }));
  await userEvent.click(page.getByRole("button", { name: /Has a question for you/ }).last());
  const ask = page.getByTestId("ask");
  await expect.element(ask.getByText("Which colour?")).toBeVisible();
  await userEvent.type(answerBox(), "Blue{Enter}");
  // The next question, with the answered one above it.
  await expect.element(ask.getByText(OPS_ASKS[0])).toBeVisible();
  await expect.element(ask.getByText("Which colour?")).toBeVisible();
  await expect.element(ask.getByText("Has a question for you")).not.toBeInTheDocument();
});

it("opens the work behind a reply where tool calls are hidden", async () => {
  const threads = captainsScene().map((thread): FakeThread => {
    if (thread.id !== "ops") return thread;
    const [asked, ...rest] = thread.items;
    const ran = {
      ...asked!,
      id: TurnItemId.make("ran"),
      type: "command_execution",
      input: "cat SignUpForm.tsx",
      output: "",
      exitCode: 0,
    } as FakeThread["items"][number];
    return {
      ...thread,
      items: [asked!, ran, ...rest].map((item, ordinal) => ({ ...item, ordinal })),
    };
  });
  await using app = await openNeedsYou({ threads, settings: { toolCallVisibility: "zen" } });
  await app.router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: "ops" },
  });
  await userEvent.click(page.getByRole("button", { name: "Show the work" }));
  await expect.element(page.getByRole("button", { name: "Hide the work" })).toBeVisible();
  await expect.element(page.getByText(/SignUpForm\.tsx/).first()).toBeVisible();
});
