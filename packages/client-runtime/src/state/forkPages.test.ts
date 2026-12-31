import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  cardParts,
  discordSendAddress,
  holdRow,
  letRowGo,
  pageAddress,
  pageForLink,
  pagePlace,
  readPageHeight,
  readPageThread,
  showsCards,
  threadForPageLink,
} from "./forkPages.ts";

const page = (id: string, url: string) => ({ id, label: id, url });
const mail = page("mail", "https://tools.example.com:8445/mail");
const users = page("users", "https://tools.example.com:8444/users");
const pages = [mail, users, page("archive", "https://tools.example.com:8445/mail/archive/")];

it.each([
  ["https://tools.example.com:8445/mail", { pageId: "mail" }],
  [
    "https://tools.example.com:8445/mail?thread=7#end",
    { pageId: "mail", at: "/mail?thread=7#end" },
  ],
  ["https://tools.example.com:8445/mail/archive/9", { pageId: "archive", at: "/mail/archive/9" }],
  ["https://tools.example.com:8445/mailbox", null],
  // A page that has to open in a browser may live beside one that does not.
  ["https://tools.example.com:8444/alerts", null],
  ["https://tools.example.com/mail", null],
  ["mail", null],
])("finds the page of %s", (href, found) => {
  expect(pageForLink(pages, href)).toEqual(found);
});

it.each([
  ["https://pc.example.com/pc-1/mcp%3Acrew%3A7", { environmentId: "pc-1", threadId: "mcp:crew:7" }],
  ["https://pc.example.com/pc-2/thread", null],
  ["https://pc.example.com/pc-1", null],
  ["https://pc.example.com/pc-1/thread/files", null],
  ["mailto:pc-1/thread", null],
])("finds the thread of %s", (href, found) => {
  expect(threadForPageLink([EnvironmentId.make("pc-1")], href)).toEqual(found);
});

it("keeps a place inside its page", () => {
  expect(pagePlace(mail, "/mail?thread=7")).toBe("https://tools.example.com:8445/mail?thread=7");
  for (const at of [
    undefined,
    "//evil.example.com/mail",
    "https://evil.example.com/mail",
    "/other",
  ])
    expect(pagePlace(mail, at)).toBe(mail.url);
});

it("opens a page's alerts, and no other path beside it", () => {
  const alerts = { subscribe: "/api/alerts", show: "/alerts" };
  const offering = { ...mail, alerts };
  expect(pagePlace(offering, "/alerts#7")).toBe("https://tools.example.com:8445/alerts#7");
  for (const at of ["/alerts/7", "/api/alerts", "//evil.example.com/alerts"])
    expect(pagePlace(offering, at)).toBe(mail.url);
  expect(pagePlace(mail, "/alerts#7")).toBe(mail.url);
});

const CARD = "https://tools.example.com:8445/mail/card/7";
const withCards = [users, { ...mail, cards: "/mail/card" }];
const kinds = (text: string) =>
  cardParts(withCards, text)?.map((part) => (part.kind === "link" ? part.url : part.text.trim()));

it("makes a card of an address under the prefix that stands alone in its paragraph", () => {
  expect(kinds(CARD)).toEqual([CARD]);
  expect(kinds(`<${CARD}?draft=2>`)).toEqual([`${CARD}?draft=2`]);
  expect(kinds(`The reply:\n\n${CARD}\n\nShall it go?\n\n${CARD}1`)).toEqual([
    "The reply:",
    CARD,
    "Shall it go?",
    `${CARD}1`,
  ]);
});

it.each([
  ["in a sentence", `The reply is at ${CARD}`],
  ["on a line of a paragraph", `The reply:\n${CARD}`],
  ["with a name", `[The reply](${CARD})`],
  ["in a list", `- ${CARD}`],
  ["in a list's paragraph", `- The reply\n\n  ${CARD}`],
  ["in a quote", `> ${CARD}`],
  ["in code", `\`\`\`\n\n${CARD}\n\n\`\`\``],
  ["in a fold", `<details>\n\n${CARD}\n\n</details>`],
  ["of the folder itself", "https://tools.example.com:8445/mail/card/"],
  ["beside the folder", "https://tools.example.com:8445/mail/cards/7"],
  ["that climbs out of the folder", "https://tools.example.com:8445/mail/card/../7"],
  ["of a page without cards", "https://tools.example.com:8444/users/card/7"],
  ["of another origin", "https://tools.example.com/mail/card/7"],
  ["of a host that only starts alike", "https://tools.example.com:8445.evil.example/mail/card/7"],
  ["with a name for the server", "https://me@tools.example.com:8445/mail/card/7"],
])("leaves an address %s a link", (_, text) => {
  expect(cardParts(withCards, text)).toBeNull();
});

it("keeps a text's offsets and its link definitions when it is cut at a card", () => {
  const text = `Before [a].\n\n${CARD}\n\nAfter [a].\n\n[a]: https://example.com`;
  const after = cardParts(withCards, text)!.at(-1)!;
  expect(after.kind === "text" && after.text.indexOf("After")).toBe(text.indexOf("After"));
  const before = cardParts(withCards, text)![0]!;
  expect(before.kind === "text" && before.text).toContain("[a]: https://example.com");
});

it.each([
  [
    { type: "page-height", height: 412.2 },
    { height: 413, scrolls: false },
  ],
  [
    { type: "page-height", height: 1 },
    { height: 40, scrolls: false },
  ],
  [
    { type: "page-height", height: 6_000 },
    { height: 6_000, scrolls: false },
  ],
  [
    { type: "page-height", height: 1e12 },
    { height: 6_000, scrolls: true },
  ],
  [{ type: "page-height", height: 0 }, null],
  [{ type: "page-height", height: -5 }, null],
  [{ type: "page-height", height: Number.NaN }, null],
  [{ type: "page-height", height: Number.POSITIVE_INFINITY }, null],
  [{ type: "page-height", height: "412" }, null],
  [{ type: "page-height" }, null],
  [{ type: "other", height: 412 }, null],
  ["page-height", null],
  [null, null],
])("reads the height in %j", (message, height) => {
  expect(readPageHeight(message)).toEqual(height);
});

it("shows cards only in threads whose agent the user talks with", () => {
  const lineage = {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("t"),
  };
  const own = { lineage } as Parameters<typeof showsCards>[0];
  const captain = { environmentId: EnvironmentId.make("pc-1"), threadId: ThreadId.make("ops") };
  expect(showsCards(own)).toBe(true);
  expect(showsCards({ lineage: { ...lineage, sideChat: true } })).toBe(true);
  expect(showsCards({ lineage: { ...lineage, relationshipToParent: "subagent" } })).toBe(false);
  expect(showsCards({ lineage: { ...lineage, workflowStep: true } })).toBe(false);
  expect(showsCards({ ...own, delegatedFrom: captain as never })).toBe(false);
  expect(showsCards({ ...own, crew: { captain, state: "open" } })).toBe(false);
});

it("keeps a row while any card in it still holds it", () => {
  const held = holdRow(holdRow(holdRow([], "a"), "a"), "b");
  expect(letRowGo(held, "a")).toEqual(["a", "b"]);
  expect(letRowGo(letRowGo(held, "a"), "a")).toEqual(["b"]);
  expect(letRowGo(["b"], "a")).toEqual(["b"]);
});

it("tells a page that this app sends through Discord, and where its server is asked", () => {
  const look = { appearance: "dark", theme: {} } as Parameters<typeof pageAddress>[1];
  expect(pageAddress(mail.url, look)).not.toContain("sends");
  const told = new URL(pageAddress(`${mail.url}?thread=7#end`, look, true));
  expect(told.searchParams.get("sends")).toBe("discord");
  expect(told.hash).toBe("#end");
  expect(discordSendAddress(mail)).toBeNull();
  expect(discordSendAddress({ ...mail, discordSend: "/api/discord-send/" })).toBe(
    "https://tools.example.com:8445/api/discord-send",
  );
});

it.each([
  [{ type: "page-thread", href: "https://pc.example.com/pc-1/t" }, "https://pc.example.com/pc-1/t"],
  [{ type: "page-thread", href: "" }, ""],
  [{ type: "page-thread", href: 7 }, null],
  [{ type: "page-height", href: "https://pc.example.com/pc-1/t" }, null],
  [null, null],
])("reads the thread in %j", (message, href) => {
  expect(readPageThread(message)).toBe(href);
});
