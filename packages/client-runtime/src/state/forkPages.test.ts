import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { pageForLink, pagePlace, threadForPageLink } from "./forkPages.ts";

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
