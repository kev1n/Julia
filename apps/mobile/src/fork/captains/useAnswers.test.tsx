import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useAnswers } from "./useAnswers";

const asks = (...keys: string[]) => keys.map((key) => ({ key }) as Need);

it("sends an answer once and keeps the words of one that did not arrive", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  let page!: ReturnType<typeof useAnswers>;
  function Page({ needs }: { readonly needs: ReadonlyArray<Need> }) {
    const answers = useAnswers(needs);
    useLayoutEffect(() => {
      page = answers;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const show = (...keys: string[]) => act(async () => root.render(<Page needs={asks(...keys)} />));
  await show("ship", "pay");
  await act(async () => {
    page.write("ship", "Not yet");
    page.write("pay", "Yes");
    page.setReply({ key: "ship", question: "Ship it?", send: async () => true });
  });

  const failing = Promise.withResolvers<boolean>();
  const send = vi.fn(() => failing.promise);
  await act(async () => {
    page.send("ship", send);
    page.send("ship", send);
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(page.reply).toBeNull();
  expect([...page.sending]).toEqual(["ship"]);

  await act(async () => failing.resolve(false));
  expect([...page.sending]).toEqual([]);
  expect(page.drafts).toEqual({ ship: "Not yet", pay: "Yes" });

  await act(async () => page.send("ship", async () => true));
  expect([...page.sending]).toEqual(["ship"]);
  expect(page.drafts).toEqual({ pay: "Yes" });

  // Answered, so it leaves; the same sentence asked again is a new ask.
  await show("pay");
  await show("ship", "pay");
  expect([...page.sending]).toEqual([]);
  expect(page.drafts).toEqual({ pay: "Yes" });
});
