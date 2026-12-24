import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import type { AskOption } from "./askOptions.ts";
import { type AskAnswer, askOf, type AskAnswers, heldThread } from "./asks.ts";
import { AT_START, createNeedStore, needQueue, needTurn, settledBoxMode } from "./needQueue.ts";
import type { Need } from "./needsYou.ts";
import type { PendingThreadRequests } from "./threadRequests.ts";

const captainOf = (key: string | null) =>
  key && { key, captain: { name: key, face: "captain" }, thread: { source: {} } };
const outside = (key: string, captain: string | null = null) =>
  ({
    type: "outside",
    key,
    environmentId: "desk",
    source: { id: "list", label: "Decisions" },
    ask: { id: key, question: key, allowText: true },
    captain: captainOf(captain),
  }) as unknown as Need;
/** What holds a thread's run: one place in the list, whichever request it is at. */
const held = (key: string) =>
  ({
    type: "thread",
    key,
    thread: { id: key, title: key },
    ask: { type: "question", key: "question" },
    captain: null,
  }) as unknown as Need;
const asks = (question: string | null) =>
  ({
    approvals: [],
    userInputs:
      question === null
        ? []
        : [{ requestId: question, questions: [{ id: "q", question, options: [] }] }],
  }) as unknown as PendingThreadRequests;

/** The pages of an app that all read one store. */
function openApp(first: ReadonlyArray<Need>) {
  const registry = AtomRegistry.make();
  const needsYou = Atom.make(first);
  const outsideAsks = Atom.make<ReadonlyArray<{ environmentId: string }>>([
    { environmentId: "desk" },
  ]);
  const store = createNeedStore({ registry, needsYou, outsideAsks, label: "test" });
  registry.mount(store.memory);
  const send = vi.fn<(answer: AskAnswer) => Promise<boolean>>(async () => true);
  const answers: AskAnswers = {
    outside: (_need, answer) => send(answer),
    sentence: (_thread, _ask, words) => send({ words }),
    question: (_thread, _request, words) => send({ words }),
    toChat: async () => true,
  };
  let pending: PendingThreadRequests | null = null;
  return {
    send,
    list: (needs: ReadonlyArray<Need>, reads = ["desk"]) => {
      registry.set(
        outsideAsks,
        reads.map((environmentId) => ({ environmentId })),
      );
      registry.set(needsYou, needs);
    },
    hold: (question: string | null) => {
      pending = asks(question);
    },
    openPage: (captain?: string) => {
      let place = AT_START;
      const page = captain === undefined ? {} : { captain };
      return () => {
        const memory = registry.get(store.memory);
        const turn = needTurn(memory, place, page);
        place = turn.place;
        const { need } = turn;
        const asked =
          need && askOf(need, heldThread(need) ? pending : null, answers, "Has a question for you");
        return needQueue(store, memory, turn, asked, (change) => {
          place = change(place);
        });
      };
    },
  };
}

const later: AskOption = {
  value: "2",
  label: "After Thursday",
  description: "It ships a day late.",
  recommended: false,
};

it("sends a picked reply only with Send, once, and keeps one that did not arrive", async () => {
  const app = openApp([outside("ship"), outside("pay")]);
  const page = app.openPage();
  page().box!.pick(later);
  expect(page().box).toMatchObject({ words: "After Thursday", picked: later });
  expect(app.send).not.toHaveBeenCalled();

  const failing = Promise.withResolvers<boolean>();
  app.send.mockReturnValueOnce(failing.promise);
  const { box } = page();
  box!.send();
  box!.send();
  expect(app.send.mock.calls).toEqual([[{ option: later }]]);
  failing.resolve(false);
  await vi.waitFor(() =>
    expect(page().box).toMatchObject({ words: "After Thursday", canSend: true }),
  );
  expect(page().ask?.question).toBe("ship");

  // Words of one's own are no longer that reply.
  page().box!.write("After Friday");
  page().box!.send();
  await vi.waitFor(() =>
    expect(page().answered).toMatchObject([{ question: "ship", answer: "After Friday" }]),
  );
  expect(app.send).toHaveBeenLastCalledWith({ words: "After Friday" });
});

it("sends the words that came after the page was drawn", () => {
  const app = openApp([outside("ship")]);
  const { box } = app.openPage()();
  box!.write("Yes, but not today");
  box!.send();
  expect(app.send).toHaveBeenCalledWith({ words: "Yes, but not today" });
});

it("asks the next question with an empty box while the list still holds the answered one", async () => {
  const app = openApp([outside("ship"), outside("pay")]);
  const page = app.openPage();
  page().box!.write("Yes");
  page().box!.send();
  await vi.waitFor(() => expect(page().ask?.question).toBe("pay"));
  expect(page().box!.words).toBe("");
  expect(page().open.map(({ key }) => key)).toEqual(["pay"]);
  // It left the list, so the same question is a new one.
  app.list([outside("pay")]);
  app.list([outside("ship")]);
  expect(page().ask?.question).toBe("ship");
  expect(page().box).toMatchObject({ words: "", sending: false });
});

it("puts off, jumps and stays at a question while the list changes around it", () => {
  const needs = [outside("ship", "ops"), outside("pay", "money"), outside("name", "ops")];
  const app = openApp(needs);
  const ops = app.openPage("ops");
  const all = app.openPage();
  expect([all().ask?.question, ops().ask?.question]).toEqual(["ship", "ship"]);
  app.list([outside("first", "money"), ...needs]);
  expect(all().ask?.question).toBe("ship");
  // Another page goes its own way.
  ops().skip();
  expect([all().ask?.question, ops().ask?.question]).toEqual(["ship", "name"]);
  all().pick("name");
  for (const _ of ["name", "first", "ship", "pay"]) {
    all();
    all().skip();
  }
  expect(all().ask).toBeNull();
  expect(all().open).toHaveLength(4);
  all().goAgain();
  expect(all().ask?.question).toBe("first");
});

it("goes on with the answer the user began, on every page", () => {
  const app = openApp([outside("ship", "ops"), outside("name", "ops")]);
  const ops = app.openPage("ops");
  ops();
  ops().skip();
  ops().box!.write("Call it");
  const all = app.openPage();
  expect(all().ask?.question).toBe("name");
  all().box!.write("Call it Ada");
  expect(ops().box!.words).toBe("Call it Ada");
  all().pick("ship");
  expect(all().box!.words).toBe("");
});

it("keeps a question that goes away under the user's words, and sends it nowhere", () => {
  const app = openApp([outside("ship"), outside("pay")]);
  const page = app.openPage();
  page().box!.write("Only af");
  app.list([outside("pay")]);
  page().box!.write("Only after lunch");
  page().box!.send();
  expect(page()).toMatchObject({
    ask: { question: "ship", isOver: true },
    box: { words: "Only after lunch", canSend: false },
    hasNext: true,
  });
  expect(app.send).not.toHaveBeenCalled();
  page().drop();
  expect(page()).toMatchObject({ ask: { question: "pay" }, box: { words: "" } });

  // A thread's next question has the same place in the list.
  app.hold("Which colour?");
  app.list([held("thread")]);
  const next = app.openPage();
  next().box!.write("Blue");
  app.hold("Which size?");
  expect(next()).toMatchObject({ ask: { question: "Which colour?", isOver: true } });
  next().drop();
  expect(next()).toMatchObject({ ask: { question: "Which size?" }, box: { words: "" } });
});

it("keeps a half-answered question from outside while its machine is away", () => {
  const app = openApp([outside("ship"), outside("pay")]);
  const page = app.openPage();
  page().box!.write("Only af");
  app.list([], []);
  expect(page().open.map(({ key }) => key)).toEqual(["ship"]);
  expect(page().ask?.isOver).toBeUndefined();
  app.list([outside("pay")]);
  expect(page().ask).toMatchObject({ question: "ship", isOver: true });
});

it("gives a captain's box to a question only while nothing is in it", () => {
  const now = { asks: true, answerable: true, held: false, inUse: () => false };
  expect(settledBoxMode(undefined, now)).toBe("answer");
  expect(settledBoxMode(undefined, { ...now, inUse: () => true })).toBe("message");
  // Once decided, only the user or something that holds the box changes it.
  expect(settledBoxMode("message", now)).toBe("message");
  expect(settledBoxMode("answer", { ...now, held: true })).toBe("message");
  expect(settledBoxMode("answer", { ...now, asks: false })).toBeUndefined();
});
