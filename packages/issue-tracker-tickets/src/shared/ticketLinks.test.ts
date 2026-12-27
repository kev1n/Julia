import { describe, expect, it } from "vite-plus/test";

import { bareTicketKeys, mayNameTicket, ticketKeyOfUrl, ticketMentions } from "./ticketLinks.ts";

const names = {
  address: "http://desk.test:4100/",
  prefixes: ["ABC", "D"],
  linkPrefixes: ["https://old.example/ABC/issues/"],
};

describe("ticketKeyOfUrl", () => {
  it.each([
    ["http://desk.test:4100/tickets/ABC-12", "ABC-12"],
    ["http://desk.test:4100/tickets/abc-12?from=mail#c1", "ABC-12"],
    ["https://old.example/ABC/issues/ABC-7#comment-3", "ABC-7"],
    ["http://desk.test/tickets/ABC-12", null],
    ["http://desk.test:4100.evil.example/tickets/ABC-12", null],
    ["https://old.example/OTHER/issues/ABC-7", null],
    ["http://desk.test:4100/tickets/ABC-12x", null],
    ["http://desk.test:4100/tickets/new", null],
  ])("reads %s as %s", (url, key) => {
    expect(ticketKeyOfUrl(url, names)).toBe(key);
  });
});

describe("bareTicketKeys", () => {
  it.each([
    ["ABC-12 blocks D-3.", ["ABC-12", "D-3"]],
    ["(ABC-12), ABC-12: “ABC-12”", ["ABC-12", "ABC-12", "ABC-12"]],
    ["UTF-8, GPT-5 and abc-12", []],
    ["XABC-12 ABC-12x ABC-0 ABC-12-fix feat/ABC-12 ABC-12.md é_ABC-12", []],
  ])("finds the keys of %s", (text, keys) => {
    expect(bareTicketKeys(text, names).map(({ key }) => key)).toEqual(keys);
  });
});

it("finds links and bare keys in plain text once each, in order", () => {
  const text = "D-3, see https://old.example/ABC/issues/ABC-7. Not https://x.test/ABC-9 but ABC-1";
  expect(ticketMentions(text, names)).toEqual([
    { index: 0, text: "D-3", key: "D-3" },
    { index: 9, text: "https://old.example/ABC/issues/ABC-7", key: "ABC-7" },
    { index: 76, text: "ABC-1", key: "ABC-1" },
  ]);
  // Asking whether there is one changes nothing about what is found next.
  expect(mayNameTicket("see also ABC-1")).toBe(true);
  expect(bareTicketKeys("ABC-1", names)).toHaveLength(1);
  expect([mayNameTicket(text), mayNameTicket("nothing here, version 1-2")]).toEqual([true, false]);
});

it.each([
  "[ticket](http://desk.test:4100/tickets/ABC-1)",
  '[ticket](http://desk.test:4100/tickets/ABC-1 "A lamp")',
  "[ticket][1]\n\n[1]: http://desk.test:4100/tickets/ABC-1",
  "<http://desk.test:4100/tickets/ABC-1>",
  "Closed http://desk.test:4100/tickets/ABC-1.",
  "Is it http://desk.test:4100/tickets/abc-1?",
  "(http://desk.test:4100/tickets/ABC-1)",
  "**https://old.example/ABC/issues/ABC-1**",
  "https://old.example/ABC/issues/ABC-1#comment-3",
  "ABC-1",
  "`ABC-1`",
  "Done: ABC-1.",
])("asks for the names of tickets when all a message has is %s", (text) => {
  expect(mayNameTicket(text)).toBe(true);
});
