import { describe, expect, it } from "@effect/vitest";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import {
  calledFor,
  IssueTrackerCaller,
} from "@t3tools/source-control-core/server/IssueTrackerCaller";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as TicketsIssueTracker from "./TicketsIssueTracker.ts";

const ADDRESS = "http://desk.test:4100";
const STORED = { token: "secret", fields: { address: `${ADDRESS}/some/page` } };
const target = { cwd: "/w", host: "tickets", scope: "DESK" };

const summary = {
  key: "ABC-1",
  displayKey: "ABC-1",
  title: "A lamp is broken",
  url: "http://another-name/tickets/ABC-1",
  author: null,
  state: { category: "open", name: "To do" },
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-02T10:00:00Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
};
const about = {
  account: "user",
  workspace: "desk",
  scope: { key: "DESK", name: "Desk" },
  prefixes: ["ABC"],
  linkPrefixes: ["https://old.example/ABC/issues/"],
};

const fakeService = Effect.fn("fakeService")(function* (
  answers: Record<string, () => Response>,
  stored: typeof STORED | null = STORED,
) {
  const requests: Array<{ call: string; query: string; body: unknown; authorization?: string }> =
    [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const { pathname, origin } = new URL(request.url);
      const call = `${request.method} ${pathname.replace("/api/tickets", "")}`;
      const { body } = request;
      requests.push({
        call: origin === ADDRESS ? call : `${origin} ${call}`,
        query: request.urlParams.params.map(([name, value]) => `${name}=${value}`).join("&"),
        body: body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : null,
        ...(request.headers.authorization && { authorization: request.headers.authorization }),
      });
      return HttpClientResponse.fromWeb(
        request,
        answers[call]?.() ?? new Response(null, { status: 204 }),
      );
    }),
  );
  const tracker = yield* TicketsIssueTracker.make.pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(
      IssueTrackerHost.IssueTrackerHost,
      IssueTrackerHost.IssueTrackerHost.of({
        credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored)) },
      }),
    ),
  );
  return { requests, tracker, writes: tracker as Required<IssueTrackerApi> };
});

describe("TicketsIssueTracker", () => {
  it.effect("lists with every filter, and links tickets at the address it was given", () =>
    Effect.gen(function* () {
      const { requests, tracker } = yield* fakeService({
        "GET ": () => Response.json({ items: [summary], nextCursor: "2" }),
      });
      const page = yield* tracker.listIssues({
        ...target,
        involvement: "authored",
        viewer: "user",
        state: "open",
        limit: 20,
        query: "lamp",
        labels: ["bug", "shop"],
        assignee: "ada",
        sort: "created",
      });
      expect(page).toMatchObject({
        nextCursor: "2",
        items: [{ key: "ABC-1", url: `${ADDRESS}/tickets/ABC-1` }],
      });
      expect(requests).toEqual([
        {
          call: "GET ",
          query:
            "state=open&query=lamp&label=bug&label=shop&assignee=ada&author=user&sort=created&limit=20",
          body: null,
          authorization: "Bearer secret",
        },
      ]);
    }),
  );

  it.effect("writes only what was given", () =>
    Effect.gen(function* () {
      const { requests, writes } = yield* fakeService({});
      yield* writes.update({ ...target, key: "abc-1", labels: [] });
      yield* writes.setState({ ...target, key: "ABC-1", state: "Done" });
      yield* writes.comment({ ...target, key: "ABC-1", body: "Fixed" });
      expect(requests.map(({ call, body }) => [call, body])).toEqual([
        ["PATCH /ABC-1", { labels: [] }],
        ["PATCH /ABC-1", { state: "Done" }],
        ["POST /ABC-1/comments", { body: "Fixed" }],
      ]);
    }),
  );

  it.effect("passes the service's own words on, and asks for no key that is none", () =>
    Effect.gen(function* () {
      const { requests, tracker } = yield* fakeService({
        "GET /ABC-1": () => Response.json({ error: "ABC-1 is private." }, { status: 403 }),
        "GET /ABC-2": () => Response.json({ error: "No ticket ABC-2." }, { status: 404 }),
        "GET /ABC-3": () => new Response("", { status: 401 }),
        "GET /ABC-4": () => Response.json({ key: "ABC-4" }),
      });
      const read = (key: string) =>
        tracker.getIssue({ ...target, key }).pipe(
          Effect.flip,
          Effect.map(({ reason, detail }) => [reason, detail]),
        );
      expect(yield* read("ABC-1")).toEqual(["failed", "ABC-1 is private."]);
      expect(yield* read("ABC-2")).toEqual(["not-found", "No ticket ABC-2."]);
      expect(yield* read("ABC-3")).toEqual([
        "unauthenticated",
        "The ticket service rejected the token.",
      ]);
      expect(yield* read("ABC-4")).toEqual([
        "failed",
        "The ticket service sent an unexpected answer.",
      ]);
      expect((yield* read("../about"))[0]).toBe("not-found");
      expect(requests).toHaveLength(4);
    }),
  );

  it.effect("knows its own links from the saved address and the service's link prefixes", () =>
    Effect.gen(function* () {
      const { requests, tracker } = yield* fakeService({
        "GET /about": () => Response.json(about),
      });
      const resolve = (url: string) => tracker.resolveIssueUrl!(new URL(url));
      const own = { host: "tickets", workspace: ADDRESS, scope: "DESK", key: "ABC-1" };
      expect(yield* resolve(`${ADDRESS}/tickets/ABC-1`)).toEqual(own);
      expect(yield* resolve("https://old.example/ABC/issues/ABC-1")).toEqual(own);
      expect(yield* resolve("https://other.example/tickets/ABC-1")).toBeNull();
      const asked = requests.length;
      expect(yield* resolve("https://other.example/pull/1")).toBeNull();
      expect(requests).toHaveLength(asked);

      const unconnected = yield* fakeService({}, null);
      expect(
        yield* unconnected.tracker.resolveIssueUrl!(new URL(`${ADDRESS}/tickets/ABC-1`)),
      ).toBeNull();
    }),
  );

  it.effect(
    "offers the one scope and the names a chat links, and refuses an address that is none",
    () =>
      Effect.gen(function* () {
        const { tracker } = yield* fakeService({ "GET /about": () => Response.json(about) });
        expect(yield* tracker.probeCredential(STORED)).toEqual({
          account: "user",
          workspace: "desk",
          scopes: [about.scope],
          mentions: { prefixes: about.prefixes, linkPrefixes: about.linkPrefixes },
        });
        const refused = yield* tracker
          .probeCredential({ token: "secret", fields: { address: "desk" } })
          .pipe(Effect.flip);
        expect(refused.reason).toBe("unauthenticated");
      }),
  );
});

it.effect(
  "gives up on a service that does not answer long before the other trackers' links wait",
  () =>
    Effect.gen(function* () {
      const tracker = yield* TicketsIssueTracker.make.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.never),
        ),
        Effect.provideService(
          IssueTrackerHost.IssueTrackerHost,
          IssueTrackerHost.IssueTrackerHost.of({
            credentials: { get: () => Effect.succeedSome(STORED) },
          }),
        ),
      );
      const probe = yield* tracker
        .probeCredential(STORED)
        .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("4 seconds");
      expect(probe.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(probe)).detail).toBe("The ticket service could not be reached.");
    }),
);

it.effect("calledFor names the caller on effects and functions alike", () =>
  Effect.gen(function* () {
    const who = Effect.service(IssueTrackerCaller);
    const service = { who, ask: (_: string) => who };
    const user = calledFor(service, Effect.succeed("user" as const));
    expect(yield* Effect.all([user.who, user.ask("x"), service.who])).toEqual([
      "user",
      "user",
      { agent: "unknown", thread: "unknown" },
    ]);
  }),
);
