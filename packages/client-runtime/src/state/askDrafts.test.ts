import { expect, it } from "vite-plus/test";

import { askBox, type AskDrafts, type AskDraftStore } from "./askDrafts.ts";

/** The store as two pages share it. */
function shared() {
  let drafts: AskDrafts = {};
  const onWay = new Set<string>();
  const store = (): AskDraftStore => ({
    drafts,
    read: () => drafts,
    update: (change) => {
      drafts = change(drafts);
    },
    onWay,
  });
  return () =>
    askBox(store(), {
      askKey: "a",
      needKey: "a",
      question: "Keep it?",
      send: null,
      onAnswered: () => {},
    });
}

it("hands the words of a question that is over on once, whichever page asks", async () => {
  const box = shared();
  box().write("Only after lunch");
  const taken: string[] = [];
  let arrive = (_arrived: boolean) => {};
  const to = (words: string) => {
    taken.push(words);
    return new Promise<boolean>((resolve) => {
      arrive = resolve;
    });
  };
  const first = box().pass(to);
  expect(box().sending).toBe(true);
  expect(await box().pass(to)).toBe(false);
  arrive(false);
  expect(await first).toBe(false);
  expect(box()).toMatchObject({ words: "Only after lunch", sending: false });

  const second = box().pass(to);
  arrive(true);
  expect(await second).toBe(true);
  expect(taken).toEqual(["Only after lunch", "Only after lunch"]);
});
