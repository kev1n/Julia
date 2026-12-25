import { expect, it } from "vite-plus/test";

import { pageForLink, pagePlace } from "./forkPages.ts";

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
