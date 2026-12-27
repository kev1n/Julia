import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as TicketsDriver from "@t3tools/issue-tracker-tickets/server/driver";
import { TICKETS_KIND } from "@t3tools/issue-tracker-tickets/shared/ticketLinks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as IssueService from "../../issue/IssueService.ts";
import * as IssueTrackerConnections from "../../issue/IssueTrackerConnections.ts";
import * as IssueTrackerHostLive from "../../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerRegistry from "../../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { calledByUser } from "./issueCaller.ts";

const PROJECT = {
  id: "shop" as ProjectId,
  title: "Shop",
  workspaceRoot: "/shop",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
} satisfies OrchestrationProjectShell;

/** Two services that both have an ABC-1. */
const services = HttpClient.make((request) =>
  Effect.sync(() => {
    const { hostname, pathname } = new URL(request.url);
    return HttpClientResponse.fromWeb(
      request,
      Response.json(
        pathname.endsWith("/about")
          ? {
              account: "ada",
              workspace: hostname,
              scope: { key: "DESK", name: "Desk" },
              prefixes: ["ABC"],
              linkPrefixes: [],
            }
          : {
              key: "ABC-1",
              displayKey: "ABC-1",
              title: `From ${hostname}`,
              url: "ignored",
              author: null,
              state: { category: "open", name: "To do" },
              createdAt: "2026-12-01T10:00:00Z",
              updatedAt: "2026-12-02T10:00:00Z",
              closedAt: null,
              assignees: [],
              labels: [],
              commentCount: 0,
              viewer: "ada",
              viewerPermissions: {
                setState: true,
                comment: true,
                edit: true,
                labels: true,
                assignees: true,
              },
              states: [],
              body: "",
              comments: [],
              commentsCursor: null,
              events: [],
              linkedPullRequests: [],
            },
      ),
    );
  }),
);

const layer = Layer.merge(IssueService.layer, IssueTrackerConnections.layer).pipe(
  Layer.provide(
    Layer.effect(
      IssueTrackerRegistry.IssueTrackerRegistry,
      TicketsDriver.make.pipe(
        Effect.map((tickets) => IssueTrackerRegistry.fromTrackers([tickets])),
        Effect.provideService(HttpClient.HttpClient, services),
      ),
    ).pipe(Layer.provide(IssueTrackerHostLive.layer)),
  ),
  Layer.provide(IssueTrackerBindings.layer),
  Layer.provide(
    Layer.mergeAll(
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- one project is all this needs of a service with a database, an enricher and settings behind it
      Layer.mock(ProjectService.ProjectService)({
        getShell: () => Effect.succeedSome(PROJECT),
        listShells: () => Effect.succeed([PROJECT]),
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the project is no checkout
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: () => Effect.succeed(null),
      }),
    ),
  ),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-tickets-reconnect-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("has one service, whose tickets are gone once another is connected or none is", () =>
  Effect.gen(function* () {
    const issues = calledByUser(yield* IssueService.IssueService);
    const connections = calledByUser(yield* IssueTrackerConnections.IssueTrackerConnections);
    const connect = (host: string, addAccount = false) =>
      connections.connect({
        tracker: TICKETS_KIND,
        token: "secret",
        fields: { address: `http://${host}` },
        ...(addAccount ? { addAccount } : {}),
      });
    const read = issues
      .detail({
        projectId: PROJECT.id,
        tracker: TICKETS_KIND,
        host: "tickets",
        scope: "DESK",
        key: "ABC-1",
      })
      .pipe(Effect.map(({ title }) => title));

    yield* connect("old.test");
    expect(yield* read).toBe("From old.test");
    expect(yield* Effect.flip(connect("new.test", true))).toMatchObject({
      detail: "Tickets has one connection on each machine. Replace the saved one instead.",
    });
    expect((yield* connections.list).accounts).toEqual([]);

    yield* connect("new.test");
    expect(yield* read).toBe("From new.test");
    yield* connections.connect({ tracker: TICKETS_KIND, token: null });
    expect(yield* Effect.flip(read)).toMatchObject({ reason: "unauthenticated" });
  }).pipe(Effect.provide(layer)),
);
