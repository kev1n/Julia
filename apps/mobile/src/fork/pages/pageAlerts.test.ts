import { expect, it } from "@effect/vitest";
import { pagePlace } from "@t3tools/client-runtime/state/fork-pages";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { type AlertsDevice, makePageAlerts } from "./pageAlerts";

const page = {
  id: "mail",
  label: "Mail",
  url: "https://tools.example.com/mail",
  alerts: { subscribe: "/api/alerts", show: "/alerts" },
};
const pages = [page];

function setup() {
  const asked: Array<Parameters<AlertsDevice["subscribe"]>> = [];
  const phone = {
    allowed: true,
    answer: `{"publicKey":"k","phones":["aa"]}`,
    failure: null as { readonly code: string } | null,
  };
  const check = makePageAlerts({
    scheme: "app",
    mayNotify: async () => phone.allowed,
    offer: async () => phone.answer,
    subscribe: async (...args) => {
      asked.push(args);
      if (phone.failure !== null) throw phone.failure;
    },
  });
  return { asked, check, phone };
}

it.effect("asks nothing without permission or an offer, and does once allowed", () =>
  Effect.gen(function* () {
    const { asked, check, phone } = setup();
    const { alerts: _, ...plain } = page;
    yield* check([plain], "online");
    phone.allowed = false;
    yield* check(pages, "online");
    expect(asked).toHaveLength(0);
    phone.allowed = true;
    yield* check(pages, "online");
    expect(asked).toHaveLength(1);
  }),
);

it.effect("checks a kept subscription again after some minutes, with the phones it hears of", () =>
  Effect.gen(function* () {
    const { asked, check, phone } = setup();
    yield* check(pages, "online");
    yield* check(pages, "online");
    expect(asked.map(([, , phones]) => phones)).toEqual([["aa"]]);
    phone.answer = `{"publicKey":"k"}`;
    yield* TestClock.adjust("5 minutes");
    yield* check(pages, "online");
    expect(asked.map(([, , phones]) => phones)).toEqual([["aa"], null]);
  }),
);

it.effect("tries a failure again after a minute, or at once when the connection returns", () =>
  Effect.gen(function* () {
    const { asked, check, phone } = setup();
    phone.failure = { code: "ERR_PAGE_ALERTS" };
    yield* check(pages, "online");
    yield* check(pages, "online");
    expect(asked).toHaveLength(1);
    yield* TestClock.adjust("1 minute");
    yield* check(pages, "online");
    expect(asked).toHaveLength(2);
    yield* check(pages, "offline");
    expect(asked).toHaveLength(2);
    phone.failure = null;
    yield* check(pages, "online");
    expect(asked).toHaveLength(3);
  }),
);

it.effect("does not try again what will never work", () =>
  Effect.gen(function* () {
    const { asked, check, phone } = setup();
    phone.failure = { code: "ERR_PAGE_ALERTS_FINAL" };
    yield* check(pages, "online");
    yield* check(pages, "offline");
    yield* TestClock.adjust("1 day");
    yield* check(pages, "online");
    expect(asked).toHaveLength(1);
  }),
);

it.effect("links an alert to its own origin, not to another page that took over the id", () =>
  Effect.gen(function* () {
    const { asked, check } = setup();
    yield* check(pages, "online");
    const [address, , , link] = asked[0]!;
    expect(address).toBe("https://tools.example.com/api/alerts");
    const at = `${new URL(link).searchParams.get("at")}secret`;
    expect(pagePlace(page, at)).toBe("https://tools.example.com/alerts#secret");
    const other = { ...page, url: "https://other.example.com/mail" };
    expect(pagePlace(other, at)).toBe(other.url);
  }),
);
