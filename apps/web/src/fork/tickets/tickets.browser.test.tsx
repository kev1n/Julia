import { createMemoryHistory } from "@tanstack/react-router";
import {
  IssueTrackerKind,
  type IssueDetail,
  type IssueDetailInput,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts/issue";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Loaded lazily; their first transform would count against a test's timeout.
import "~/components/ChatView";
import "~/components/issue/IssueDetailPanel";
import "~/components/issue/IssuesPage";
import "../captains/NeedsYouPage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { captainsScene } from "../../../test/captainsScene";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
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

const TICKETS = IssueTrackerKind.make("tickets");
const ADDRESS = "http://desk.test:4100";
// No project is bound: a ticket belongs to the service.
const CONNECTED: IssueTrackerConnectionList = {
  trackers: [
    {
      tracker: TICKETS,
      displayName: "Tickets",
      host: "tickets",
      scopeNoun: "desk",
      credential: { label: "API token", helpUrl: null },
      connected: true,
      account: "ada",
      detail: null,
      workspace: "desk",
      scopes: [{ key: "DESK", name: "Desk" }],
      mentions: { prefixes: ["ABC"], linkPrefixes: ["https://old.example/ABC/issues/"] },
      fields: { address: ADDRESS },
    },
  ],
  bindings: {},
};

const ticket = ({ projectId, scope, key }: IssueDetailInput): IssueDetail => ({
  tracker: TICKETS,
  host: "tickets",
  scope,
  key,
  displayKey: key,
  title: `Title of ${key}`,
  url: `${ADDRESS}/tickets/${key}`,
  author: { login: "ada", name: "Ada", avatarUrl: null },
  state: { category: "open", name: "In progress" },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 1,
  projectId,
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  states: [{ category: "open", name: "In progress" }],
  viewer: "ada",
  body: "Follows from ABC-40.",
  comments: [
    {
      id: "c1",
      author: null,
      body: "Same as `ABC-41`",
      createdAt: "2026-12-02T10:00:00.000Z",
      url: `${ADDRESS}/tickets/${key}#c1`,
    },
  ],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
});

const REPLY =
  "Closed ABC-1 and `ABC-2`, see [the old one](https://old.example/ABC/issues/ABC-3) and " +
  `${ADDRESS}/tickets/ABC-4. UTF-8, \`git switch ABC-5\` and XABC-6 are none.`;

/** The captains' scene, with tickets in what a thread, a captain and its crew say. */
const scene = (): ReadonlyArray<FakeThread> =>
  captainsScene().map((thread): FakeThread => {
    const say = (text: string): FakeThread => ({
      ...thread,
      items: thread.items.map((item) =>
        item.type === "assistant_message" ? { ...item, text } : item,
      ),
    });
    if (thread.id === "csv") return say(REPLY);
    if (thread.id === "ops")
      return {
        ...say("ABC-10 is ready."),
        shell: {
          ...thread.shell,
          triage: { ...thread.shell!.triage!, needs: [{ kind: "public", text: "Close ABC-11?" }] },
        },
      };
    if (thread.id === "form-fix") return { ...thread, title: "Form fix for ABC-12" };
    return thread;
  });

async function openApp(path: string, replies: Readonly<Record<string, string>> = {}) {
  await page.viewport(1600, 900);
  await using stack = new AsyncDisposableStack();
  const asked: string[] = [];
  const threads = scene().map((thread) => {
    const text = replies[thread.id];
    return text === undefined
      ? thread
      : {
          ...thread,
          items: thread.items.map((item) =>
            item.type === "assistant_message" ? { ...item, text } : item,
          ),
        };
  });
  // A linked issue is what turns issues on in the fake server.
  const [first, ...rest] = threads;
  stack.use(
    installFakeEnvironment(
      [
        first!,
        ...rest.slice(0, -1),
        {
          ...rest.at(-1)!,
          issues: [
            {
              projectId: PROJECT_ID,
              tracker: TICKETS,
              host: "tickets",
              scope: "DESK",
              key: "ABC-90",
              url: `${ADDRESS}/tickets/ABC-90`,
              source: "manual",
              linkedAt: "2026-12-01T10:00:00.000Z",
              displayKey: "ABC-90",
              title: "Linked",
            },
          ],
        },
      ],
      { acceptCommands: true },
    ),
  );
  stack.use(answerRpc(WS_METHODS.forkListOutsideAsks, () => Effect.succeed({ sources: [] })));
  stack.use(answerRpc(WS_METHODS.issueTrackersList, () => Effect.succeed(CONNECTED)));
  stack.use(
    answerRpc(WS_METHODS.issuesDetail, (input: IssueDetailInput) =>
      Effect.sync(() => {
        asked.push(input.key);
        return ticket(input);
      }),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />));
  const cleanup = stack.move();
  return { router, asked, [Symbol.asyncDispose]: () => cleanup.disposeAsync() };
}

const link = (name: string) => page.getByRole("link", { name, exact: true }).first();
const opened = (key: string) =>
  expect.element(page.getByRole("heading", { name: `Title of ${key}` })).toBeVisible();

it("opens every mention in a thread beside it", async () => {
  await using _app = await openApp(`/${ENVIRONMENT_ID}/csv`);
  for (const [name, key] of [
    ["ABC-1", "ABC-1"],
    ["ABC-2", "ABC-2"],
    ["the old one", "ABC-3"],
    [`${ADDRESS}/tickets/ABC-4`, "ABC-4"],
  ] as const) {
    await userEvent.click(link(name));
    await opened(key);
  }
  await expect.element(link("ABC-1")).toBeVisible();
  for (const none of ["UTF-8", "ABC-5", "ABC-6"]) {
    expect(link(none).elements()).toEqual([]);
  }
});

it.each([
  ["ticket", `[ticket](${ADDRESS}/tickets/ABC-1)`],
  [`${ADDRESS}/tickets/ABC-1`, `It is ${ADDRESS}/tickets/ABC-1.`],
  ["old", "[old](https://old.example/ABC/issues/ABC-1)"],
  ["ABC-1", "Closed ABC-1."],
  ["ABC-1", "`ABC-1`"],
])("opens %s when it is all a message names: %s", async (name, reply) => {
  await using _app = await openApp(`/${ENVIRONMENT_ID}/csv`, { csv: reply });
  // Before it is known to be a ticket it is an ordinary link, or none.
  await expect.element(link(name)).toHaveAttribute("data-slot", "preview-card-trigger");
  await userEvent.click(link(name));
  await opened("ABC-1");
});

it("opens the tickets a ticket names, and offers no way to the browser", async () => {
  await using _app = await openApp(`/${ENVIRONMENT_ID}/csv`);
  await userEvent.click(link("ABC-1"));
  await opened("ABC-1");
  expect(page.getByRole("link", { name: /^Open .* on Tickets$/ }).elements()).toEqual([]);
  await userEvent.click(link("ABC-40"));
  await opened("ABC-40");
  await userEvent.click(link("ABC-41"));
  await opened("ABC-41");
});

it("leaves a click with a key held to the browser", async () => {
  await using app = await openApp(`/${ENVIRONMENT_ID}/csv`);
  await expect.element(link("ABC-1")).toBeVisible();
  const element = link("ABC-1").element();
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
  // Nothing may take it; the test itself keeps the browser from leaving.
  let taken = true;
  window.addEventListener(
    "click",
    (event) => {
      taken = event.defaultPrevented;
      event.preventDefault();
    },
    { once: true },
  );
  element.dispatchEvent(click);
  expect(taken).toBe(false);
  expect(app.asked).toEqual([]);
});

it("opens tickets beside a captain's chat, from its words and from its crew", async () => {
  await using app = await openApp(`/${ENVIRONMENT_ID}/ops`);
  await userEvent.click(link("ABC-10"));
  await opened("ABC-10");
  await userEvent.click(page.getByTestId("captain-pill").getByRole("button"));
  const crew = page.getByTestId("crew-panel");
  await userEvent.click(crew.getByRole("link", { name: "ABC-12" }));
  await opened("ABC-12");
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/ops`);
});

it("opens a ticket that a question under Needs you names on the Issues page", async () => {
  await using app = await openApp("/needs-you");
  await userEvent.click(page.getByTestId("ask").getByRole("link", { name: "ABC-11" }));
  await opened("ABC-11");
  expect(app.router.state.location).toMatchObject({
    pathname: "/issues",
    search: { tracker: "tickets", scope: "DESK", key: "ABC-11" },
  });
});
