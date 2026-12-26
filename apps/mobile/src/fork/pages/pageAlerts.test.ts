import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { type AlertsDevice, subscribeToPageAlerts } from "./pageAlerts";

const page = {
  id: "mail",
  label: "Mail",
  url: "https://tools.example.com/mail",
  alerts: { subscribe: "/api/alerts", show: "/alerts" },
};

function setup() {
  const notes = new Map<string, string>();
  const posts: Array<string | undefined> = [];
  const phone = { allowed: true, endpoint: "https://push.example.com/1", status: 201 };
  const device: AlertsDevice = {
    mayNotify: async () => phone.allowed,
    subscribe: async (_pageId, publicKey) => ({
      endpoint: phone.endpoint,
      p256dh: publicKey,
      auth: "auth",
    }),
    read: (key) => notes.get(key) ?? null,
    write: (key, value) => void notes.set(key, value),
  };
  const client = HttpClient.make((request) => {
    if (request.method === "GET")
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ publicKey: "k" })));
    posts.push(request.headers.origin);
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response(null, { status: phone.status })),
    );
  });
  const open = (
    tried = new Set<string>(),
    pages: Parameters<typeof subscribeToPageAlerts>[0] = [page],
  ) =>
    subscribeToPageAlerts(pages, device, tried).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
    );
  return { open, phone, posts };
}

it.effect("sends a subscription once, and again only when it changes", () =>
  Effect.gen(function* () {
    const { open, phone, posts } = setup();
    yield* open();
    expect(posts).toEqual(["https://tools.example.com"]);
    yield* open();
    expect(posts).toHaveLength(1);
    phone.endpoint = "https://push.example.com/2";
    yield* open();
    expect(posts).toHaveLength(2);
  }),
);

it.effect("tries a refused subscription again at the next start, not before", () =>
  Effect.gen(function* () {
    const { open, phone, posts } = setup();
    const run = new Set<string>();
    phone.status = 502;
    yield* open(run);
    yield* open(run);
    expect(posts).toHaveLength(1);
    phone.status = 201;
    yield* open();
    expect(posts).toHaveLength(2);
  }),
);

it.effect("sends nothing without permission or an offer, and does once allowed", () =>
  Effect.gen(function* () {
    const { open, phone, posts } = setup();
    const run = new Set<string>();
    const { alerts: _, ...plain } = page;
    yield* open(run, [plain]);
    phone.allowed = false;
    yield* open(run);
    expect(posts).toHaveLength(0);
    phone.allowed = true;
    yield* open(run);
    expect(posts).toHaveLength(1);
  }),
);
