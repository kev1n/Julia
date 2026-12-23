import { askBox } from "@t3tools/client-runtime/state/ask-drafts";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SendAnswer } from "./answerAsk";
import { useAskDrafts } from "./useAskDrafts";
import { useNeedQueue } from "./useNeedQueue";

const ask = (key: string, captain: string | null = null) =>
  ({ type: "outside", key, captain: captain && { key: captain } }) as unknown as Need;
/** What holds a thread's run: one place in the list, whichever request it is at. */
const held = (key: string, request: string) =>
  ({ type: "thread", key, captain: null, ask: { type: "question" }, request }) as unknown as Need;
const requestOf = (need: Need | null) => (need as { request?: string } | null)?.request ?? "";

/** The page's hooks as the screen joins them, with the list it is given. */
async function openPage(first: ReadonlyArray<Need>, captain?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const send = vi.fn<SendAnswer>(async () => true);
  const page = {} as {
    queue: ReturnType<typeof useNeedQueue>;
    box: ReturnType<typeof askBox>;
  };
  function Page({ needs }: { readonly needs: ReadonlyArray<Need> }) {
    const queue = useNeedQueue(needs, captain);
    const { current } = queue;
    const drafts = useAskDrafts(needs);
    const needKey = current?.key ?? "";
    const box = askBox(drafts, {
      askKey: `${needKey}:${requestOf(current)}`,
      needKey,
      question: requestOf(current) || needKey,
      send,
      onAnswered: (said) =>
        current && queue.onAnswered(current, { by: { name: "Ops", face: null }, ...said }),
    });
    useLayoutEffect(() => {
      Object.assign(page, { queue, box });
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (needs: ReadonlyArray<Need>) => act(async () => root.render(<Page needs={needs} />));
  await show(first);
  return {
    page,
    send,
    show,
    now: () => page.queue.current?.key ?? null,
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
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
  await using app = await openPage([ask("ship"), ask("pay")]);
  const { page, send } = app;
  await act(async () => page.box.pick(later));
  expect(page.box).toMatchObject({ words: "After Thursday", picked: later });
  expect(send).not.toHaveBeenCalled();

  const failing = Promise.withResolvers<boolean>();
  send.mockReturnValueOnce(failing.promise);
  await act(async () => {
    page.box.send();
    page.box.send();
  });
  expect(send.mock.calls).toEqual([[{ option: later }]]);
  await act(async () => failing.resolve(false));
  expect(app.now()).toBe("ship");
  expect(page.box).toMatchObject({ words: "After Thursday", canSend: true });

  // Words of one's own are no longer that reply.
  await act(async () => page.box.write("After Friday"));
  await act(async () => page.box.send());
  expect(send).toHaveBeenLastCalledWith({ words: "After Friday" });
  expect(page.queue.answered).toMatchObject([{ question: "ship", answer: "After Friday" }]);
});

it("asks the next question with an empty box while the list still holds the answered one", async () => {
  await using app = await openPage([ask("ship"), ask("pay")]);
  const { page } = app;
  await act(async () => page.box.write("Yes"));
  await act(async () => page.box.send());
  expect(app.now()).toBe("pay");
  expect(page.box.words).toBe("");
  expect(page.queue.open.map(({ key }) => key)).toEqual(["pay"]);

  // It left the list, so the same question is a new one.
  await app.show([ask("pay")]);
  await act(async () => page.box.write("No"));
  await app.show([ask("ship")]);
  expect(app.now()).toBe("ship");
  await app.show([ask("pay")]);
  expect(page.box.words).toBe("");
});

it("puts off, jumps and stays at a question while the list changes around it", async () => {
  await using app = await openPage(
    [ask("ship", "ops"), ask("pay", "money"), ask("name", "ops")],
    "money",
  );
  const { page } = app;
  // The captain whose chat it was opened from comes first.
  expect(app.now()).toBe("pay");
  await app.show([
    ask("first", "money"),
    ask("ship", "ops"),
    ask("pay", "money"),
    ask("name", "ops"),
  ]);
  expect(app.now()).toBe("pay");

  const skip = () => act(async () => page.queue.onSkip(page.queue.current!));
  await skip();
  expect(app.now()).toBe("first");
  await act(async () => page.queue.pick("name"));
  expect(app.now()).toBe("name");
  for (const _ of ["name", "first", "ship"]) await skip();
  expect(app.now()).toBeNull();
  expect(page.queue.open).toHaveLength(4);
  await act(async () => page.queue.goAgain());
  expect(app.now()).toBe("first");
});

it("never sends a question again while its answer is on the way", async () => {
  await using app = await openPage([ask("ship"), ask("pay")]);
  const { page, send } = app;
  const answers = { ship: Promise.withResolvers<boolean>(), pay: Promise.withResolvers<boolean>() };
  const answer = async (key: "ship" | "pay") => {
    await act(async () => page.queue.pick(key));
    await act(async () => page.box.write(`Yes to ${key}`));
    send.mockReturnValueOnce(answers[key].promise);
    await act(async () => page.box.send());
  };
  await answer("ship");
  await answer("pay");
  await answer("ship");
  expect(send).toHaveBeenCalledTimes(2);

  // One that did not arrive can be sent again, and moves nobody.
  await act(async () => page.queue.pick("pay"));
  await act(async () => answers.ship.resolve(false));
  expect(app.now()).toBe("pay");
  await act(async () => page.queue.pick("ship"));
  expect(page.box).toMatchObject({ words: "Yes to ship", canSend: true });
});

it("keeps an unfinished answer for its own question only", async () => {
  await using app = await openPage([ask("ship"), held("thread", "Which colour?")]);
  const { page } = app;
  await act(async () => page.box.write("Only after"));
  await act(async () => page.queue.pick("thread"));
  expect(page.box.words).toBe("");
  await act(async () => page.box.write("Blue"));
  await act(async () => page.queue.pick("ship"));
  expect(page.box.words).toBe("Only after");
  await act(async () => page.queue.pick("thread"));
  expect(page.box.words).toBe("Blue");
  await app.show([ask("ship"), held("thread", "Which size?")]);
  expect(page.box.words).toBe("");
});

it("repeats a thread's question as it was shown", async () => {
  await using app = await openPage([held("thread", "Which colour?")]);
  const { page, send } = app;
  const arriving = Promise.withResolvers<boolean>();
  send.mockReturnValueOnce(arriving.promise);
  await act(async () => page.box.write("Blue"));
  await act(async () => page.box.send());
  // The thread goes on before the answer's way back does.
  await app.show([held("thread", "")]);
  await act(async () => arriving.resolve(true));
  expect(page.queue.answered).toMatchObject([{ question: "Which colour?", answer: "Blue" }]);
});
