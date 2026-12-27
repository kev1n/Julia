/**
 * The user's own ticket service as an issue tracker. It answers Julia's own shapes, so this only
 * checks them. The service decides from the two caller headers who a comment is by and which
 * tickets an agent may see, so every request carries them unless the user made it.
 */
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  IssueCandidates,
  IssueCommentsPage,
  IssueCreateResult,
  IssueDetail,
  IssueSummary,
  IssueTrackerScope,
  type IssueCapabilities,
  type StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerCaller } from "@t3tools/source-control-core/server/IssueTrackerCaller";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import {
  mayBeTicketUrl,
  TICKETS_HOST,
  TICKETS_KIND,
  ticketKey,
  ticketKeyOfUrl,
  ticketServiceOrigin,
  ticketUrl,
} from "../shared/ticketLinks.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: TICKETS_KIND,
  displayName: "Tickets",
  host: TICKETS_HOST,
  scopeNoun: "desk",
  singleAccount: true,
  credential: {
    label: "API token",
    helpUrl: null,
    fields: [{ key: "address", label: "Address", placeholder: "https://tickets.example.com" }],
  },
};

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: false,
  linkedPullRequests: true,
  events: true,
  search: true,
};

const REQUEST_TIMEOUT = "30 seconds";
/** Settings and every link in a chat wait until all trackers answered who they are. */
const ABOUT_TIMEOUT = "3 seconds";

const About = Schema.Struct({
  account: TrimmedNonEmptyString,
  workspace: TrimmedNonEmptyString,
  scope: IssueTrackerScope,
  prefixes: Schema.Array(TrimmedNonEmptyString),
  linkPrefixes: Schema.Array(TrimmedNonEmptyString),
});
const Summary = Schema.Struct(Struct.omit(IssueSummary.fields, ["tracker", "host", "scope"]));
const Detail = Schema.Struct(
  Struct.omit(IssueDetail.fields, [
    "tracker",
    "host",
    "scope",
    "projectId",
    "projectTitle",
    "writable",
    "capabilities",
    "reactions",
  ]),
);
const Page = Schema.Struct({
  items: Schema.Array(Summary),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
const Link = Schema.Struct(Struct.pick(IssueSummary.fields, ["title", "url", "displayKey"]));
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: TrimmedNonEmptyString })),
);

const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  cause?: unknown,
) =>
  new IssueTrackerError({
    tracker: TICKETS_KIND,
    operation,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

interface Request {
  readonly method: "GET" | "POST" | "PATCH";
  /** Under `/api/tickets`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | ReadonlyArray<string> | undefined>>;
  readonly body?: unknown;
}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const serviceOf = (operation: string, credential: IssueTrackerCredential) => {
    const address = ticketServiceOrigin(credential.fields["address"] ?? "");
    return address === null
      ? Effect.fail(
          fail(operation, "unauthenticated", "Enter the address as http(s)://host, with its port."),
        )
      : Effect.succeed({ address, token: credential.token });
  };
  type Service = Effect.Success<ReturnType<typeof serviceOf>>;

  const stored = (operation: string) =>
    host.credentials.get(TICKETS_KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "The ticket service is not connected on this server."),
        ),
      ),
      Effect.flatMap((credential) => serviceOf(operation, credential)),
    );

  const refusal = Effect.fn("TicketsIssueTracker.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.getOrUndefined(decodeRefusal(body))?.error;
    if (response.status === 401) {
      return yield* fail(operation, "unauthenticated", "The ticket service rejected the token.");
    }
    if (response.status === 404) {
      return yield* fail(operation, "not-found", said ?? "There is no such ticket.");
    }
    return yield* fail(
      operation,
      "failed",
      said ?? `The ticket service answered with HTTP ${response.status}.`,
    );
  });

  const send = Effect.fn("TicketsIssueTracker.send")(function* <A, I>(
    operation: string,
    schema: Schema.Codec<A, I>,
    request: Request,
    given?: Service,
    timeout: Duration.Input = REQUEST_TIMEOUT,
  ): Effect.fn.Return<A, IssueTrackerError> {
    const { address, token } = given ?? (yield* stored(operation));
    const caller = yield* IssueTrackerCaller;
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "The ticket service could not be reached.", cause);
    const base = HttpClientRequest.make(request.method)(`${address}/api/tickets${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([name, value]) =>
        value === undefined
          ? []
          : [value].flat().map((each): [string, string] => [name, String(each)]),
      ),
    }).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(token),
      caller === "user"
        ? (own) => own
        : HttpClientRequest.setHeaders({
            "X-Julia-Agent": caller.agent,
            "X-Julia-Thread": caller.thread,
          }),
      request.body === undefined ? (bare) => bare : HttpClientRequest.bodyJsonUnsafe(request.body),
    );
    return yield* Effect.gen(function* () {
      const response = yield* httpClient.execute(base).pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      // Only a write that answers nothing may answer nothing.
      if (Object.is(schema, Schema.Void)) return undefined as A;
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "The ticket service sent an unexpected answer.", cause),
        ),
      );
    }).pipe(
      Effect.timeout(timeout),
      Effect.catchTags({ TimeoutError: (cause) => Effect.fail(unreachable(cause)) }),
    );
  });

  const about = (operation: string, service?: Service) =>
    send(operation, About, { method: "GET", path: "/about" }, service, ABOUT_TIMEOUT);

  /** A key goes into the path, so nothing else may. */
  const pathOf = (operation: string, named: string) => {
    const key = ticketKey(named);
    return key === null
      ? Effect.fail(fail(operation, "not-found", "There is no such ticket."))
      : Effect.succeed(`/${key}`);
  };

  // The address is what this server was told, whatever name the service knows itself by.
  const addressed = <T extends { readonly url: string }>(ticket: T, key: string) =>
    stored("address").pipe(
      Effect.map(({ address }) => ({ ...ticket, url: ticketUrl(address, key) })),
    );

  const patch = Effect.fn("TicketsIssueTracker.patch")(function* (
    operation: string,
    key: string,
    body: Readonly<Record<string, unknown>>,
  ) {
    yield* send(operation, Schema.Void, {
      method: "PATCH",
      path: yield* pathOf(operation, key),
      body,
    });
  });

  const api: StandaloneIssueTrackerApi = {
    kind: TICKETS_KIND,
    capabilities: CAPABILITIES,
    standalone: DESCRIPTOR,

    // Only compares an address this server wrote with a link that `resolveIssueUrl` accepted.
    parseIssueUrl: (url) => {
      const key = ticketKeyOfUrl(url.href, { address: url.origin, linkPrefixes: [] });
      return key === null
        ? null
        : { host: TICKETS_HOST, workspace: url.origin, scope: TICKETS_HOST, key };
    },

    resolveIssueUrl: Effect.fn("TicketsIssueTracker.resolveIssueUrl")(function* (url) {
      if (!mayBeTicketUrl(url.href)) return null;
      const credential = yield* host.credentials.get(TICKETS_KIND);
      if (Option.isNone(credential)) return null;
      const service = yield* serviceOf("resolveUrl", credential.value);
      const { linkPrefixes, scope } = yield* about("resolveUrl", service);
      const key = ticketKeyOfUrl(url.href, { address: service.address, linkPrefixes });
      return key === null
        ? null
        : { host: TICKETS_HOST, workspace: service.address, scope: scope.key, key };
    }),

    probeCredential: Effect.fn("TicketsIssueTracker.probeCredential")(function* (credential) {
      const { account, workspace, scope, prefixes, linkPrefixes } = yield* about(
        "connect",
        yield* serviceOf("connect", credential),
      );
      return { account, workspace, scopes: [scope], mentions: { prefixes, linkPrefixes } };
    }),

    getViewer: () => about("viewer").pipe(Effect.map(({ account }) => account)),

    listIssues: Effect.fn("TicketsIssueTracker.listIssues")(function* (input) {
      if (input.involvement === "mentioned") {
        return yield* fail("list", "failed", "Tickets cannot be narrowed to mentions of you.");
      }
      const viewer = input.involvement === "all" ? undefined : input.viewer;
      if (
        input.involvement === "assigned" &&
        input.assignee !== undefined &&
        input.assignee !== viewer
      ) {
        return { items: [], nextCursor: null };
      }
      const page = yield* send("list", Page, {
        method: "GET",
        path: "",
        query: {
          state: input.state,
          query: input.query,
          label: input.labels,
          assignee: input.involvement === "assigned" ? viewer : input.assignee,
          author: input.involvement === "authored" ? viewer : undefined,
          sort: input.sort,
          limit: input.limit,
          cursor: input.cursor,
        },
      });
      const { address } = yield* stored("list");
      return {
        ...page,
        items: page.items.map((item) => ({ ...item, url: ticketUrl(address, item.key) })),
      };
    }),

    getIssue: Effect.fn("TicketsIssueTracker.getIssue")(function* (input) {
      const path = yield* pathOf("read", input.key);
      const ticket = yield* send("read", Detail, { method: "GET", path });
      return yield* addressed(ticket, ticket.key);
    }),

    getIssueLink: Effect.fn("TicketsIssueTracker.getIssueLink")(function* (input) {
      const path = yield* pathOf("summary", input.key);
      const link = yield* send("summary", Link, { method: "GET", path: `${path}/summary` });
      return yield* addressed(link, path.slice(1));
    }),

    getComments: Effect.fn("TicketsIssueTracker.getComments")(function* (input) {
      const path = yield* pathOf("comments", input.key);
      return yield* send("comments", IssueCommentsPage, {
        method: "GET",
        path: `${path}/comments`,
        query: { cursor: input.cursor },
      });
    }),

    create: Effect.fn("TicketsIssueTracker.create")(function* (input) {
      const { title, body, labels, assignees } = input;
      const created = yield* send("create", IssueCreateResult, {
        method: "POST",
        path: "",
        body: { title, body, labels, assignees },
      });
      return yield* addressed(created, created.key);
    }),

    comment: Effect.fn("TicketsIssueTracker.comment")(function* (input) {
      const path = yield* pathOf("comment", input.key);
      yield* send("comment", Schema.Void, {
        method: "POST",
        path: `${path}/comments`,
        body: { body: input.body },
      });
    }),

    update: ({ key, title, body, labels, assignees }) =>
      patch("update", key, { title, body, labels, assignees }),

    setState: ({ key, state }) => patch("setState", key, { state }),

    listCandidates: ({ query }) =>
      send("candidates", IssueCandidates, {
        method: "GET",
        path: "/candidates",
        query: { query },
      }),
  };
  return api;
});
