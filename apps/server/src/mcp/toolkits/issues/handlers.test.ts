import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  IssueTrackerKind,
  type IssueDetail,
  type IssueTrackerProjectBinding,
  type ThreadIssueLink,
} from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TicketsDriver from "@t3tools/issue-tracker-tickets/server/driver";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { calledByUser } from "../../../fork/tickets/issueCaller.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_ID = RunId.make("run-1");
const GITHUB = IssueTrackerKind.make("github");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/t3tools/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:T3Tools/T3Code.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "T3Tools/T3Code",
    owner: "T3Tools",
    name: "T3Code",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const detail: IssueDetail = {
  tracker: GITHUB,
  host: "github.com",
  scope: "t3tools/t3code",
  key: "7",
  displayKey: "#7",
  title: "Seven",
  url: "https://github.com/T3Tools/T3Code/issues/7",
  author: null,
  state: { category: "open", name: "open" },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: PROJECT_ID,
  projectTitle: "Project",
  writable: true,
  capabilities: {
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
  },
  states: [],
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

const defaultIssueOverrides: Partial<IssueService.IssueService["Service"]> = {
  detail: () => Effect.succeed(detail),
  linkMetadata: () => Effect.succeed(detail),
  projectScope: (projectId) =>
    Effect.succeed({
      projectId,
      tracker: GITHUB,
      host: "github.com",
      scope: "t3tools/t3code",
    }),
  resolveUrl: (url) =>
    Effect.succeed({
      projectId: PROJECT_ID,
      tracker: GITHUB,
      host: "github.com",
      scope: "t3tools/t3code",
      key: url.split("/").at(-1)!,
      writable: true,
    }),
};

interface HarnessOptions {
  readonly issues?: ReadonlyArray<ThreadIssueLink>;
  readonly trackers?: ReadonlyArray<StandaloneIssueTrackerApi>;
  readonly binding?: IssueTrackerProjectBinding;
  readonly issueOverrides?: Partial<IssueService.IssueService["Service"]> | null;
  /** What the calling agent runs on. */
  readonly driver?: string;
}

const makeHarness = Effect.fn("makeIssuesToolkitHarness")(function* (options: HarnessOptions = {}) {
  const links = yield* Ref.make<ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>>([]);
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-issues-",
    name: "mcp-issues",
    environmentDescriptor: {
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:issues"),
        aggregateKind: "project",
        aggregateId: PROJECT_ID,
        occurredAt: project.createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: PROJECT_ID,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        },
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const shell = {
        ...liveThreadShell(THREAD_ID),
        projectId: PROJECT_ID,
      };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("seed:thread:issues"),
          type: "thread.created",
          threadId: THREAD_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:issues"),
          type: "run.created",
          threadId: THREAD_ID,
          runId: RUN_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: {
            id: RUN_ID,
            threadId: THREAD_ID,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("msg:issues:1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: DateTime.makeUnsafe(0),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ];
      yield* eventSink.write({ events });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      for (const [index, issue] of (options.issues ?? []).entries()) {
        yield* orchestrator.dispatch({
          type: "thread.issue.link",
          commandId: CommandId.make(`seed:issue-link:${index}`),
          threadId: THREAD_ID,
          tracker: issue.tracker,
          host: issue.host,
          scope: issue.scope,
          key: issue.key,
          projectId: issue.projectId,
          url: issue.url,
          displayKey: issue.displayKey,
          title: issue.title,
          source: issue.source,
        });
      }
      if (options.binding !== undefined) {
        const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
        yield* bindings.set({
          projectId: PROJECT_ID,
          binding: options.binding,
          updatedAt: project.updatedAt,
        });
      }
    }),
  );

  const layerBindings = IssueTrackerBindings.layer.pipe(Layer.provideMerge(layerBase));
  const layerSupport = layerSeed.pipe(Layer.provideMerge(layerBindings));
  const layerProjects = Layer.merge(
    layerSupport,
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (real) =>
        ProjectService.ProjectService.of({
          ...real,
          getShell: (id) =>
            Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
          listShells: () => Effect.succeed([project]),
        }),
      ),
    ).pipe(Layer.provide(layerSupport)),
  );
  const layerRealIssueService = IssueService.layer.pipe(
    Layer.provide(
      Layer.succeed(
        IssueTrackerRegistry.IssueTrackerRegistry,
        IssueTrackerRegistry.fromTrackers(options.trackers ?? []),
      ),
    ),
    Layer.provideMerge(layerProjects),
  );
  const overrides =
    options.issueOverrides === null ? undefined : (options.issueOverrides ?? defaultIssueOverrides);
  const layerIssueService =
    overrides === undefined
      ? layerRealIssueService
      : Layer.merge(
          layerRealIssueService,
          Layer.effect(
            IssueService.IssueService,
            Effect.map(IssueService.IssueService, (real) =>
              IssueService.IssueService.of({ ...real, ...overrides }),
            ),
          ).pipe(Layer.provide(layerRealIssueService)),
        );
  const layerThreadIssues = Layer.effect(
    ThreadIssueService.ThreadIssueService,
    Effect.map(ThreadIssueService.ThreadIssueService, (real) =>
      ThreadIssueService.ThreadIssueService.of({
        ...real,
        link: (input) =>
          Ref.update(links, (recorded) => [...recorded, input]).pipe(
            Effect.andThen(real.link(input)),
          ),
      }),
    ),
  ).pipe(Layer.provide(ThreadIssueService.layer), Layer.provideMerge(layerIssueService));

  const built = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
      Layer.provideMerge(layerThreadIssues),
    ),
  );
  const toolkit = yield* IssuesToolkit.pipe(Effect.provideContext(built));
  const threadIssues = yield* ThreadIssueService.ThreadIssueService.pipe(
    Effect.provideContext(built),
  );
  const issues = yield* IssueService.IssueService.pipe(Effect.provideContext(built));
  const caller = (scope: McpInvocationContext.McpInvocationScope) =>
    options.driver === undefined || scope.thread === undefined
      ? scope
      : { ...scope, thread: { ...scope.thread, driver: options.driver } };
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues"],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provideService(
        McpInvocationContext.McpInvocationContext,
        caller(invocation(capabilities)),
      ),
      Effect.provideContext(built),
    );
  return { links, call, threadIssues, issues };
});

const LINEAR = IssueTrackerKind.make("linear");

const makeLinearTracker = (
  overrides: Partial<StandaloneIssueTrackerApi>,
): StandaloneIssueTrackerApi => ({
  kind: LINEAR,
  capabilities: detail.capabilities,
  standalone: {
    tracker: LINEAR,
    displayName: "Linear",
    host: "linear.app",
    scopeNoun: "team",
    credential: { label: "Personal API key", helpUrl: null },
  },
  parseIssueUrl: () => null,
  probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
  getViewer: () => Effect.succeed("user"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
  getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
  getIssue: () => Effect.die("unused"),
  ...overrides,
});

describe("issue toolkit handlers", () => {
  it.effect("returns a Linear issue by URL with one issue read left before the rate limit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const url = "https://linear.app/acme/issue/ENG-7/seven";
        const readsLeft = yield* Ref.make(1);
        const linear = makeLinearTracker({
          parseIssueUrl: (link) =>
            link.href === url
              ? { host: "linear.app", workspace: "acme", scope: "ENG", key: "ENG-7" }
              : null,
          getIssue: ({ key }) =>
            Ref.getAndUpdate(readsLeft, (left) => left - 1).pipe(
              Effect.flatMap((left) =>
                left > 0
                  ? Effect.succeed({
                      ...detail,
                      reactions: [],
                      key,
                      url,
                      displayKey: key,
                      body: "Repro steps",
                    })
                  : Effect.fail(
                      new IssueTrackerError({
                        tracker: LINEAR,
                        operation: "getIssue",
                        reason: "rate-limited",
                        detail: "Linear's rate limit was reached.",
                      }),
                    ),
              ),
            ),
        });
        const harness = yield* makeHarness({
          trackers: [linear],
          binding: { tracker: LINEAR, scope: "ENG" },
          issueOverrides: null,
        });
        const result = yield* harness.call("read_issue", { url }).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Success",
          success: { url, displayKey: "ENG-7", title: "Seven", body: "Repro steps" },
        });
      }),
    ),
  );

  it.effect("files an issue in the bound Linear team an agent names", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const filedIn = yield* Ref.make<ReadonlyArray<string>>([]);
        const linear = makeLinearTracker({
          create: ({ scope }) =>
            Ref.update(filedIn, (teams) => [...teams, scope]).pipe(
              Effect.as({
                key: `${scope}-1`,
                url: `https://linear.app/acme/issue/${scope}-1`,
                displayKey: `${scope}-1`,
              }),
            ),
        });
        const harness = yield* makeHarness({
          trackers: [linear],
          binding: { tracker: LINEAR, scope: "ENG", additionalScopes: ["OPS"] },
          issueOverrides: null,
        });

        expect(
          yield* harness.call("create_issue", { title: "Backup ran twice", scope: "ops" }),
        ).toMatchObject({ tracker: LINEAR, scope: "OPS", key: "OPS-1" });
        expect(yield* harness.call("create_issue", { title: "Label typo" })).toMatchObject({
          scope: "ENG",
          key: "ENG-1",
        });
        const unbound = yield* harness
          .call("create_issue", { title: "Flaky test", scope: "QA" })
          .pipe(Effect.flip);
        expect(unbound).toMatchObject({ _tag: "IssueOperationError", reason: "not-found" });
        expect(unbound.message).toContain("Use one of: ENG, OPS.");
        expect(yield* Ref.get(filedIn)).toEqual(["OPS", "ENG"]);
      }),
    ),
  );

  it.effect("refuses a credential without the issues capability", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const error = yield* harness
          .call("list_thread_issues", {}, ["pull-requests"])
          .pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "McpCapabilityUnavailableError",
          capability: "issues",
        });
        // Naming the project or the issue outright must not skip the check.
        const refused = { _tag: "McpCapabilityUnavailableError", capability: "issues" };
        expect(
          yield* harness
            .call("list_issues", { projectId: PROJECT_ID }, ["pull-requests"])
            .pipe(Effect.flip),
        ).toMatchObject(refused);
        expect(
          yield* harness
            .call("read_issue", { projectId: PROJECT_ID, key: "7" }, ["pull-requests"])
            .pipe(Effect.flip),
        ).toMatchObject(refused);
        expect(
          yield* harness
            .call("read_issue", { projectId: PROJECT_ID, url: detail.url }, ["pull-requests"])
            .pipe(Effect.flip),
        ).toMatchObject(refused);
      }),
    ),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const result = yield* harness.call("link_issue", {
          url: "https://github.com/T3Tools/T3Code/issues/7",
        });
        expect(result).toEqual({
          projectId: PROJECT_ID,
          tracker: "github",
          host: "github.com",
          scope: "t3tools/t3code",
          key: "7",
          url: "https://github.com/T3Tools/T3Code/issues/7",
          alreadyLinked: false,
        });
        expect(yield* Ref.get(harness.links)).toEqual([
          {
            threadId: THREAD_ID,
            ref: {
              projectId: PROJECT_ID,
              tracker: "github",
              host: "github.com",
              scope: "t3tools/t3code",
              key: "7",
            },
            url: "https://github.com/T3Tools/T3Code/issues/7",
            displayKey: detail.displayKey,
            title: detail.title,
            source: "agent",
          },
        ]);
      }),
    ),
  );

  it.effect("reads but refuses to link an issue another project only lends its tracker for", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const lent = { ...detail, projectId: ProjectId.make("other"), writable: false };
        const harness = yield* makeHarness({
          issueOverrides: {
            detail: () => Effect.succeed(lent),
            linkMetadata: () => Effect.succeed(lent),
            resolveUrl: (url) =>
              Effect.succeed({
                projectId: ProjectId.make("other"),
                tracker: GITHUB,
                host: "github.com",
                scope: "acme/api",
                key: url.split("/").at(-1)!,
                writable: false,
              }),
          },
        });
        const url = "https://github.com/acme/api/issues/5";
        expect(yield* harness.call("read_issue", { url })).toMatchObject({ key: "5" });
        for (const params of [{ url }, { url, projectId: PROJECT_ID }]) {
          expect(yield* harness.call("link_issue", params).pipe(Effect.flip)).toMatchObject({
            _tag: "IssueOperationError",
            operation: "link",
          });
        }
        expect(yield* Ref.get(harness.links)).toEqual([]);
      }),
    ),
  );

  it.effect("lists linked issues as named when linked and unlinks by display key", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          issues: [
            {
              tracker: GITHUB,
              host: "github.com",
              scope: "t3tools/t3code",
              key: "7",
              projectId: PROJECT_ID,
              url: detail.url,
              source: "manual",
              linkedAt: "2026-08-10T00:00:00.000Z",
              displayKey: "#7",
              title: "Seven",
            },
          ],
        });
        const result = yield* harness.call("list_thread_issues", {});
        expect(result.issues).toMatchObject([{ key: "7", title: "Seven", displayKey: "#7" }]);
        const unlinked = yield* harness.call("unlink_issue", { key: "#7" });
        expect(unlinked).toMatchObject({ key: "7", wasLinked: true });
      }),
    ),
  );

  describe.each([
    ["links a Linear issue by canonical key so linkedThreads and URL calls match", "ENG-7"],
    ["links a Linear issue by lowercase key so linkedThreads and URL calls match", "eng-7"],
  ] as const)("%s", (title, key) => {
    it.effect(title, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const url = "https://linear.app/acme/issue/ENG-7/seven";
          const linear = makeLinearTracker({
            parseIssueUrl: (link) =>
              link.href === url
                ? { host: "linear.app", workspace: "acme", scope: "ENG", key: "ENG-7" }
                : null,
            getIssue: ({ key: requested }) => {
              const canonical = requested.trim().toUpperCase();
              return canonical === "ENG-7"
                ? Effect.succeed({
                    ...detail,
                    reactions: [],
                    key: canonical,
                    displayKey: canonical,
                    url,
                  })
                : Effect.fail(
                    new IssueTrackerError({
                      tracker: LINEAR,
                      operation: "getIssue",
                      reason: "not-found",
                      detail: "Not found",
                    }),
                  );
            },
          });
          const harness = yield* makeHarness({
            trackers: [linear],
            binding: { tracker: LINEAR, scope: "ENG" },
            issueOverrides: null,
          });

          const linked = yield* harness.call("link_issue", { key });
          expect(linked.alreadyLinked).toBe(false);

          const found = yield* harness.threadIssues.linkedThreads({
            tracker: LINEAR,
            host: "linear.app",
            scope: "ENG",
            key: "ENG-7",
          });
          expect(found.threads.map((thread) => thread.id)).toEqual([THREAD_ID]);

          const relinked = yield* harness.call("link_issue", { url });
          expect(relinked.alreadyLinked).toBe(true);
          expect((yield* harness.call("list_thread_issues", {})).issues).toHaveLength(1);

          const unlinked = yield* harness.call("unlink_issue", { url });
          expect(unlinked.wasLinked).toBe(true);

          expect((yield* harness.call("link_issue", { url })).alreadyLinked).toBe(false);
          expect((yield* harness.call("unlink_issue", { key })).wasLinked).toBe(true);
        }),
      ),
    );
  });
});

// Fork: the user's own ticket service, which hides ABC-2 from agents that do not run on Claude.
describe("tickets read by agents", () => {
  const ADDRESS = "http://127.0.0.1:4100";
  const OLD_LINK = "https://old.example/ABC/issues/ABC-2";
  const ticket = (key: string) => {
    const {
      tracker: _tracker,
      host: _host,
      scope: _scope,
      projectId: _projectId,
      projectTitle: _projectTitle,
      writable: _writable,
      capabilities: _capabilities,
      ...shape
    } = detail;
    return { ...shape, key, displayKey: key, title: `Title of ${key}`, url: "ignored" };
  };

  const makeTickets = Effect.fn("makeTickets")(function* () {
    const seen: Array<{ path: string; agent: string | undefined; thread: string | undefined }> = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        const path = new URL(request.url).pathname.replace("/api/tickets", "");
        const agent = request.headers["x-julia-agent"];
        seen.push({ path, agent, thread: request.headers["x-julia-thread"] });
        const hidden = agent !== undefined && agent !== "claudeAgent";
        const key = /^\/([A-Z]+-\d+)/.exec(path)?.[1];
        const respond = () => {
          if (path === "/about")
            return Response.json({
              account: "user",
              workspace: "desk",
              scope: { key: "ABC", name: "Desk" },
              prefixes: ["ABC"],
              linkPrefixes: ["https://old.example/ABC/issues/"],
            });
          if (key === "ABC-2" && hidden)
            return Response.json({ error: "ABC-2 is private." }, { status: 403 });
          if (path === "" && request.method === "POST")
            return Response.json({ key: "ABC-3", displayKey: "ABC-3", url: "ignored" });
          if (request.method !== "GET") return new Response(null, { status: 204 });
          if (key !== undefined) return Response.json(ticket(key));
          const items = [ticket("ABC-1"), ...(hidden ? [] : [ticket("ABC-2")])];
          return Response.json({ items, nextCursor: null });
        };
        return HttpClientResponse.fromWeb(request, respond());
      }),
    );
    const tracker = yield* TicketsDriver.make.pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(
        IssueTrackerHost.IssueTrackerHost,
        IssueTrackerHost.IssueTrackerHost.of({
          credentials: {
            get: () => Effect.succeedSome({ token: "secret", fields: { address: ADDRESS } }),
          },
        }),
      ),
    );
    return { seen, tracker };
  });

  const TICKETS = IssueTrackerKind.make("tickets");
  const ref = { projectId: PROJECT_ID, tracker: TICKETS, host: "tickets", scope: "ABC" };
  const setup = Effect.fn("setupTickets")(function* (driver?: string) {
    const { seen, tracker } = yield* makeTickets();
    const harness = yield* makeHarness({
      trackers: [tracker],
      binding: { tracker: TICKETS, scope: "ABC" },
      issueOverrides: null,
      issues: [
        {
          ...ref,
          key: "ABC-2",
          url: `${ADDRESS}/tickets/ABC-2`,
          displayKey: "ABC-2",
          title: "Title of ABC-2",
          source: "manual",
          linkedAt: project.createdAt,
        },
      ],
      ...(driver === undefined ? {} : { driver }),
    });
    return { ...harness, seen, asUser: calledByUser(harness.issues) };
  });

  it.effect("never serves an agent the user's cached read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call, asUser, seen } = yield* setup("codex");
        yield* asUser.detail({ ...ref, key: "ABC-2" });
        yield* asUser.detail({ ...ref, key: "ABC-2" });
        // The user's two reads share one request, which says it is the user's.
        expect(seen).toEqual([{ path: "/ABC-2", agent: undefined, thread: undefined }]);

        const refused = yield* call("read_issue", { key: "ABC-2" }).pipe(Effect.flip);
        expect(refused).toMatchObject({ detail: "ABC-2 is private." });
        expect(seen.at(-1)).toEqual({
          path: "/ABC-2",
          agent: "codex",
          thread: `${ENVIRONMENT_ID}/${THREAD_ID}`,
        });
        // Nor does an agent's read answer the user, who sees what an agent wrote at once.
        yield* call("comment_on_issue", { key: "ABC-1", body: "Done" });
        const before = seen.length;
        yield* call("read_issue", { key: "ABC-1" });
        yield* asUser.detail({ ...ref, key: "ABC-1" });
        expect(seen.slice(before).map(({ agent }) => agent)).toEqual(["codex", undefined]);
      }),
    ),
  );

  it.effect("names the agent on every call its tools cause", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call, seen } = yield* setup("claudeAgent");
        yield* call("list_issues", { query: "ABC" });
        yield* call("read_issue", { url: OLD_LINK });
        expect(yield* call("create_issue", { title: "New" })).toMatchObject({
          url: `${ADDRESS}/tickets/ABC-3`,
        });
        yield* call("comment_on_issue", { key: "ABC-1", body: "Done" });
        yield* call("set_issue_state", { key: "ABC-1", state: "Done" });
        yield* call("link_issue", { url: `${ADDRESS}/tickets/ABC-1` });
        yield* call("list_thread_issues", {});
        expect(new Set(seen.map(({ path }) => path))).toEqual(
          new Set([
            "",
            "/about",
            "/ABC-1",
            "/ABC-1/comments",
            "/ABC-2",
            "/ABC-2/summary",
            "/ABC-1/summary",
          ]),
        );
        expect(new Set(seen.map(({ agent, thread }) => `${agent} ${thread}`))).toEqual(
          new Set([`claudeAgent ${ENVIRONMENT_ID}/${THREAD_ID}`]),
        );
      }),
    ),
  );

  it.effect("keeps a title the user linked from an agent that may not read it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const titleFor = (driver?: string) =>
          setup(driver).pipe(
            Effect.flatMap(({ call }) => call("list_thread_issues", {})),
            Effect.map(({ issues }) => issues[0]?.title),
          );
        expect(yield* titleFor("claudeAgent")).toBe("Title of ABC-2");
        expect(yield* titleFor("codex")).toBe("ABC-2");
        // An agent whose driver nobody knows is not taken for the user or for Claude.
        expect(yield* titleFor()).toBe("ABC-2");
      }),
    ),
  );

  it.effect("takes a call nobody spoke for as an unknown agent's", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { issues, seen } = yield* setup();
        yield* issues.detail({ ...ref, key: "ABC-2" }).pipe(Effect.flip);
        expect(seen).toEqual([{ path: "/ABC-2", agent: "unknown", thread: "unknown" }]);
      }),
    ),
  );
});
